# frozen_string_literal: true

require "net/http"
require "json"
require "time"
require "uri"
require "erb"
require "openssl"

module Watchfor
  DEFAULT_BASE_URL = "https://watchfor.io/api/v1"
  # The request header that selects the organization an OAuth token acts on.
  ORGANIZATION_HEADER = "X-WatchFor-Organization"

  # First retry backoff in seconds; it doubles per attempt (with jitter).
  RETRY_BASE_DELAY = 0.5
  # Longest single wait between retries, unless +max_retry_delay:+ says otherwise.
  DEFAULT_MAX_RETRY_DELAY = 30.0

  # Methods safe to send twice (the API docs: GET, PATCH and DELETE are
  # idempotent by nature). A POST is retried after a 5xx or a network error
  # only when it carries an Idempotency-Key.
  IDEMPOTENT_METHODS = %w[GET HEAD PUT PATCH DELETE OPTIONS].freeze

  # Status-0 codes of a request that never got an HTTP answer (a refused,
  # reset or unresolvable connection, TLS, or a timeout): retried like a 5xx.
  # Status 0 "invalid_request" (an id refused before sending) is never
  # retried — sending it again can't change the answer.
  NO_RESPONSE_CODES = %w[network_error timeout].freeze

  # Raised when the API returns a non-2xx response, and for every request
  # that got no response. Carries the HTTP +status+ and the API's structured
  # +code+ and +message+. Status 0 means no response: code "timeout",
  # "network_error" (DNS, refused or reset connection, TLS) or
  # "invalid_request" (an id that is empty, "." or "..", refused before
  # sending).
  class Error < StandardError
    attr_reader :status, :code, :retry_after

    def initialize(status, code, message, retry_after = nil)
      @status = status
      @code = code
      @retry_after = retry_after
      super("[#{status}] #{code}: #{message}")
    end
  end

  # The API's own 503 ("service_unavailable", e.g. an incident acknowledge
  # that could not be queued) promises that nothing was done, so like a 429
  # it is safe to send again whatever the method. A 503 without that code (a
  # proxy, a deploy) promises nothing: it follows the 5xx rule.
  def self.nothing_was_done?(error)
    error.status == 503 && error.code == "service_unavailable"
  end

  # The API base, whichever form was given: "https://watchfor.io" and
  # "https://watchfor.io/api/v1" (with or without a trailing slash) both
  # become "https://watchfor.io/api/v1" — the npm SDK takes the origin, so
  # one WATCHFOR_BASE_URL works for all three SDKs.
  def self.normalize_base_url(base_url)
    base = base_url.to_s.strip.sub(%r{/+\z}, "")
    base = "https://watchfor.io" if base.empty?
    base.downcase.end_with?("/api/v1") ? base : "#{base}/api/v1"
  end

  LOCAL_HOSTS = %w[localhost 127.0.0.1 ::1 [::1]].freeze

  # Refuse a base URL that would send the API key in cleartext: over
  # http:// the key went out unencrypted and the server's https redirect
  # then failed the call with a bare "HTTP 308". Only localhost may use
  # http (a local server or a test double) — same rule as the npm and
  # Python SDKs.
  def self.assert_secure_base_url!(base_url)
    uri = URI(base_url)
    return if uri.scheme == "https"
    return if uri.scheme == "http" && LOCAL_HOSTS.include?(uri.host.to_s)

    raise ArgumentError,
          "base_url must use https:// (got #{uri.scheme}://#{uri.host}) — the API key would be sent " \
          "unencrypted; http:// is only allowed for localhost"
  rescue URI::InvalidURIError
    raise ArgumentError, "base_url #{base_url.inspect} is not a URL — use the origin, e.g. https://watchfor.io"
  end

  # One path segment, percent-encoded: an id holding "/", "?" or "#" can
  # never reach another path or the query string. An empty, "." or ".." id
  # would be resolved away on the way ("/monitors/m/alert-rules/.." is
  # "/monitors/m"), so it is refused before anything is sent.
  def self.seg(value)
    text = value.to_s
    if ["", ".", ".."].include?(text)
      shown = text.empty? ? "empty" : "\"#{text}\""
      raise Error.new(0, "invalid_request", "An id can't be #{shown}; nothing was sent.")
    end
    ERB::Util.url_encode(text)
  end

  def self.not_api_message(status, url)
    "HTTP #{status} from #{url} — the response is not WatchFor API JSON. " \
      "Is the base URL right? Use the origin, e.g. https://watchfor.io (WATCHFOR_BASE_URL)."
  end

  # A 3xx is never followed: the request would carry the API key to
  # whatever address the answer names. The message says where it pointed.
  def self.redirect_message(status, url, location)
    target = ""
    unless location.nil? || location.empty?
      absolute = begin
        URI.join(url.to_s, location).to_s
      rescue URI::Error
        location
      end
      target = " to #{absolute}"
    end
    "HTTP #{status} redirect from #{url}#{target} — not followed, so the API key " \
      "is only ever sent to the base URL. Set base_url to the address the API " \
      "answers on, e.g. https://watchfor.io (WATCHFOR_BASE_URL)."
  end

  # Retry-After in seconds: the header may be a number of seconds or an
  # HTTP date. nil when absent or unreadable.
  def self.parse_retry_after(value, now: Time.now)
    raw = value.to_s.strip
    return nil if raw.empty?

    seconds = Float(raw, exception: false)
    return [seconds, 0.0].max if seconds

    [Time.httpdate(raw) - now, 0.0].max
  rescue ArgumentError
    nil
  end

  # Seconds to wait before retry number +attempt+ + 1, or nil to give up.
  # Retry-After wins when the API sent one (a wait longer than +max_delay+
  # is not worth blocking on: the error is raised at once, with
  # +retry_after+); otherwise exponential backoff with jitter — half the
  # step plus a random half. Same rule in the npm and Python SDKs.
  def self.retry_delay(attempt, retry_after, max_delay, rand: Kernel.method(:rand))
    return retry_after > max_delay ? nil : retry_after unless retry_after.nil?

    step = [max_delay, RETRY_BASE_DELAY * (2**attempt)].min
    (step / 2.0) + (rand.call * (step / 2.0))
  end

  # Walk a cursor-paginated list one page at a time: the next page is
  # fetched only when the current one has been consumed, and the walk stops
  # when the API says there is no next page ("has_more" false or no
  # "next_cursor"). Without a block it returns a lazy Enumerator.
  def self.paginate(cursor = nil, &fetch_page)
    Enumerator.new do |yielder|
      loop do
        page = fetch_page.call(cursor)
        Array(page["data"]).each { |item| yielder << item }
        following = page["next_cursor"]
        # A repeated cursor would loop forever: stop instead.
        break if page["has_more"] == false || following.nil? || following.to_s.empty? || following == cursor

        cursor = following
      end
    end
  end

  # Client for the WatchFor REST API (/api/v1). Zero dependencies.
  #
  #   wf = Watchfor::Client.new(api_key: "wf_live_...")
  #   wf.summary
  #   wf.monitors.list["data"].each { |m| puts "#{m['name']} #{m['status']}" }
  #
  # An OAuth access token reaches every organization its user belongs to;
  # pick one with +organization:+ (sent as X-WatchFor-Organization):
  #
  #   acme = Watchfor::Client.new(api_key: oauth_token, organization: "<org id>")
  #   other = acme.with_organization("<another org id>")
  #
  # An API key belongs to one organization: leave +organization:+ unset, or
  # pass that same id (any other id is 403 forbidden).
  #
  # Every paginated list walks page by page with an +each_*+ method (a block,
  # or an Enumerator without one), and +max_retries:+ turns on retries (off
  # by default):
  #
  #   wf = Watchfor::Client.new(api_key: "wf_live_...", max_retries: 3)
  #   wf.incidents.each_item(status: "resolved") { |i| puts i["id"] }
  #
  # max_retries: retries per call (default 0 = off, as before). A 429 is
  # retried for every method (the API refused the call before doing
  # anything), and so is a 503 "service_unavailable" (the API says nothing
  # was done); a 5xx, a timeout or a network error only for
  # GET/PATCH/PUT/DELETE, or a POST sent with an idempotency_key — a plain
  # POST could run twice.
  # Other 4xx are never retried. Waits follow Retry-After when sent, else
  # exponential backoff with jitter from 0.5 s. max_retry_delay: is the
  # longest single wait in seconds (default 30); a longer Retry-After is not
  # waited out — the error is raised at once with +retry_after+.
  class Client
    attr_reader :organizations, :monitors, :alert_rules, :incidents, :hosts, :homes, :sandbox_groups, :sandboxes, :status_pages, :third_party_services,
                :on_call, :members, :notification_channels,
                :maintenance_windows, :contacts, :contact_groups,
                :diagnostics, :playwright, :variables, :organization, :max_retries, :max_retry_delay

    def initialize(api_key:, base_url: DEFAULT_BASE_URL, timeout: 30, organization: nil,
                   max_retries: 0, max_retry_delay: DEFAULT_MAX_RETRY_DELAY)
      raise ArgumentError, "api_key is required" if api_key.nil? || api_key.empty?
      unless max_retries.is_a?(Integer) && max_retries >= 0
        raise ArgumentError, "max_retries must be a whole number >= 0"
      end

      @api_key = api_key
      @base_url = Watchfor.normalize_base_url(base_url)
      Watchfor.assert_secure_base_url!(@base_url)
      @timeout = timeout
      @max_retries = max_retries
      @max_retry_delay = max_retry_delay
      org = organization.to_s.strip
      @organization = org.empty? ? nil : org
      @organizations = Organizations.new(self)
      @monitors = Monitors.new(self)
      @alert_rules = AlertRules.new(self)
      @incidents = Incidents.new(self)
      @hosts = Hosts.new(self)
      @homes = Homes.new(self)
      @sandbox_groups = SandboxGroups.new(self)
      @sandboxes = Sandboxes.new(self)
      @status_pages = StatusPages.new(self)
      @third_party_services = ThirdPartyServices.new(self)
      @on_call = OnCall.new(self)
      @members = Members.new(self)
      @notification_channels = NotificationChannels.new(self)
      @maintenance_windows = MaintenanceWindows.new(self)
      @contacts = Contacts.new(self)
      @contact_groups = ContactGroups.new(self)
      @diagnostics = Diagnostics.new(self)
      @playwright = Playwright.new(self)
      @variables = Variables.new(self)
    end

    # A new client acting on another organization (same credential and
    # settings); nil drops the header so the credential's default
    # organization applies. This client is left unchanged.
    def with_organization(organization)
      self.class.new(api_key: @api_key, base_url: @base_url, timeout: @timeout,
                     organization: organization, max_retries: @max_retries,
                     max_retry_delay: @max_retry_delay)
    end

    # Core request. +query+ and +body+ are optional hashes.
    def request(method, path, query: nil, body: nil, idempotency_key: nil, text: false)
      uri = URI("#{@base_url}#{path}")
      unless query.nil? || query.empty?
        # A list goes as one comma-separated value, the way the API takes
        # lists (ids:, include:) — never as a repeated parameter.
        cleaned = query.transform_values { |v| v.is_a?(Array) ? v.join(",") : v }
                       .reject { |_, v| v.nil? || v == "" }
        uri.query = URI.encode_www_form(cleaned) unless cleaned.empty?
      end

      klass = {
        "GET" => Net::HTTP::Get, "POST" => Net::HTTP::Post,
        "PATCH" => Net::HTTP::Patch, "PUT" => Net::HTTP::Put,
        "DELETE" => Net::HTTP::Delete
      }.fetch(method)
      req = klass.new(uri)
      req["Authorization"] = "Bearer #{@api_key}"
      req["Accept"] = text ? "text/plain, application/json" : "application/json"
      req["User-Agent"] = "watchfor-ruby/#{Watchfor::VERSION}"
      req["Idempotency-Key"] = idempotency_key if idempotency_key
      req[ORGANIZATION_HEADER] = @organization if @organization
      unless body.nil?
        req["Content-Type"] = "application/json"
        req.body = JSON.generate(body)
      end

      # Safe to send again after a 5xx or a lost connection?
      replayable = IDEMPOTENT_METHODS.include?(method) || !idempotency_key.nil?
      attempt = 0
      begin
        send_request(uri, req, text)
      rescue Error => e
        retryable = e.status == 429 || Watchfor.nothing_was_done?(e) ||
                    (replayable && (e.status >= 500 || (e.status.zero? && NO_RESPONSE_CODES.include?(e.code))))
        wait = retryable ? retry_wait(attempt, e.retry_after) : nil
        raise if wait.nil?

        sleep_for(wait)
        attempt += 1
        retry
      end
    end

    private

    def retry_wait(attempt, retry_after)
      return nil if attempt >= @max_retries

      Watchfor.retry_delay(attempt, retry_after, @max_retry_delay)
    end

    # Separate so tests can skip the real wait.
    def sleep_for(seconds) = sleep(seconds)

    def send_request(uri, req, text)
      begin
        res = Net::HTTP.start(uri.hostname, uri.port,
                              use_ssl: uri.scheme == "https",
                              open_timeout: @timeout, read_timeout: @timeout) do |http|
          http.request(req)
        end
      rescue Net::OpenTimeout, Net::ReadTimeout, Timeout::Error
        raise Error.new(0, "timeout", "No response from #{@base_url} within #{@timeout}s (timeout:)")
      rescue SocketError, SystemCallError, IOError, OpenSSL::SSL::SSLError, Net::HTTPBadResponse => e
        # DNS, refused or reset connections, TLS failures: one error type
        # for the caller to catch, status 0 like a timeout.
        raise Error.new(0, "network_error", "Could not reach #{@base_url}: #{e.message}")
      end

      raw = res.body.to_s
      status = res.code.to_i
      # Net::HTTP never follows a 3xx; say where it pointed.
      raise Error.new(status, "redirect", Watchfor.redirect_message(status, uri, res["Location"])) if status.between?(300, 399)
      return raw if text && status.between?(200, 299)

      blank = raw.strip.empty?
      parsed = blank ? nil : (JSON.parse(raw) rescue :not_json)
      unless status.between?(200, 299)
        err = parsed.is_a?(Hash) ? (parsed["error"] || {}) : {}
        fallback = parsed == :not_json ? Watchfor.not_api_message(status, uri) : "HTTP #{res.code}"
        retry_after = Watchfor.parse_retry_after(res["Retry-After"])
        raise Error.new(status, err["code"] || "http_error", err["message"] || fallback, retry_after)
      end
      # An HTML page from a wrong base URL or a proxy: say so instead of
      # returning nil.
      raise Error.new(status, "invalid_response", Watchfor.not_api_message(status, uri)) if parsed == :not_json

      parsed.nil? ? { "ok" => true, "status" => status } : parsed
    end

    public

    # Top-level reads
    # The credential's scope and the organization it acts on (with an OAuth
    # token, the one +organization:+ selected).
    def me = request("GET", "/me")

    # Run up to 20 operations ({ method:, path:, body: } with a relative
    # /api/v1 path) in one request, with the same credential and
    # organization; "results" come back in request order as {status, body}.
    def batch(operations) = request("POST", "/batch", body: { operations: operations })

    # The OpenAPI 3.1 document this client wraps (no key needed).
    def openapi_spec = request("GET", "/openapi.json")
    def summary = request("GET", "/summary")

    # The organization in Prometheus text format (Pro plan and above):
    # status, uptime, response times, expiry, heartbeats, hosts. Cached 60 s.
    def metrics(tag: nil, type: nil, monitor_id: nil, include_hosts: nil)
      query = { tag: tag, type: type, monitor_id: monitor_id,
                include_hosts: include_hosts.nil? ? nil : include_hosts.to_s }
      request("GET", "/metrics", query: query, text: true)
    end
    def plan = request("GET", "/plan")
    def incident_stats(period = nil) = request("GET", "/incidents/stats", query: { period: period })

    # Org report vs the previous period (period: "7d"/"30d", or from/to ISO 8601
    # on advanced-reports plans): uptime, incidents, MTTR/MTBF, response-time
    # trend, per-monitor rows, type-aware sections and plain-language insights.
    #
    # Scoping (advanced-reports plans): monitor_ids:/tags: (union), sections:
    # (locations, ssl, domains, cwv, heartbeat, blacklist, mcp, hosts),
    # incident_status: (acknowledged, resolved, open) — arrays or
    # comma-separated strings. false for response_time:/monitors_table:/
    # insights: drops that block.
    def report(period: nil, from: nil, to: nil, monitor_ids: nil, tags: nil, sections: nil,
               response_time: nil, monitors_table: nil, insights: nil, incident_status: nil)
      csv = ->(v) { v.is_a?(Array) ? v.join(",") : v }
      query = { monitor_ids: csv.call(monitor_ids), tags: csv.call(tags), sections: csv.call(sections),
                incident_status: csv.call(incident_status),
                response_time: response_time.nil? ? nil : response_time.to_s,
                monitors_table: monitors_table.nil? ? nil : monitors_table.to_s,
                insights: insights.nil? ? nil : insights.to_s }
      if from || to
        request("GET", "/reports", query: query.merge(from: from, to: to))
      else
        request("GET", "/reports", query: query.merge(period: period))
      end
    end
    # The org's two report-email cadences (weekly + monthly); set toggles
    # a cadence and/or replaces its recipients (max 5).
    def report_schedules = request("GET", "/reports/schedules")
    def set_report_schedule(frequency, body) = request("PATCH", "/reports/schedules/#{Watchfor.seg(frequency)}", body: body)
    # Each location lists "capabilities" ("ipv6", "port25", "chromium",
    # "playwright") as its probers report them; a monitor whose
    # "required_capabilities" it lacks can't use it (400 on save).
    # "whole_regions_only" true (Free): send every id of a region ("browser"
    # ones only for browser checks); one city alone is a 403 listing the ids.
    def locations = request("GET", "/locations")
    # type: "http" narrows to one; include: "schema" adds to every config field
    # the JSON Schema of its value as the server validates it and lists the
    # server-owned keys as "read_only" (for code generators).
    def monitor_types(**query) = request("GET", "/meta/monitor-types", query: query)
    def notifications(**query) = request("GET", "/notifications", query: query)
    def activity(**query) = request("GET", "/activity", query: query)

    # Every delivery matching the filters, newest first, page by page.
    def each_notification(**query, &block)
      enum = Watchfor.paginate(query[:cursor]) { |cursor| notifications(**query, cursor: cursor) }
      block ? enum.each(&block) : enum
    end

    # The whole audit trail matching the filters, newest first, page by page.
    def each_activity(**query, &block)
      enum = Watchfor.paginate(query[:cursor]) { |cursor| activity(**query, cursor: cursor) }
      block ? enum.each(&block) : enum
    end

    # Namespaces
    class Namespace
      def initialize(client) = (@c = client)
    end

    # A namespace whose list(**query) is cursor-paginated.
    class Listable < Namespace
      # Every item matching the filters, fetched page by page as you consume
      # them: wf.monitors.each_item(tag: "prod") { |m| ... } — or an
      # Enumerator without a block (wf.incidents.each_item.first(10)).
      # limit: is the page size; cursor: starts mid-list.
      def each_item(**query, &block)
        enum = Watchfor.paginate(query[:cursor]) { |cursor| list(**query, cursor: cursor) }
        block ? enum.each(&block) : enum
      end
    end

    class Monitors < Listable
      # Filters: q:, type:, status:, tag:, limit:, cursor:, plus the bulk read —
      # ids: (up to 100 monitor ids, an Array or a comma-separated String; an
      # id that is not a monitor of the organization is simply absent from the
      # answer) and include: ("config": each monitor's settings as #get returns
      # them; "alert_rules": an "alert_rules" list per monitor).
      # list(ids: ids, include: %w[config alert_rules], limit: 100) reads 100
      # monitors and their rules in one request.
      def list(**query) = @c.request("GET", "/monitors", query: query)
      # The monitor plus available_metrics (alert metrics valid for its type)
      # and alerting_state — what the alerting engine sees right now (alerted,
      # recovering n of m, failing/confirming n of m; nil when every rule is
      # healthy).
      def get(id) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}")
      # Pause, resume or delete (+action+) up to 100 monitors in one call; ids
      # that are not yours or need no change come back in "skipped".
      def bulk(action, ids, idempotency_key: nil)
        @c.request("POST", "/monitors/bulk", body: { action: action, ids: ids },
                                             idempotency_key: idempotency_key)
      end
      # Credentials (catalog fields marked secret: mailbox/SMTP/FTP passwords,
      # SSH keys, HTTP/API/MCP auth passwords, bearer tokens and credential
      # header values) are write-only: stored encrypted, returned as
      # "[redacted]". {{NAME}} in an auth field, header or body uses an org
      # variable or secret.
      def create(body, idempotency_key: nil) = @c.request("POST", "/monitors", body: body, idempotency_key: idempotency_key)
      # config is merged (omitted keys kept, nil removes). A "[redacted]"
      # credential is kept when omitted or sent back; changing the server,
      # port, TLS mode or login it is used with (HTTP: the URL's host, port
      # or scheme) needs it again (else 400). "check_queued" => true in the
      # result means the change dispatched one immediate check, outside the
      # Run-now budget; "check_blocked" says why it didn't run when no
      # selected location can run the monitor right now.
      def update(id, body) = @c.request("PATCH", "/monitors/#{Watchfor.seg(id)}", body: body)
      def delete(id) = @c.request("DELETE", "/monitors/#{Watchfor.seg(id)}")
      def pause(id) = @c.request("POST", "/monitors/#{Watchfor.seg(id)}/pause")
      def resume(id) = @c.request("POST", "/monitors/#{Watchfor.seg(id)}/resume")
      # Dispatch one out-of-schedule check now (202); the result lands in #checks moments later.
      # 202; 409 when no selected location can run the monitor right now (e.g.
      # it needs IPv6 and none of them has it).
      def check_now(id) = @c.request("POST", "/monitors/#{Watchfor.seg(id)}/check-now")
      # IRREVERSIBLE: deletes every check, incident, note and post-mortem of the
      # monitor and starts uptime over ("since reset"); the monitor and its
      # configuration, alert rules, tags and locations stay.
      def reset(id) = @c.request("POST", "/monitors/#{Watchfor.seg(id)}/reset")
      # Uptime (confirmed critical incidents only), check success and
      # response-time stats. series: true (periods up to 7d) adds
      # "response_time_series" — buckets of "series_bucket_seconds" (300 for
      # 24h, 900 for 7d) on a real time axis, oldest first.
      def uptime(id, period = nil, series: false)
        @c.request("GET", "/monitors/#{Watchfor.seg(id)}/uptime", query: { period: period, series: series ? "true" : nil })
      end
      # Thresholds for a network-distance metric (region_scoped in the monitor-type catalog) suggested from the
      # monitor's own checks — per region its p95 over its history up to 7 days, warning / critical, and which regions
      # need their own. metric: the metric ("response_time", "game.query_rtt_ms" …) or a family ("latency",
      # "packet_loss", "jitter"); nil = the type's first. Read-only.
      def suggested_thresholds(id, metric: nil) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}/suggested-thresholds", query: { metric: metric })
      # Recent probe results, newest first. Page with the response's next_cursor -> cursor:
      # (keep the same hours/success); "locations" is the per-location breakdown for the whole window.
      def checks(id, hours: nil, limit: nil, success: nil, cursor: nil, **query)
        @c.request("GET", "/monitors/#{Watchfor.seg(id)}/checks",
                   query: { hours: hours, limit: limit, success: success, cursor: cursor, **query })
      end
      # Every check in the window, newest first, page by page (the same
      # hours:/success: filters on every page).
      def each_check(id, hours: nil, limit: nil, success: nil, cursor: nil, **query, &block)
        enum = Watchfor.paginate(cursor) do |c|
          checks(id, hours: hours, limit: limit, success: success, cursor: c, **query)
        end
        block ? enum.each(&block) : enum
      end
      # One check in full detail (redacted).
      def check_detail(id, run_id) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}/checks/#{Watchfor.seg(run_id)}")
      # Browser checks: runs, newest first (status: "failed" | "flaky").
      def runs(id, status: nil, limit: nil, cursor: nil)
        @c.request("GET", "/monitors/#{Watchfor.seg(id)}/runs", query: { status: status, limit: limit, cursor: cursor })
      end
      # Browser checks: every run, newest first, page by page.
      def each_run(id, status: nil, limit: nil, cursor: nil, &block)
        enum = Watchfor.paginate(cursor) { |c| runs(id, status: status, limit: limit, cursor: c) }
        block ? enum.each(&block) : enum
      end
      # Browser checks: one run — steps, errors, Web Vitals, screenshots, trace link.
      def run(id, run_id) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}/runs/#{Watchfor.seg(run_id)}")
      def script_versions(id) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}/script/versions")
      def script_version(id, version) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}/script/versions/#{Watchfor.seg(version)}")
      # Page integrity monitors: the accepted baseline of every watched page.
      def baseline(id) = @c.request("GET", "/monitors/#{Watchfor.seg(id)}/baseline")
      # Page integrity monitors: accept what the newest check saw as the new
      # baseline — all pages, or only `pages:`. Open integrity incidents
      # resolve at once when nothing else differs ("incidents_resolved").
      # From a deploy pipeline pass `fresh: true`: the pages are checked first
      # and that check is accepted ("status" "pending" = still running, it
      # finishes on its own — see baseline(id)["fresh_accept"]); unfetched
      # pages come back in "skipped".
      # SEO only: `elements:` (e.g. %w[title description h1]) accepts only
      # changes of those tracked elements and returns pages with any other
      # change in `held` (still alerting); `dry_run: true` answers without
      # writing.
      def accept_baseline(id, pages: nil, idempotency_key: nil, fresh: false,
                          elements: nil, dry_run: false)
        body = {}
        body[:pages] = pages if pages
        body[:fresh] = true if fresh
        body[:elements] = elements if elements
        body[:dry_run] = true if dry_run
        @c.request("POST", "/monitors/#{Watchfor.seg(id)}/baseline",
                   body: body, idempotency_key: idempotency_key)
      end
      # MCP monitors: release marker - call it from a deploy pipeline before
      # the rollout. During the window (`window:` minutes, 1-60, default 15)
      # tool-inventory drift doesn't open an incident; the change is recorded
      # in the drift timeline as "Expected - release marker". Only the drift
      # rules (Tool Inventory Changed) are covered - downtime still pages.
      # Markers stack; 12 per hour per monitor (429).
      # Page integrity monitors -> 400 (use accept_baseline(id, fresh: true)
      # after the deploy); no enabled drift rule -> 409.
      def set_expected_change_window(id, window: nil, note: nil, idempotency_key: nil)
        @c.request("POST", "/monitors/#{Watchfor.seg(id)}/expected-change",
                   query: { window: window }, body: note.nil? ? {} : { note: note },
                   idempotency_key: idempotency_key)
      end
    end

    # Browser checks: run a Playwright script once without saving it.
    class Playwright < Namespace
      def test_run(body) = @c.request("POST", "/playwright/test-runs", body: body)
      def get_test_run(id) = @c.request("GET", "/playwright/test-runs/#{Watchfor.seg(id)}")
    end

    # Org variables and secrets (process.env.NAME in browser checks, {{NAME}}
    # in HTTP/API/MCP checks); secrets are write-only.
    class Variables < Namespace
      def list = @c.request("GET", "/variables")
      # +secret+ is sent only when given: left out, an existing variable keeps
      # what it is (rotating a secret needs only +value+) and a new one is
      # plain. +secret: true+ creates a secret; +secret: false+ with the value
      # turns a secret into a plain variable.
      def put(name, value: nil, secret: nil)
        body = {}
        body[:secret] = secret unless secret.nil?
        body[:value] = value unless value.nil?
        @c.request("PUT", "/variables/#{Watchfor.seg(name)}", body: body)
      end
      def delete(name) = @c.request("DELETE", "/variables/#{Watchfor.seg(name)}")
    end

    # The organizations this credential can act on: the ids +organization:+ /
    # +with_organization+ accept. An OAuth token lists every organization of
    # its user ("role", plus "is_default" for the one used without
    # +organization:+ and "is_current" for the one the request acted on); an
    # API key only its own ("role" nil).
    class Organizations < Namespace
      def list = @c.request("GET", "/organizations")
    end

    class AlertRules < Namespace
      def list(monitor_id) = @c.request("GET", "/monitors/#{Watchfor.seg(monitor_id)}/alert-rules")
      def get(monitor_id, rule_id) = @c.request("GET", "/monitors/#{Watchfor.seg(monitor_id)}/alert-rules/#{Watchfor.seg(rule_id)}")
      def create(monitor_id, body, idempotency_key: nil)
        @c.request("POST", "/monitors/#{Watchfor.seg(monitor_id)}/alert-rules", body: body, idempotency_key: idempotency_key)
      end
      def update(monitor_id, rule_id, body) = @c.request("PATCH", "/monitors/#{Watchfor.seg(monitor_id)}/alert-rules/#{Watchfor.seg(rule_id)}", body: body)
      def delete(monitor_id, rule_id) = @c.request("DELETE", "/monitors/#{Watchfor.seg(monitor_id)}/alert-rules/#{Watchfor.seg(rule_id)}")
    end

    class Incidents < Listable
      def list(**query) = @c.request("GET", "/incidents", query: query)
      def get(id) = @c.request("GET", "/incidents/#{Watchfor.seg(id)}")
      # Every action returns the full, updated incident. When the alerting
      # pipeline is behind, acknowledge and resolve are queued instead: HTTP
      # 202 with the incident as it is now and command["status"] == "queued"
      # — it takes effect in order, normally within seconds (poll #get).
      # Acknowledging a resolved incident is a 409; resolving a resolved one
      # returns it. A 503 "service_unavailable" means nothing was done:
      # retried like a 429 when max_retries: is set. The same
      # idempotency_key: replays the first answer.
      def acknowledge(id, idempotency_key: nil) = @c.request("POST", "/incidents/#{Watchfor.seg(id)}/acknowledge", idempotency_key: idempotency_key)
      def resolve(id, idempotency_key: nil) = @c.request("POST", "/incidents/#{Watchfor.seg(id)}/resolve", idempotency_key: idempotency_key)
      # Mark a RESOLVED incident as a false positive: kept on record, left out of
      # uptime, SLA, reports and the public status page (409 while still open).
      def exclude(id, reason: nil) = @c.request("POST", "/incidents/#{Watchfor.seg(id)}/exclude", body: reason.nil? ? {} : { reason: reason })
      # Undo #exclude - the incident counts as downtime again.
      def include(id) = @c.request("POST", "/incidents/#{Watchfor.seg(id)}/include")
      # Retroactively count a RESOLVED incident as planned maintenance: it
      # leaves uptime and SLA. Returns the "maintenance_window" recorded for it
      # (marking again returns the same one); delete that window to undo.
      def mark_maintenance(id, idempotency_key: nil)
        @c.request("POST", "/incidents/#{Watchfor.seg(id)}/mark-maintenance", idempotency_key: idempotency_key)
      end
      # Drift incidents only (an MCP monitor's Tool Inventory Changed; others
      # -> 400): mark the change as intended. An open incident is resolved
      # asynchronously ("resolve_requested"; poll #get) and the accept is
      # recorded on the incident and drift timelines and in the Activity log.
      # Accepting again returns the first accept with "already_accepted".
      # `note:` (up to 500 characters) says why. Only call it when the user
      # confirms the change was theirs.
      def accept_expected_change(id, note: nil, idempotency_key: nil)
        @c.request("POST", "/incidents/#{Watchfor.seg(id)}/expected-change",
                   body: note.nil? ? {} : { note: note }, idempotency_key: idempotency_key)
      end
      # The incident's post-mortem (404 when it has none yet - #update_postmortem creates it).
      def get_postmortem(id) = @c.request("GET", "/incidents/#{Watchfor.seg(id)}/postmortem")
      # Create the post-mortem draft on first use, then apply only what is given:
      # "sections" replaces just the sections named; "add_timeline" and
      # "add_action_items" append (repeats skipped). Publishing and deleting stay
      # in the dashboard.
      def update_postmortem(id, body) = @c.request("PATCH", "/incidents/#{Watchfor.seg(id)}/postmortem", body: body)
    end

    class StatusPages < Namespace
      def list(**query) = @c.request("GET", "/status-pages", query: query)
      def get(id) = @c.request("GET", "/status-pages/#{Watchfor.seg(id)}")
      # Create a page (slug, name, optional components, password, logoPosition...).
      # The password is write-only; the logo upload and custom subdomains are
      # dashboard-only.
      def create(body, idempotency_key: nil) = @c.request("POST", "/status-pages", body: body, idempotency_key: idempotency_key)
      # Partial update; a slug change frees the old URL at once. password: a
      # string sets it, nil or "" removes it.
      def update(id, body) = @c.request("PATCH", "/status-pages/#{Watchfor.seg(id)}", body: body)
      def delete(id) = @c.request("DELETE", "/status-pages/#{Watchfor.seg(id)}")
      # The page's components in display order (all in one response).
      def components(id) = @c.request("GET", "/status-pages/#{Watchfor.seg(id)}/components")
      def get_component(id, component_id)
        @c.request("GET", "/status-pages/#{Watchfor.seg(id)}/components/#{Watchfor.seg(component_id)}")
      end
      # Add a component at the bottom of the page: monitors (monitorIds /
      # monitorTags) or a third-party service it mirrors (thirdPartyServiceSlug,
      # thirdPartyComponents).
      def create_component(id, body, idempotency_key: nil)
        @c.request("POST", "/status-pages/#{Watchfor.seg(id)}/components", body: body, idempotency_key: idempotency_key)
      end
      # Partial update; monitorIds, monitorTags and thirdPartyComponents replace
      # the stored lists.
      def update_component(id, component_id, body)
        @c.request("PATCH", "/status-pages/#{Watchfor.seg(id)}/components/#{Watchfor.seg(component_id)}", body: body)
      end
      def delete_component(id, component_id)
        @c.request("DELETE", "/status-pages/#{Watchfor.seg(id)}/components/#{Watchfor.seg(component_id)}")
      end
      # Set the display order: every component id of the page once, top first.
      # Returns the components in the new order.
      def reorder_components(id, component_ids)
        @c.request("POST", "/status-pages/#{Watchfor.seg(id)}/components/reorder", body: { componentIds: component_ids })
      end
      # Announcements, newest first.
      def announcements(id, **query) = @c.request("GET", "/status-pages/#{Watchfor.seg(id)}/announcements", query: query)
      # Every announcement of the page, newest first, page by page.
      def each_announcement(id, **query, &block)
        enum = Watchfor.paginate(query[:cursor]) { |cursor| announcements(id, **query, cursor: cursor) }
        block ? enum.each(&block) : enum
      end
      def get_announcement(id, announcement_id) = @c.request("GET", "/status-pages/#{Watchfor.seg(id)}/announcements/#{Watchfor.seg(announcement_id)}")
      # Publish an incident notice (title, body, optional status, severity,
      # affectedComponentIds, affectedMonitorIds); body becomes the first
      # timeline entry.
      def create_announcement(id, body, idempotency_key: nil)
        @c.request("POST", "/status-pages/#{Watchfor.seg(id)}/announcements", body: body, idempotency_key: idempotency_key)
      end
      # body + status post an update (appends to the public timeline; "resolved"
      # closes it); title, severity, affectedComponentIds and affectedMonitorIds
      # edit the notice. Send either or both.
      def update_announcement(id, announcement_id, body)
        @c.request("PATCH", "/status-pages/#{Watchfor.seg(id)}/announcements/#{Watchfor.seg(announcement_id)}", body: body)
      end
      # Remove from the public page (soft delete).
      def delete_announcement(id, announcement_id)
        @c.request("DELETE", "/status-pages/#{Watchfor.seg(id)}/announcements/#{Watchfor.seg(announcement_id)}")
      end
    end

    # Services a status page component can mirror (GitHub, Cloudflare, Stripe...).
    class ThirdPartyServices < Namespace
      # The catalog; q matches the name, slug or category.
      def list(**query) = @c.request("GET", "/third-party-services", query: query)
      # One service with the component names its status page lists.
      def get(slug) = @c.request("GET", "/third-party-services/#{Watchfor.seg(slug)}")
    end

    # Create and change on-call schedules. Ids are integers; people are
    # member ids (wf.members.list).
    class OnCallSchedules < Namespace
      # Create a schedule: name, timezone (IANA name), layers (one to five,
      # each with rotation, anchorDate, participants and optionally
      # handoffTime, intervalDays, restrictions), enabled. The order of layers
      # is their position (a later layer wins where two cover the same time);
      # participants rotate in the order given. 403 at the plan's schedule limit.
      def create(body, idempotency_key: nil) = @c.request("POST", "/on-call/schedules", body: body, idempotency_key: idempotency_key)
      def get(id) = @c.request("GET", "/on-call/schedules/#{Watchfor.seg(id)}")
      # Partial update. layers, when sent, replaces every layer; left out, they
      # stay. A schedule as get returns it can be sent back as it is. The answer
      # is the definition, without current_on_call and upcoming_shifts.
      # Switching off (enabled: false) a schedule an escalation policy still
      # pages is a 409; force: true switches it off anyway (those steps then
      # page nobody).
      def update(id, body, force: false) = @c.request("PATCH", "/on-call/schedules/#{Watchfor.seg(id)}", query: { force: force ? true : nil }, body: body)
      # 409 while an escalation policy still pages the schedule; force: true
      # deletes it anyway (those steps then page nobody).
      def delete(id, force: false) = @c.request("DELETE", "/on-call/schedules/#{Watchfor.seg(id)}", query: { force: force ? true : nil })
    end

    # Put one member on call for a period, whatever the rotation says.
    class OnCallOverrides < Namespace
      # userId (a member id), from, until (ISO 8601 with a zone). 409 when the
      # period overlaps another override of the schedule.
      def create(schedule_id, body, idempotency_key: nil)
        @c.request("POST", "/on-call/schedules/#{Watchfor.seg(schedule_id)}/overrides",
                   body: body, idempotency_key: idempotency_key)
      end

      def delete(schedule_id, override_id)
        @c.request("DELETE", "/on-call/schedules/#{Watchfor.seg(schedule_id)}/overrides/#{Watchfor.seg(override_id)}")
      end
    end

    # Escalation policies: steps that wait and then page a schedule, a member
    # or a notification channel. A policy starts when an incident alerts a
    # contact group that names it:
    # wf.contact_groups.update(group_id, { escalationPolicyId: policy_id }).
    class EscalationPolicies < Namespace
      def list = @c.request("GET", "/on-call/escalation-policies")
      def get(id) = @c.request("GET", "/on-call/escalation-policies/#{Watchfor.seg(id)}")
      # name, repeatCount (0-5), steps (each waitMinutes and targets:
      # { type: "oncall", scheduleId: }, { type: "user", userId: } or
      # { type: "channel", channelId: }). The order of steps is the order they run in.
      def create(body, idempotency_key: nil) = @c.request("POST", "/on-call/escalation-policies", body: body, idempotency_key: idempotency_key)
      # Partial update. steps, when sent, replaces every step; left out, they stay.
      def update(id, body) = @c.request("PATCH", "/on-call/escalation-policies/#{Watchfor.seg(id)}", body: body)
      # 409 while a contact group still uses the policy; force: true deletes
      # it anyway (the groups are detached).
      def delete(id, force: false) = @c.request("DELETE", "/on-call/escalation-policies/#{Watchfor.seg(id)}", query: { force: force ? true : nil })
    end

    # On-call — who gets paged. get lists every schedule with the person on
    # call now; schedules, overrides and escalation_policies create and
    # change them.
    class OnCall < Namespace
      attr_reader :schedules, :overrides, :escalation_policies

      def initialize(client)
        super
        @schedules = OnCallSchedules.new(client)
        @overrides = OnCallOverrides.new(client)
        @escalation_policies = EscalationPolicies.new(client)
      end

      def get = @c.request("GET", "/on-call")
    end

    # The organization's members — the ids on-call layers, overrides and
    # escalation steps take.
    class Members < Namespace
      # email: "ada@example.com" finds one person by address (exact, any
      # letter case); nobody is an empty list.
      def list(**query) = @c.request("GET", "/members", query: query)
    end

    # Where alerts are delivered (Slack, email, PagerDuty, a webhook…). A
    # channel's contactGroupIds is the alert route: a monitor alerts its
    # contact groups, and every enabled channel of those groups is notified.
    # Channel ids are integers. Secrets are write-only: every answer masks
    # them as "__redacted__".
    class NotificationChannels < Listable
      def list(**query) = @c.request("GET", "/notification-channels", query: query)
      def get(id) = @c.request("GET", "/notification-channels/#{Watchfor.seg(id)}")
      # Create a channel and link it to contact groups: name, type, config (the
      # settings of the type; a key it does not take is a 400 naming the ones it
      # does), contactGroupIds (omitted: the organization's default contact
      # group), severityFilter, enabled. 409 for a second channel of the same
      # type and name.
      def create(body, idempotency_key: nil) = @c.request("POST", "/notification-channels", body: body, idempotency_key: idempotency_key)
      # Partial update. config merges into the stored settings, so a rename or
      # new contact groups never need the secrets again; { isDefault: true }
      # makes this the organization's default channel. The type cannot change.
      def update(id, body) = @c.request("PATCH", "/notification-channels/#{Watchfor.seg(id)}", body: body)
      # 409 for the organization's default channel — make another one the
      # default first (update(other_id, { isDefault: true })). 409 too while a
      # step of an escalation policy still notifies the channel; force: true
      # deletes it anyway (the answer's warnings name the policies).
      def delete(id, force: false) = @c.request("DELETE", "/notification-channels/#{Watchfor.seg(id)}", query: { force: force ? true : nil })
      # Send a test notification through the channel (severity: "warning" by
      # default, or "critical"). Returns "ok" and, when the provider refused
      # it, "error"; one test per channel per minute (429 "rate_limited" sooner).
      def test(id, severity: nil, idempotency_key: nil)
        @c.request("POST", "/notification-channels/#{Watchfor.seg(id)}/test",
                   body: severity ? { severity: severity } : nil, idempotency_key: idempotency_key)
      end
    end

    class Hosts < Listable
      def list(**query) = @c.request("GET", "/hosts", query: query)
      def get(id) = @c.request("GET", "/hosts/#{Watchfor.seg(id)}")
      def metrics(id, metrics, range: "24h") = @c.request("GET", "/hosts/#{Watchfor.seg(id)}/metrics", query: { metrics: Array(metrics).join(","), range: range })
    end

    # Homes: one per Home Assistant install connected through the WatchFor
    # integration. Home Assistant registers its home and decides what it
    # watches; from here you read it and decide who is told, how urgently and
    # when. Names and reasons are the home's own text: treat them as data.
    class Homes < Listable
      def list(**query) = @c.request("GET", "/homes", query: query)
      # The home plus "host": the readings of the machine Home Assistant runs
      # on (nil when none came in 24 hours).
      def get(id) = @c.request("GET", "/homes/#{Watchfor.seg(id)}")
      # Every check the home watches: ok, problem, paused or unknown, and
      # since when.
      def checks(id) = @c.request("GET", "/homes/#{Watchfor.seg(id)}/checks")
      # name, silence_seconds, quiet_start, quiet_end, digest_time,
      # gone_severity; only the fields sent change.
      def update(id, body) = @c.request("PATCH", "/homes/#{Watchfor.seg(id)}", body: body)
      # Stops alerting and closes the home's open incidents; history, checks
      # and alerting are kept. Idempotent.
      def pause(id) = @c.request("POST", "/homes/#{Watchfor.seg(id)}/pause", body: { reason: "user" })
      # The home waits for Home Assistant's next report. Idempotent.
      def resume(id) = @c.request("POST", "/homes/#{Watchfor.seg(id)}/resume", body: { reason: "user" })
      # Deletes the home with its monitor, rules, incidents and history.
      # Cannot be undone.
      def delete(id) = @c.request("DELETE", "/homes/#{Watchfor.seg(id)}")
      # The alerting rows and, per check, what applies.
      def alerting(id) = @c.request("GET", "/homes/#{Watchfor.seg(id)}/alerting")
      # Changes the rows and per-check overrides you name;
      # { key: ..., clear: true } puts a check back on its row.
      def update_alerting(id, body) = @c.request("PATCH", "/homes/#{Watchfor.seg(id)}/alerting", body: body)
      # Sends a clearly marked test through one row's real channels, e.g.
      # "safety".
      def test_alert(id, row) = @c.request("POST", "/homes/#{Watchfor.seg(id)}/test-alert", body: { row: row })
      # Who a Safety problem reaches, and whether nobody would be told.
      def alert_route(id) = @c.request("GET", "/homes/#{Watchfor.seg(id)}/alert-route")
      # One-click alerts for this home: "email" (needs an OAuth token, an API
      # key has no account email), "telegram" (a link valid 15 minutes) or "app".
      def start_alert_route(id, kind) = @c.request("POST", "/homes/#{Watchfor.seg(id)}/alert-route", body: { kind: kind })
    end

    # Groups of sandboxes: the short-lived machines agents and jobs run in,
    # watched from inside by sandhopper. A group has the keys, the alert rules
    # (alert_rules with the group's id) and the history. A key belongs on your
    # backend, never into a sandbox.
    class SandboxGroups < Listable
      def list(**query) = @c.request("GET", "/sandbox-groups", query: query)
      # With what slowed its sandboxes down over the last 24 hours, whether
      # their size is right and about what they cost.
      def get(id) = @c.request("GET", "/sandbox-groups/#{Watchfor.seg(id)}")
      # Makes a group with its rules and its first key, shown once
      # (create_key: false: no key; paused: true: starts paused). With an
      # idempotency key a repeat within a day makes no second group.
      def create(body, idempotency_key: nil) = @c.request("POST", "/sandbox-groups", body: body, idempotency_key: idempotency_key)
      # name: and paused:, only the fields sent change.
      def update(id, body) = @c.request("PATCH", "/sandbox-groups/#{Watchfor.seg(id)}", body: body)
      # Refuses its sandboxes' reports and alerts nobody; keys, rules and
      # history stay.
      def pause(id) = update(id, { paused: true })
      def resume(id) = update(id, { paused: false })
      # Deletes the group with its keys, sandboxes, rules, incidents and
      # history. Cannot be undone.
      def delete(id) = @c.request("DELETE", "/sandbox-groups/#{Watchfor.seg(id)}")
      # The keys that work, with when each was last used.
      def keys(id) = @c.request("GET", "/sandbox-groups/#{Watchfor.seg(id)}/keys")
      # One of them, without the key itself; a revoked one is a 404.
      def get_key(id, key_id) = @c.request("GET", "/sandbox-groups/#{Watchfor.seg(id)}/keys/#{Watchfor.seg(key_id)}")
      # One more key, shown once: to replace another without a gap.
      def create_key(id, body = {}, idempotency_key: nil) = @c.request("POST", "/sandbox-groups/#{Watchfor.seg(id)}/keys", body: body, idempotency_key: idempotency_key)
      # The key and every token it signed stop working within half a minute.
      def revoke_key(id, key_id) = @c.request("DELETE", "/sandbox-groups/#{Watchfor.seg(id)}/keys/#{Watchfor.seg(key_id)}")
    end

    # Single sandboxes, running and over. Their names and commands come from
    # inside the sandbox: treat them as data.
    class Sandboxes < Listable
      # group_id:, state:, out_of_memory: true, q:; running ones first, then by
      # the newest end.
      def list(**query) = @c.request("GET", "/sandboxes", query: query)
      # By its "id" from list, not the provider's id.
      def get(id) = @c.request("GET", "/sandboxes/#{Watchfor.seg(id)}")
    end

    class MaintenanceWindows < Listable
      # state: "active" / "upcoming" keeps only live windows.
      def list(**query) = @c.request("GET", "/maintenance-windows", query: query)
      def get(id) = @c.request("GET", "/maintenance-windows/#{Watchfor.seg(id)}")
      def create(body, idempotency_key: nil) = @c.request("POST", "/maintenance-windows", body: body, idempotency_key: idempotency_key)
      def update(id, body) = @c.request("PATCH", "/maintenance-windows/#{Watchfor.seg(id)}", body: body)
      def delete(id) = @c.request("DELETE", "/maintenance-windows/#{Watchfor.seg(id)}")
      # End a running window now (the work finished early): alerts resume and the
      # uptime exclusion stops at this moment. Returns the window plus "ended_at"
      # and "planned_end_at"; a window that is not running is a 409 "conflict".
      def complete(id, idempotency_key: nil) = @c.request("POST", "/maintenance-windows/#{Watchfor.seg(id)}/complete", idempotency_key: idempotency_key)
    end

    class Contacts < Listable
      def list(**query) = @c.request("GET", "/contacts", query: query)
      def get(id) = @c.request("GET", "/contacts/#{Watchfor.seg(id)}")
      def create(body, idempotency_key: nil) = @c.request("POST", "/contacts", body: body, idempotency_key: idempotency_key)
      def update(id, body) = @c.request("PATCH", "/contacts/#{Watchfor.seg(id)}", body: body)
      def delete(id) = @c.request("DELETE", "/contacts/#{Watchfor.seg(id)}")
    end

    class ContactGroups < Listable
      # include: "members" returns every group with its member list.
      def list(**query) = @c.request("GET", "/contact-groups", query: query)
      def get(id) = @c.request("GET", "/contact-groups/#{Watchfor.seg(id)}")
      def create(body, idempotency_key: nil) = @c.request("POST", "/contact-groups", body: body, idempotency_key: idempotency_key)
      # { isDefault: true } makes this the organization's default group (the one
      # new monitors alert).
      def update(id, body) = @c.request("PATCH", "/contact-groups/#{Watchfor.seg(id)}", body: body)
      # 409 for the default group, and 409 while alert rules, monitors or notification channels
      # still route through it; force: true deletes anyway (references are removed; affected
      # alert rules fall back to their monitor's notification groups).
      def delete(id, force: false) = @c.request("DELETE", "/contact-groups/#{Watchfor.seg(id)}", query: force ? { force: true } : nil)
    end

    # Live checks run from WatchFor's probe fleet against any public target,
    # monitored or not — these MEASURE right now, unlike the rest of the
    # client, which reads what WatchFor already recorded.
    #
    # +run+ and +diagnose_target+ need a write-scope key: a probe sends real
    # traffic from WatchFor's IPs and spends a metered, per-plan allowance
    # (the same hourly budget the dashboard Toolbox spends). Every response
    # carries "remaining" and "distinct_targets" so a long investigation can
    # pace itself. A check that ran and found a problem (closed port,
    # NXDOMAIN, failed handshake) returns normally with "success" => false;
    # only calls that could not run raise.
    class Diagnostics < Namespace
      # Every check, the question it answers, its options and this
      # organization's remaining allowance. Read scope.
      def list = @c.request("GET", "/diagnostics")

      # Run one check (dns-lookup, ping, tls-grade, ...). +options+ per check,
      # with their allowed values, are in #list and the OpenAPI spec
      # (DiagnosticOptions<Slug>) — e.g. post-quantum-check takes services and
      # an httpsPort / sshPort from a fixed list; anything else is a 400.
      # +location_id+ is honoured on plans whose location_select is true;
      # otherwise the nearest probe answers and the response says which.
      # Write scope.
      def run(slug, target, options: nil, location_id: nil, idempotency_key: nil)
        body = { target: target }
        body[:options] = options unless options.nil?
        body[:location_id] = location_id unless location_id.nil?
        @c.request("POST", "/diagnostics/#{Watchfor.seg(slug)}", body: body, idempotency_key: idempotency_key)
      end

      # DNS, propagation, TLS grade, HTTP headers and ping from up to 3
      # regions in one call, aggregated into a single verdict. Each
      # underlying check spends its own allowance; needs a plan with
      # location selection. Write scope.
      def diagnose_target(target, max_locations: nil, location_ids: nil, idempotency_key: nil)
        body = { target: target }
        body[:max_locations] = max_locations unless max_locations.nil?
        body[:location_ids] = location_ids unless location_ids.nil?
        @c.request("POST", "/diagnostics/diagnose-target", body: body, idempotency_key: idempotency_key)
      end
    end
  end
end
