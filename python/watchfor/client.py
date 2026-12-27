"""WatchFor REST API client (zero-dependency, stdlib only).

Usage::

    from watchfor import WatchFor

    wf = WatchFor(api_key="wf_live_...")
    print(wf.summary())
    for m in wf.monitors.list()["data"]:
        print(m["name"], m["status"])

An OAuth access token reaches every organization its user belongs to; pick
one with ``organization`` (sent as ``X-WatchFor-Organization``)::

    acme = WatchFor(api_key=oauth_token, organization="<org id>")
    other = acme.with_organization("<another org id>")

Every paginated list walks page by page with an ``iter_*`` generator, and
``max_retries`` turns on retries (off by default)::

    wf = WatchFor(api_key="wf_live_...", max_retries=3)
    for incident in wf.incidents.iter_all(status="resolved"):
        print(incident["id"])
"""

from __future__ import annotations

import email.utils
import http.client
import json
import random
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Iterator, List, Optional, Union

from ._version import __version__

DEFAULT_BASE_URL = "https://watchfor.io/api/v1"

#: The request header that selects the organization an OAuth token acts on.
ORGANIZATION_HEADER = "X-WatchFor-Organization"

#: First retry backoff in seconds; it doubles per attempt (with jitter).
RETRY_BASE_DELAY = 0.5
#: Longest single wait between retries, unless ``max_retry_delay`` says otherwise.
DEFAULT_MAX_RETRY_DELAY = 30.0

#: Methods safe to send twice (the API docs: GET, PATCH and DELETE are
#: idempotent by nature). A POST is retried after a 5xx or a network error
#: only when it carries an ``Idempotency-Key``.
_IDEMPOTENT_METHODS = {"GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"}

#: Status-0 codes of a request that never got an HTTP answer (DNS, refused or
#: reset connection, TLS, timeout): ``_send`` raises them as ``WatchForError``
#: and they are retried like a 5xx. Status 0 ``invalid_request`` (an id
#: refused before sending) is never retried.
_NO_RESPONSE_CODES = frozenset({"network_error", "timeout"})

class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect: urllib's own handler would repeat the request
    with all of its headers, ``Authorization`` included, at whatever address
    the answer names — another host, even plain http — and turn a POST into a
    GET. A 3xx is raised as ``WatchForError`` code ``redirect`` instead."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: PLR0913
        return None


def _opener() -> urllib.request.OpenerDirector:
    """``urlopen`` without redirects; TLS verification as usual. Built per
    request, so proxy settings (``https_proxy``, ``no_proxy``…) are read when
    the call is made, even if they were set after the import."""
    return urllib.request.build_opener(_NoRedirect)


def _redirect_message(status: int, url: str, location: Optional[str]) -> str:
    target = f" to {urllib.parse.urljoin(url, location)}" if location else ""
    return (
        f"HTTP {status} redirect from {url}{target} — not followed, so the API key "
        "is only ever sent to the base URL. Set base_url to the address the API "
        "answers on, e.g. https://watchfor.io (WATCHFOR_BASE_URL)."
    )


JsonDict = dict[str, Any]
#: A list parameter the API takes comma-separated: a list or a ready string.
Csv = Union[str, List[str]]


class WatchForError(Exception):
    """Raised when the API returns a non-2xx response, and for every request
    that got no response.

    Carries the HTTP ``status`` and the API's structured ``code`` and
    ``message`` (WatchFor errors are always ``{"error":{"code","message"}}``),
    plus ``retry_after`` (seconds, from ``Retry-After``) on a 429 or 503. Status
    ``0`` means no response: code ``timeout``, ``network_error`` (DNS,
    refused or reset connection, TLS) or ``invalid_request`` (an id that is
    empty, "." or "..", refused before sending). A 3xx is never followed: code
    ``redirect``, and the message names where it pointed.
    """

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        retry_after: Optional[float] = None,
    ):
        super().__init__(f"[{status}] {code}: {message}")
        self.status = status
        self.code = code
        self.message = message
        self.retry_after = retry_after


def _nothing_was_done(exc: "WatchForError") -> bool:
    """The API's own 503 (``service_unavailable``, e.g. an incident
    acknowledge that could not be queued) promises that nothing was done, so
    like a 429 it is safe to send again whatever the method. A 503 without
    that code (a proxy, a deploy) promises nothing: it follows the 5xx
    rule."""
    return exc.status == 503 and exc.code == "service_unavailable"


def _seg(value: Any) -> str:
    """One path segment, percent-encoded: an id holding "/", "?" or "#" can
    never reach another path or the query string. An empty, "." or ".." id
    would be resolved away on the way (``/monitors/m/alert-rules/..`` is
    ``/monitors/m``), so it is refused before anything is sent."""
    text = str(value)
    if text in ("", ".", ".."):
        shown = "empty" if text == "" else f'"{text}"'
        raise WatchForError(0, "invalid_request", f"An id can't be {shown}; nothing was sent.")
    return urllib.parse.quote(text, safe="")


def normalize_base_url(base_url: Optional[str]) -> str:
    """The API base, whichever form was given: ``https://watchfor.io`` and
    ``https://watchfor.io/api/v1`` (with or without a trailing slash) both
    become ``https://watchfor.io/api/v1`` — the npm SDK takes the origin, so
    one ``WATCHFOR_BASE_URL`` works for all three SDKs."""
    base = (base_url or "").strip().rstrip("/") or "https://watchfor.io"
    if not base.lower().endswith("/api/v1"):
        base += "/api/v1"
    return base


_LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def assert_secure_base_url(base_url: str) -> None:
    """Refuse a base URL that would send the API key in cleartext.

    Over ``http://`` the key went out unencrypted and the server's https
    redirect then failed the call with a bare "HTTP 308". Only localhost may
    use http (a local server or a test double) — the same rule as the npm
    and Ruby SDKs.
    """
    parsed = urllib.parse.urlsplit(base_url)
    if parsed.scheme == "https":
        return
    if parsed.scheme == "http" and (parsed.hostname or "") in _LOCAL_HOSTS:
        return
    raise ValueError(
        f"base_url must use https:// (got {parsed.scheme}://{parsed.netloc}) — "
        "the API key would be sent unencrypted; http:// is only allowed for localhost"
    )


def _not_api_message(status: int, url: str) -> str:
    return (
        f"HTTP {status} from {url} — the response is not WatchFor API JSON. "
        "Is the base URL right? Use the origin, e.g. https://watchfor.io "
        "(WATCHFOR_BASE_URL)."
    )


def parse_retry_after(value: Optional[str], now: Optional[float] = None) -> Optional[float]:
    """``Retry-After`` in seconds — the header may be a number of seconds or
    an HTTP date. ``None`` when absent or unreadable."""
    raw = (value or "").strip()
    if not raw:
        return None
    try:
        return max(0.0, float(raw))
    except ValueError:
        pass
    try:
        at = email.utils.parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        return None
    if at is None:
        return None
    return max(0.0, at.timestamp() - (time.time() if now is None else now))


def retry_delay(
    attempt: int,
    retry_after: Optional[float],
    max_delay: float,
    rand: Callable[[], float] = random.random,
) -> Optional[float]:
    """Seconds to wait before retry number ``attempt + 1``, or ``None`` to
    give up. ``Retry-After`` wins when the API sent one (a wait longer than
    ``max_delay`` is not worth blocking on: the error is raised at once,
    with ``retry_after``); otherwise exponential backoff with jitter — half
    the step plus a random half. Same rule in the npm and Ruby SDKs."""
    if retry_after is not None:
        return None if retry_after > max_delay else retry_after
    step = min(max_delay, RETRY_BASE_DELAY * (2**attempt))
    return step / 2 + rand() * (step / 2)


def _paginate(
    fetch_page: Callable[[Optional[str]], Any], cursor: Optional[str] = None
) -> Iterator[Any]:
    """Walk a cursor-paginated list one page at a time: the next page is
    fetched only when the current one has been consumed, and the walk stops
    when the API says there is no next page (``has_more`` false or no
    ``next_cursor``)."""
    while True:
        page = fetch_page(cursor)
        yield from page.get("data") or []
        following = page.get("next_cursor")
        # A repeated cursor would loop forever: stop instead.
        if page.get("has_more") is False or not following or following == cursor:
            return
        cursor = following


def _clean_query(query: Optional[dict[str, Any]]) -> dict[str, str]:
    if not query:
        return {}
    out: dict[str, str] = {}
    for k, v in query.items():
        if v is None or v == "":
            continue
        if isinstance(v, (list, tuple, set, frozenset)):
            # A list goes as one comma-separated value, the way the API takes
            # lists (``ids``, ``include``): never the Python repr.
            joined = ",".join(str(item) for item in v)
            if joined:
                out[k] = joined
            continue
        out[k] = str(v).lower() if isinstance(v, bool) else str(v)
    return out


class WatchFor:
    """Client for the WatchFor REST API (``/api/v1``).

    :param api_key: A ``wf_live_...`` key created in Settings -> API keys, or
        an OAuth access token.
    :param base_url: Override the API base (e.g. for a self-hosted instance)
        — the origin (``https://watchfor.io``) or the full base
        (``https://watchfor.io/api/v1``); both work.
    :param timeout: Per-request timeout in seconds.
    :param organization: Organization id to act on, sent as
        ``X-WatchFor-Organization``. For OAuth tokens, which reach every
        organization their user belongs to (omitted: the user's oldest owned
        organization, else their oldest membership). An API key belongs to
        one organization: leave it unset or pass that same id — any other id
        is 403 ``forbidden``.
    :param max_retries: Retries per call (default 0 = off, as before). A 429
        is retried for every method (the API refused the call before doing
        anything), and so is a 503 ``service_unavailable`` (the API says
        nothing was done); a 5xx, a timeout or a network error only for
        GET/PATCH/PUT/DELETE, or a POST sent with an ``idempotency_key`` — a
        plain POST could run twice. Other 4xx are never retried. Waits follow
        ``Retry-After`` when sent, else exponential backoff with jitter from
        0.5 s.
    :param max_retry_delay: Longest single wait between retries in seconds
        (default 30). A ``Retry-After`` longer than this is not waited out:
        the error is raised at once with ``retry_after``.
    """

    def __init__(
        self,
        api_key: str,
        base_url: str = DEFAULT_BASE_URL,
        timeout: float = 30.0,
        organization: Optional[str] = None,
        max_retries: int = 0,
        max_retry_delay: float = DEFAULT_MAX_RETRY_DELAY,
    ):
        if not api_key:
            raise ValueError("api_key is required")
        if isinstance(max_retries, bool) or not isinstance(max_retries, int) or max_retries < 0:
            raise ValueError("max_retries must be a whole number >= 0")
        self.api_key = api_key
        self.base_url = normalize_base_url(base_url)
        assert_secure_base_url(self.base_url)
        self.timeout = timeout
        self.max_retries = max_retries
        self.max_retry_delay = max_retry_delay
        self.organization: Optional[str] = (organization or "").strip() or None
        # Resource namespaces (mirror the TypeScript SDK).
        self.organizations = _Organizations(self)
        self.monitors = _Monitors(self)
        self.alert_rules = _AlertRules(self)
        self.incidents = _Incidents(self)
        self.hosts = _Hosts(self)
        self.homes = _Homes(self)
        self.sandbox_groups = _SandboxGroups(self)
        self.sandboxes = _Sandboxes(self)
        self.status_pages = _StatusPages(self)
        self.third_party_services = _ThirdPartyServices(self)
        self.on_call = _OnCall(self)
        self.members = _Members(self)
        self.notification_channels = _NotificationChannels(self)
        self.maintenance_windows = _MaintenanceWindows(self)
        self.contacts = _Contacts(self)
        self.contact_groups = _ContactGroups(self)
        self.diagnostics = _Diagnostics(self)
        self.playwright = _Playwright(self)
        self.variables = _Variables(self)

    def with_organization(self, organization: Optional[str]) -> "WatchFor":
        """A new client acting on another organization (same credential and
        settings); ``None`` drops the header so the credential's default
        organization applies. This client is left unchanged."""
        return WatchFor(
            api_key=self.api_key,
            base_url=self.base_url,
            timeout=self.timeout,
            organization=organization,
            max_retries=self.max_retries,
            max_retry_delay=self.max_retry_delay,
        )

    # ── core request ────────────────────────────────────────────────
    def request(
        self,
        method: str,
        path: str,
        query: Optional[dict[str, Any]] = None,
        body: Optional[Any] = None,
        idempotency_key: Optional[str] = None,
        text: bool = False,
    ) -> Any:
        url = self.base_url + path
        q = _clean_query(query)
        if q:
            url += "?" + urllib.parse.urlencode(q)
        data = None
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Accept": "text/plain, application/json" if text else "application/json",
            "User-Agent": f"watchfor-python/{__version__}",
        }
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        if self.organization:
            headers[ORGANIZATION_HEADER] = self.organization

        # Safe to send again after a 5xx or a lost connection?
        replayable = method in _IDEMPOTENT_METHODS or bool(idempotency_key)
        attempt = 0
        while True:
            try:
                return self._send(method, url, data, headers, text)
            except WatchForError as exc:
                retryable = exc.status == 429 or _nothing_was_done(exc) or (
                    replayable
                    and (
                        exc.status >= 500
                        or (exc.status == 0 and exc.code in _NO_RESPONSE_CODES)
                    )
                )
                wait = self._retry_wait(attempt, exc.retry_after) if retryable else None
                if wait is None:
                    raise
            self._sleep(wait)
            attempt += 1

    def _retry_wait(self, attempt: int, retry_after: Optional[float]) -> Optional[float]:
        if attempt >= self.max_retries:
            return None
        return retry_delay(attempt, retry_after, self.max_retry_delay)

    def _sleep(self, seconds: float) -> None:
        """Separate so tests can skip the real wait."""
        time.sleep(seconds)

    def _send(
        self,
        method: str,
        url: str,
        data: Optional[bytes],
        headers: Dict[str, str],
        text: bool,
    ) -> Any:
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with _opener().open(req, timeout=self.timeout) as resp:
                raw = resp.read()
                if text:
                    return raw.decode("utf-8")
                if not raw.strip():
                    return {"ok": True, "status": resp.status}
                try:
                    return json.loads(raw)
                except ValueError:
                    # An HTML page (wrong base URL, a proxy) — say so instead
                    # of a bare JSONDecodeError.
                    raise WatchForError(
                        resp.status, "invalid_response", _not_api_message(resp.status, url)
                    ) from None
        except urllib.error.HTTPError as exc:  # noqa: PERF203
            if 300 <= exc.code < 400:
                location = exc.headers.get("Location") if exc.headers else None
                exc.close()
                raise WatchForError(
                    exc.code, "redirect", _redirect_message(exc.code, url, location)
                ) from None
            raw = exc.read()
            code, message = "http_error", f"HTTP {exc.code}"
            try:
                parsed = json.loads(raw)
                err = parsed.get("error", {}) if isinstance(parsed, dict) else {}
                code = err.get("code", code)
                message = err.get("message", message)
            except Exception:  # noqa: BLE001
                if raw and raw.strip():
                    message = _not_api_message(exc.code, url)
            retry = parse_retry_after(exc.headers.get("Retry-After") if exc.headers else None)
            raise WatchForError(exc.code, code, message, retry) from None
        except (socket.timeout, TimeoutError):
            raise WatchForError(
                0, "timeout", f"No response from {self.base_url} within {self.timeout}s (timeout)"
            ) from None
        except (OSError, http.client.HTTPException) as exc:
            # DNS, refused or reset connections, TLS failures (URLError,
            # ConnectionError and ssl.SSLError are OSErrors): one error type
            # for the caller to catch, status 0 like a timeout.
            reason = getattr(exc, "reason", None) or exc
            if isinstance(reason, (socket.timeout, TimeoutError)):
                raise WatchForError(
                    0, "timeout", f"No response from {self.base_url} within {self.timeout}s (timeout)"
                ) from None
            raise WatchForError(
                0, "network_error", f"Could not reach {self.base_url}: {reason}"
            ) from None

    # ── top-level reads ─────────────────────────────────────────────
    def me(self) -> Any:
        """The credential's scope and the organization it acts on — with an
        OAuth token, the one ``organization`` selected."""
        return self.request("GET", "/me")

    def batch(self, operations: List[JsonDict]) -> Any:
        """Run up to 20 operations in one request — each a
        ``{"method", "path", "body"?}`` dict with a relative /api/v1 path.
        They run with the same credential and organization, so scopes,
        validation and rate limits apply per operation; ``results`` come back
        in request order as ``{"status", "body"}``."""
        return self.request("POST", "/batch", body={"operations": operations})

    def openapi_spec(self) -> Any:
        """The OpenAPI 3.1 document this client wraps (no key needed)."""
        return self.request("GET", "/openapi.json")

    def summary(self) -> Any:
        """One-call org snapshot: monitor status counts + active incidents."""
        return self.request("GET", "/summary")

    def metrics(
        self,
        tag: Optional[str] = None,
        type: Optional[str] = None,  # noqa: A002 - mirrors the API parameter
        monitor_id: Optional[str] = None,
        include_hosts: Optional[bool] = None,
    ) -> str:
        """The organization in Prometheus text format (Pro plan and above).

        Status, uptime, response times, expiry, heartbeats and hosts; cached
        for 60 s server-side. Filters take comma-separated values.
        """
        query = {
            "tag": tag,
            "type": type,
            "monitor_id": monitor_id,
            "include_hosts": None if include_hosts is None else str(include_hosts).lower(),
        }
        return self.request("GET", "/metrics", query=query, text=True)

    def plan(self) -> Any:
        """Current plan, its limits and usage."""
        return self.request("GET", "/plan")

    def incident_stats(self, period: Optional[str] = None) -> Any:
        """Aggregate incident stats (period: 24h / 7d / 30d / 90d)."""
        return self.request("GET", "/incidents/stats", query={"period": period})

    def report(
        self,
        period: Optional[str] = None,
        from_: Optional[str] = None,
        to: Optional[str] = None,
        monitor_ids: Optional[Csv] = None,
        tags: Optional[Csv] = None,
        sections: Optional[Csv] = None,
        response_time: Optional[bool] = None,
        monitors_table: Optional[bool] = None,
        insights: Optional[bool] = None,
        incident_status: Optional[Csv] = None,
    ) -> Any:
        """Org report vs the previous period (period: 7d / 30d, or from_/to
        ISO 8601 on advanced-reports plans): uptime, incidents, MTTR/MTBF,
        response-time trend, per-monitor rows, type-aware sections and
        plain-language insights.

        Scoping (advanced-reports plans): ``monitor_ids`` / ``tags`` (union),
        ``sections`` (locations, ssl, domains, cwv, heartbeat, blacklist, mcp,
        hosts), ``incident_status`` (acknowledged, resolved, open). ``False``
        for ``response_time`` / ``monitors_table`` / ``insights`` drops that
        block."""

        def _csv(v: Optional[Csv]) -> Optional[str]:
            if v is None:
                return None
            return v if isinstance(v, str) else ",".join(v)

        query: Dict[str, Any] = {
            "monitor_ids": _csv(monitor_ids),
            "tags": _csv(tags),
            "sections": _csv(sections),
            "incident_status": _csv(incident_status),
            "response_time": response_time,
            "monitors_table": monitors_table,
            "insights": insights,
        }
        if from_ or to:
            query.update({"from": from_, "to": to})
        else:
            query["period"] = period
        return self.request("GET", "/reports", query=query)

    def report_schedules(self) -> Any:
        """The org's two report-email cadences (weekly + monthly)."""
        return self.request("GET", "/reports/schedules")

    def set_report_schedule(
        self,
        frequency: str,
        enabled: Optional[bool] = None,
        recipients: Optional[list] = None,
    ) -> Any:
        """Toggle the weekly/monthly report email and/or replace its
        recipients (max 5). Enabling needs at least one recipient;
        clearing the recipients disables the cadence."""
        body: dict = {}
        if enabled is not None:
            body["enabled"] = enabled
        if recipients is not None:
            body["recipients"] = recipients
        return self.request("PATCH", f"/reports/schedules/{_seg(frequency)}", body=body)

    def locations(self) -> Any:
        """Probe locations a monitor can run from. Each lists ``capabilities``
        (``ipv6``, ``port25``, ``chromium``, ``playwright``) as its probers
        report them; a monitor whose ``required_capabilities`` it lacks can't
        use it (400 on save). ``whole_regions_only`` true (Free): send every
        id of a region (``browser`` ones only for browser checks); one city
        alone is refused with a 403 that lists the region's ids."""
        return self.request("GET", "/locations")

    def monitor_types(self, **query: Any) -> Any:
        """Catalog of every monitor type: target format, config, alert metrics.
        ``type="http"`` narrows to one; ``include="schema"`` adds to every
        config field the JSON Schema of its value as the server validates it
        and lists the server-owned keys as ``read_only`` (for code
        generators)."""
        return self.request("GET", "/meta/monitor-types", query=query)

    def notifications(self, **query: Any) -> Any:
        """Alert-notification delivery history."""
        return self.request("GET", "/notifications", query=query)

    def iter_notifications(self, **query: Any) -> Iterator[Any]:
        """Every delivery matching the filters, newest first, page by page."""
        return _paginate(
            lambda cursor: self.notifications(**{**query, "cursor": cursor}),
            query.get("cursor"),
        )

    def activity(self, **query: Any) -> Any:
        """Organization audit trail."""
        return self.request("GET", "/activity", query=query)

    def iter_activity(self, **query: Any) -> Iterator[Any]:
        """The whole audit trail matching the filters, newest first, page by
        page."""
        return _paginate(
            lambda cursor: self.activity(**{**query, "cursor": cursor}),
            query.get("cursor"),
        )


class _Namespace:
    def __init__(self, client: WatchFor):
        self._c = client


class _Listable(_Namespace):
    """A namespace whose ``list(**query)`` is cursor-paginated."""

    def list(self, **query: Any) -> Any:  # pragma: no cover - overridden
        raise NotImplementedError

    def iter_all(self, **query: Any) -> Iterator[Any]:
        """Every item matching the filters, fetched page by page as you
        consume them: ``for m in wf.monitors.iter_all(tag="prod")``.
        ``limit`` is the page size; ``cursor`` starts mid-list."""
        return _paginate(
            lambda cursor: self.list(**{**query, "cursor": cursor}),
            query.get("cursor"),
        )


class _Organizations(_Namespace):
    def list(self) -> Any:
        """The organizations this credential can act on — the ids
        ``organization`` / ``with_organization()`` accept. An OAuth token
        lists every organization of its user (``role``, plus ``is_default`` for
        the one used without ``organization`` and ``is_current`` for the one
        the request acted on); an API key only its own (``role`` None)."""
        return self._c.request("GET", "/organizations")


class _Monitors(_Listable):
    def list(self, **query: Any) -> Any:
        """Filters: ``q``, ``type``, ``status``, ``tag``, ``limit``, ``cursor``,
        plus the bulk read — ``ids`` (up to 100 monitor ids, a list or a
        comma-separated string; an id that is not a monitor of the
        organization is simply absent from the answer) and ``include``
        (``"config"``: each monitor's settings as ``get()`` returns them;
        ``"alert_rules"``: an ``alert_rules`` list per monitor).
        ``list(ids=ids, include=["config", "alert_rules"], limit=100)`` reads
        100 monitors and their rules in one request."""
        return self._c.request("GET", "/monitors", query=query)

    def get(self, monitor_id: str) -> Any:
        """The monitor plus ``available_metrics`` (alert metrics valid for its
        type) and ``alerting_state`` — what the alerting engine sees right now
        (alerted, recovering n of m, failing/confirming n of m; ``None`` when
        every rule is healthy)."""
        return self._c.request("GET", f"/monitors/{_seg(monitor_id)}")

    def bulk(
        self,
        action: str,
        ids: List[str],
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """Pause, resume or delete (``action``) up to 100 monitors in one call;
        ids that are not yours or need no change come back in ``skipped``."""
        return self._c.request(
            "POST",
            "/monitors/bulk",
            body={"action": action, "ids": ids},
            idempotency_key=idempotency_key,
        )

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        """Create a monitor; ``config`` keys per type come from ``monitor_types()``.

        Credentials (catalog fields marked ``secret`` — mailbox/SMTP/FTP
        passwords, SSH keys, HTTP/API/MCP auth passwords and bearer tokens,
        credential header values) are write-only: stored encrypted and
        returned as ``"[redacted]"``. ``{{NAME}}`` in an auth field, header
        value or request body uses an org variable or secret.
        """
        return self._c.request(
            "POST", "/monitors", body=body, idempotency_key=idempotency_key
        )

    def update(self, monitor_id: str, body: JsonDict) -> Any:
        """Partial update; ``config`` is merged (omitted keys kept, ``None`` removes).

        A credential read back as ``"[redacted]"`` is kept when omitted or
        sent back unchanged. Changing the server, port, TLS mode or login it
        is used with (HTTP: the URL's host, port or scheme) needs it again in
        the same call (else 400). ``check_queued: True`` in the result means
        the change (target, port, credentials, TLS, request...) dispatched one
        immediate check, outside the Run-now budget; ``check_blocked`` says why
        it didn't run when no selected location can run the monitor right now.
        """
        return self._c.request("PATCH", f"/monitors/{_seg(monitor_id)}", body=body)

    def delete(self, monitor_id: str) -> Any:
        return self._c.request("DELETE", f"/monitors/{_seg(monitor_id)}")

    def pause(self, monitor_id: str) -> Any:
        return self._c.request("POST", f"/monitors/{_seg(monitor_id)}/pause")

    def resume(self, monitor_id: str) -> Any:
        return self._c.request("POST", f"/monitors/{_seg(monitor_id)}/resume")

    def check_now(self, monitor_id: str) -> Any:
        """Dispatch one out-of-schedule check now (202); the result lands in
        ``checks()`` moments later. 409 when no selected location can run the
        monitor right now (e.g. it needs IPv6 and none of them has it)."""
        return self._c.request("POST", f"/monitors/{_seg(monitor_id)}/check-now")

    def reset(self, monitor_id: str) -> Any:
        """IRREVERSIBLE: delete every check, incident, note and post-mortem of
        the monitor and start uptime over ("since reset"). The monitor and its
        configuration, alert rules, tags and locations stay."""
        return self._c.request("POST", f"/monitors/{_seg(monitor_id)}/reset")

    def baseline(self, monitor_id: str) -> Any:
        """Page integrity monitors: the accepted baseline of every watched page
        (whether it has one, when and how it was captured)."""
        return self._c.request("GET", f"/monitors/{_seg(monitor_id)}/baseline")

    def accept_baseline(
        self,
        monitor_id: str,
        pages: Optional[List[str]] = None,
        idempotency_key: Optional[str] = None,
        fresh: bool = False,
        elements: Optional[List[str]] = None,
        dry_run: bool = False,
    ) -> Any:
        """Page integrity and SEO monitors: accept what the newest check saw as
        the new baseline — all pages, or only ``pages``. Open change incidents
        resolve at once when nothing else differs (``incidents_resolved``).
        From a deploy pipeline pass ``fresh=True``: the pages are checked
        first and that check is accepted (``status`` "pending" = still
        running, it finishes on its own — see ``baseline()["fresh_accept"]``);
        unfetched pages come back in ``skipped``. SEO only: ``elements``
        (e.g. ``["title", "description", "h1"]``) accepts only changes of
        those tracked elements and returns pages with any other change in
        ``held`` (still alerting); ``dry_run=True`` answers without writing."""
        body: Dict[str, Any] = {}
        if pages:
            body["pages"] = pages
        if fresh:
            body["fresh"] = True
        if elements:
            body["elements"] = elements
        if dry_run:
            body["dry_run"] = True
        return self._c.request(
            "POST",
            f"/monitors/{_seg(monitor_id)}/baseline",
            body=body,
            idempotency_key=idempotency_key,
        )

    def set_expected_change_window(
        self,
        monitor_id: str,
        window: Optional[int] = None,
        note: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """MCP monitors: release marker - call it from a deploy pipeline before
        the rollout. During the window (``window`` minutes, 1-60, default 15)
        tool-inventory drift doesn't open an incident; the change is recorded
        in the drift timeline as "Expected - release marker". Only the drift
        rules (Tool Inventory Changed) are covered - downtime still pages.
        Markers stack; 12 per hour per monitor (429).
        Page integrity monitors -> 400 (use ``accept_baseline(id, fresh=True)``
        after the deploy); no enabled drift rule -> 409."""
        body: JsonDict = {"note": note} if note is not None else {}
        return self._c.request(
            "POST",
            f"/monitors/{_seg(monitor_id)}/expected-change",
            query={"window": window},
            body=body,
            idempotency_key=idempotency_key,
        )

    def runs(
        self,
        monitor_id: str,
        status: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> Any:
        """Browser checks: runs, newest first (``status`` failed | flaky)."""
        return self._c.request(
            "GET",
            f"/monitors/{_seg(monitor_id)}/runs",
            query={"status": status, "limit": limit, "cursor": cursor},
        )

    def iter_runs(
        self,
        monitor_id: str,
        status: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> Iterator[Any]:
        """Browser checks: every run, newest first, page by page."""
        return _paginate(
            lambda c: self.runs(monitor_id, status=status, limit=limit, cursor=c),
            cursor,
        )

    def run(self, monitor_id: str, run_id: str) -> Any:
        """Browser checks: one run — steps, errors, Web Vitals, screenshot URLs
        (15 min) and the trace-viewer link."""
        return self._c.request("GET", f"/monitors/{_seg(monitor_id)}/runs/{_seg(run_id)}")

    def script_versions(self, monitor_id: str) -> Any:
        """Browser checks: saved script versions (last 50)."""
        return self._c.request("GET", f"/monitors/{_seg(monitor_id)}/script/versions")

    def script_version(self, monitor_id: str, version: int) -> Any:
        return self._c.request(
            "GET", f"/monitors/{_seg(monitor_id)}/script/versions/{_seg(version)}"
        )

    def uptime(
        self,
        monitor_id: str,
        period: Optional[str] = None,
        series: bool = False,
    ) -> Any:
        """Uptime (confirmed critical incidents only), check success and
        response-time stats. ``series=True`` (periods up to 7d) adds
        ``response_time_series`` — buckets of ``series_bucket_seconds`` (300
        for 24h, 900 for 7d) on a real time axis, oldest first."""
        return self._c.request(
            "GET",
            f"/monitors/{_seg(monitor_id)}/uptime",
            query={"period": period, "series": True if series else None},
        )

    def suggested_thresholds(
        self, monitor_id: str, metric: Optional[str] = None
    ) -> Any:
        """Thresholds for a network-distance metric (``region_scoped`` in
        the monitor-type catalog) suggested from the monitor's own checks —
        per region its p95 over its history up to 7 days, warning /
        critical, and which regions need their own. ``metric``: the metric
        ("response_time", "game.query_rtt_ms" …) or a family ("latency",
        "packet_loss", "jitter"); None = the type's first. Read-only."""
        return self._c.request(
            "GET",
            f"/monitors/{_seg(monitor_id)}/suggested-thresholds",
            query={"metric": metric},
        )

    def checks(
        self,
        monitor_id: str,
        hours: Optional[int] = None,
        limit: Optional[int] = None,
        success: Optional[bool] = None,
        cursor: Optional[str] = None,
        **query: Any,
    ) -> Any:
        """Recent probe results, newest first. Page with the response's
        ``next_cursor`` -> ``cursor`` (keep the same ``hours``/``success``);
        ``locations`` is the per-location breakdown for the whole window."""
        return self._c.request(
            "GET",
            f"/monitors/{_seg(monitor_id)}/checks",
            query={
                "hours": hours,
                "limit": limit,
                "success": success,
                "cursor": cursor,
                **query,
            },
        )

    def iter_checks(
        self,
        monitor_id: str,
        hours: Optional[int] = None,
        limit: Optional[int] = None,
        success: Optional[bool] = None,
        cursor: Optional[str] = None,
        **query: Any,
    ) -> Iterator[Any]:
        """Every check in the window, newest first, page by page (the same
        ``hours``/``success`` filters on every page)."""
        return _paginate(
            lambda c: self.checks(
                monitor_id, hours=hours, limit=limit, success=success, cursor=c, **query
            ),
            cursor,
        )

    def check_detail(self, monitor_id: str, run_id: str) -> Any:
        """One probe run in full, redacted server-side — run_id from checks()."""
        return self._c.request("GET", f"/monitors/{_seg(monitor_id)}/checks/{_seg(run_id)}")


class _AlertRules(_Namespace):
    def check_detail(self, monitor_id: str, run_id: str) -> Any:
        """Deprecated: use ``monitors.check_detail()`` — same call."""
        return self._c.monitors.check_detail(monitor_id, run_id)

    def list(self, monitor_id: str) -> Any:
        return self._c.request("GET", f"/monitors/{_seg(monitor_id)}/alert-rules")

    def get(self, monitor_id: str, rule_id: str) -> Any:
        return self._c.request(
            "GET", f"/monitors/{_seg(monitor_id)}/alert-rules/{_seg(rule_id)}"
        )

    def create(
        self, monitor_id: str, body: JsonDict, idempotency_key: Optional[str] = None
    ) -> Any:
        return self._c.request(
            "POST",
            f"/monitors/{_seg(monitor_id)}/alert-rules",
            body=body,
            idempotency_key=idempotency_key,
        )

    def update(self, monitor_id: str, rule_id: str, body: JsonDict) -> Any:
        return self._c.request(
            "PATCH", f"/monitors/{_seg(monitor_id)}/alert-rules/{_seg(rule_id)}", body=body
        )

    def delete(self, monitor_id: str, rule_id: str) -> Any:
        return self._c.request(
            "DELETE", f"/monitors/{_seg(monitor_id)}/alert-rules/{_seg(rule_id)}"
        )


class _Incidents(_Listable):
    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/incidents", query=query)

    def get(self, incident_id: int | str) -> Any:
        return self._c.request("GET", f"/incidents/{_seg(incident_id)}")

    def acknowledge(
        self, incident_id: int | str, idempotency_key: Optional[str] = None
    ) -> Any:
        """Returns the full, updated incident (so do resolve/exclude/include).

        When the alerting pipeline is behind, the acknowledgement is queued
        instead: HTTP 202 with the incident as it is now and
        ``command["status"] == "queued"`` — it takes effect in order, normally
        within seconds (poll ``get``). Already acknowledged returns the
        current incident; resolved is a 409. A 503 ``service_unavailable``
        means nothing was done: retried like a 429 when ``max_retries`` is
        set. The same ``idempotency_key`` replays the first answer."""
        return self._c.request(
            "POST",
            f"/incidents/{_seg(incident_id)}/acknowledge",
            idempotency_key=idempotency_key,
        )

    def resolve(
        self, incident_id: int | str, idempotency_key: Optional[str] = None
    ) -> Any:
        """Closes the incident (HTTP 202, usually already ``resolved``;
        already resolved → 200). When the alerting pipeline is behind,
        ``command["status"]`` is ``queued`` and the resolve takes effect in
        order within seconds (poll ``get``). 503 and ``idempotency_key`` as
        for ``acknowledge``."""
        return self._c.request(
            "POST",
            f"/incidents/{_seg(incident_id)}/resolve",
            idempotency_key=idempotency_key,
        )

    def exclude(self, incident_id: int | str, reason: Optional[str] = None) -> Any:
        """Mark a RESOLVED incident as a false positive: kept on record, left out
        of uptime, SLA, reports and the public status page. 409 while open."""
        body: JsonDict = {"reason": reason} if reason is not None else {}
        return self._c.request("POST", f"/incidents/{_seg(incident_id)}/exclude", body=body)

    def include(self, incident_id: int | str) -> Any:
        """Undo ``exclude`` - the incident counts as downtime again."""
        return self._c.request("POST", f"/incidents/{_seg(incident_id)}/include")

    def mark_maintenance(
        self, incident_id: int | str, idempotency_key: Optional[str] = None
    ) -> Any:
        """Retroactively count a RESOLVED incident as planned maintenance: it
        leaves uptime and SLA. Returns the ``maintenance_window`` recorded for
        it (marking again returns the same one); delete that window to undo."""
        return self._c.request(
            "POST",
            f"/incidents/{_seg(incident_id)}/mark-maintenance",
            idempotency_key=idempotency_key,
        )

    def accept_expected_change(
        self,
        incident_id: int | str,
        note: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """Drift incidents only (an MCP monitor's Tool Inventory Changed; others
        -> 400): mark the change as intended. An open incident is resolved
        asynchronously (``resolve_requested``; poll ``get()``) and the accept is
        recorded on the incident and drift timelines and in the Activity log.
        Accepting again returns the first accept with ``already_accepted``.
        ``note`` (up to 500 characters) says why. Only call it when the user
        confirms the change was theirs."""
        body: JsonDict = {"note": note} if note is not None else {}
        return self._c.request(
            "POST",
            f"/incidents/{_seg(incident_id)}/expected-change",
            body=body,
            idempotency_key=idempotency_key,
        )

    def get_postmortem(self, incident_id: int | str) -> Any:
        """The incident's post-mortem (404 when it has none yet -
        ``update_postmortem`` creates it)."""
        return self._c.request("GET", f"/incidents/{_seg(incident_id)}/postmortem")

    def update_postmortem(self, incident_id: int | str, body: JsonDict) -> Any:
        """Create the post-mortem draft on first use, then apply only what is
        given: ``sections`` replaces just the sections named; ``add_timeline``
        and ``add_action_items`` append (repeats skipped). Publishing and
        deleting stay in the dashboard."""
        return self._c.request(
            "PATCH", f"/incidents/{_seg(incident_id)}/postmortem", body=body
        )


class _StatusPages(_Namespace):
    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/status-pages", query=query)

    def get(self, page_id: str) -> Any:
        return self._c.request("GET", f"/status-pages/{_seg(page_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        """Create a page (``slug``, ``name``, optional ``components``,
        ``password``, ``logoPosition``…). The password is write-only; the
        logo upload and custom subdomains are dashboard-only."""
        return self._c.request(
            "POST", "/status-pages", body=body, idempotency_key=idempotency_key
        )

    def update(self, page_id: str, body: JsonDict) -> Any:
        """Partial update; a slug change frees the old URL at once.
        ``password``: a string sets it, ``None`` or ``""`` removes it."""
        return self._c.request("PATCH", f"/status-pages/{_seg(page_id)}", body=body)

    def delete(self, page_id: str) -> Any:
        return self._c.request("DELETE", f"/status-pages/{_seg(page_id)}")

    def components(self, page_id: str) -> Any:
        """The page's components in display order (all in one response)."""
        return self._c.request("GET", f"/status-pages/{_seg(page_id)}/components")

    def get_component(self, page_id: str, component_id: str) -> Any:
        return self._c.request(
            "GET", f"/status-pages/{_seg(page_id)}/components/{_seg(component_id)}"
        )

    def create_component(
        self, page_id: str, body: JsonDict, idempotency_key: Optional[str] = None
    ) -> Any:
        """Add a component at the bottom of the page: monitors
        (``monitorIds`` / ``monitorTags``) or a third-party service it
        mirrors (``thirdPartyServiceSlug``, ``thirdPartyComponents``)."""
        return self._c.request(
            "POST",
            f"/status-pages/{_seg(page_id)}/components",
            body=body,
            idempotency_key=idempotency_key,
        )

    def update_component(self, page_id: str, component_id: str, body: JsonDict) -> Any:
        """Partial update; ``monitorIds``, ``monitorTags`` and
        ``thirdPartyComponents`` replace the stored lists."""
        return self._c.request(
            "PATCH",
            f"/status-pages/{_seg(page_id)}/components/{_seg(component_id)}",
            body=body,
        )

    def delete_component(self, page_id: str, component_id: str) -> Any:
        return self._c.request(
            "DELETE", f"/status-pages/{_seg(page_id)}/components/{_seg(component_id)}"
        )

    def reorder_components(self, page_id: str, component_ids: List[str]) -> Any:
        """Set the display order: every component id of the page once, top
        first. Returns the components in the new order."""
        return self._c.request(
            "POST",
            f"/status-pages/{_seg(page_id)}/components/reorder",
            body={"componentIds": component_ids},
        )

    def announcements(self, page_id: str, **query: Any) -> Any:
        """Announcements, newest first."""
        return self._c.request("GET", f"/status-pages/{_seg(page_id)}/announcements", query=query)

    def iter_announcements(self, page_id: str, **query: Any) -> Iterator[Any]:
        """Every announcement of the page, newest first, page by page."""
        return _paginate(
            lambda cursor: self.announcements(page_id, **{**query, "cursor": cursor}),
            query.get("cursor"),
        )

    def get_announcement(self, page_id: str, announcement_id: str) -> Any:
        return self._c.request(
            "GET", f"/status-pages/{_seg(page_id)}/announcements/{_seg(announcement_id)}"
        )

    def create_announcement(
        self, page_id: str, body: JsonDict, idempotency_key: Optional[str] = None
    ) -> Any:
        """Publish an incident notice (``title``, ``body``, optional
        ``status``, ``severity``, ``affectedComponentIds``,
        ``affectedMonitorIds``); ``body`` becomes the first timeline entry."""
        return self._c.request(
            "POST",
            f"/status-pages/{_seg(page_id)}/announcements",
            body=body,
            idempotency_key=idempotency_key,
        )

    def update_announcement(
        self, page_id: str, announcement_id: str, body: JsonDict
    ) -> Any:
        """``body`` + ``status`` post an update (appends to the public
        timeline; ``resolved`` closes it); ``title``, ``severity``,
        ``affectedComponentIds`` and ``affectedMonitorIds`` edit the notice.
        Send either or both."""
        return self._c.request(
            "PATCH",
            f"/status-pages/{_seg(page_id)}/announcements/{_seg(announcement_id)}",
            body=body,
        )

    def delete_announcement(self, page_id: str, announcement_id: str) -> Any:
        """Remove from the public page (soft delete)."""
        return self._c.request(
            "DELETE", f"/status-pages/{_seg(page_id)}/announcements/{_seg(announcement_id)}"
        )


class _ThirdPartyServices(_Namespace):
    """Services a status page component can mirror (GitHub, Cloudflare,
    Stripe…)."""

    def list(self, **query: Any) -> Any:
        """The catalog; ``q`` matches the name, slug or category."""
        return self._c.request("GET", "/third-party-services", query=query)

    def get(self, slug: str) -> Any:
        """One service with the component names its status page lists."""
        return self._c.request("GET", f"/third-party-services/{_seg(slug)}")


class _OnCallSchedules(_Namespace):
    """Create and change on-call schedules. Ids are integers; people are
    member ids (``wf.members.list()``)."""

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        """Create a schedule: ``name``, ``timezone`` (IANA name), ``layers``
        (one to five, each with ``rotation``, ``anchorDate``, ``participants``
        and optionally ``handoffTime``, ``intervalDays``, ``restrictions``),
        ``enabled``. The order of ``layers`` is their position (a later layer
        wins where two cover the same time); ``participants`` rotate in the
        order given. 403 at the plan's schedule limit."""
        return self._c.request(
            "POST", "/on-call/schedules", body=body, idempotency_key=idempotency_key
        )

    def get(self, schedule_id: Union[int, str]) -> Any:
        return self._c.request("GET", f"/on-call/schedules/{_seg(schedule_id)}")

    def update(
        self, schedule_id: Union[int, str], body: JsonDict, force: bool = False
    ) -> Any:
        """Partial update. ``layers``, when sent, replaces every layer; left
        out, they stay. A schedule as ``get`` returns it can be sent back as
        it is. The answer is the definition, without ``current_on_call`` and
        ``upcoming_shifts``. Switching off (``enabled: False``) a schedule an
        escalation policy still pages is a 409; ``force=True`` switches it
        off anyway (those steps then page nobody)."""
        return self._c.request(
            "PATCH",
            f"/on-call/schedules/{_seg(schedule_id)}",
            query={"force": True} if force else None,
            body=body,
        )

    def delete(self, schedule_id: Union[int, str], force: bool = False) -> Any:
        """409 while an escalation policy still pages the schedule;
        ``force=True`` deletes it anyway (those steps then page nobody)."""
        return self._c.request(
            "DELETE",
            f"/on-call/schedules/{_seg(schedule_id)}",
            query={"force": True} if force else None,
        )


class _OnCallOverrides(_Namespace):
    """Put one member on call for a period, whatever the rotation says."""

    def create(
        self,
        schedule_id: Union[int, str],
        body: JsonDict,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """``userId`` (a member id), ``from``, ``until`` (ISO 8601 with a
        zone). 409 when the period overlaps another override of the
        schedule."""
        return self._c.request(
            "POST",
            f"/on-call/schedules/{_seg(schedule_id)}/overrides",
            body=body,
            idempotency_key=idempotency_key,
        )

    def delete(
        self, schedule_id: Union[int, str], override_id: Union[int, str]
    ) -> Any:
        return self._c.request(
            "DELETE",
            f"/on-call/schedules/{_seg(schedule_id)}/overrides/{_seg(override_id)}",
        )


class _EscalationPolicies(_Namespace):
    """Escalation policies: steps that wait and then page a schedule, a
    member or a notification channel. A policy starts when an incident alerts
    a contact group that names it:
    ``wf.contact_groups.update(group_id, {"escalationPolicyId": policy_id})``."""

    def list(self) -> Any:
        return self._c.request("GET", "/on-call/escalation-policies")

    def get(self, policy_id: Union[int, str]) -> Any:
        return self._c.request("GET", f"/on-call/escalation-policies/{_seg(policy_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        """``name``, ``repeatCount`` (0-5), ``steps`` (each ``waitMinutes`` and
        ``targets``: ``{"type": "oncall", "scheduleId": ...}``,
        ``{"type": "user", "userId": ...}`` or
        ``{"type": "channel", "channelId": ...}``). The order of ``steps`` is
        the order they run in."""
        return self._c.request(
            "POST",
            "/on-call/escalation-policies",
            body=body,
            idempotency_key=idempotency_key,
        )

    def update(self, policy_id: Union[int, str], body: JsonDict) -> Any:
        """Partial update. ``steps``, when sent, replaces every step; left
        out, they stay."""
        return self._c.request(
            "PATCH", f"/on-call/escalation-policies/{_seg(policy_id)}", body=body
        )

    def delete(self, policy_id: Union[int, str], force: bool = False) -> Any:
        """409 while a contact group still uses the policy; ``force=True``
        deletes it anyway (the groups are detached)."""
        return self._c.request(
            "DELETE",
            f"/on-call/escalation-policies/{_seg(policy_id)}",
            query={"force": True} if force else None,
        )


class _OnCall(_Namespace):
    """On-call — who gets paged. ``get()`` lists every schedule with the
    person on call now; ``schedules``, ``overrides`` and
    ``escalation_policies`` create and change them."""

    def __init__(self, client: WatchFor):
        super().__init__(client)
        self.schedules = _OnCallSchedules(client)
        self.overrides = _OnCallOverrides(client)
        self.escalation_policies = _EscalationPolicies(client)

    def get(self) -> Any:
        return self._c.request("GET", "/on-call")


class _Members(_Namespace):
    """The organization's members — the ids on-call layers, overrides and
    escalation steps take."""

    def list(self, **query: Any) -> Any:
        """``email="ada@example.com"`` finds one person by address (exact, any
        letter case); nobody is an empty list."""
        return self._c.request("GET", "/members", query=query)


class _NotificationChannels(_Listable):
    """Where alerts are delivered (Slack, email, PagerDuty, a webhook…). A
    channel's ``contactGroupIds`` is the alert route: a monitor alerts its
    contact groups, and every enabled channel of those groups is notified.
    Channel ids are integers. Secrets are write-only: every answer masks them
    as ``"__redacted__"``."""

    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/notification-channels", query=query)

    def get(self, channel_id: Union[int, str]) -> Any:
        return self._c.request("GET", f"/notification-channels/{_seg(channel_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        """Create a channel and link it to contact groups: ``name``, ``type``,
        ``config`` (the settings of the type; a key it does not take is a 400
        naming the ones it does), ``contactGroupIds`` (omitted: the
        organization's default contact group), ``severityFilter``, ``enabled``.
        409 for a second channel of the same type and name."""
        return self._c.request(
            "POST", "/notification-channels", body=body, idempotency_key=idempotency_key
        )

    def update(self, channel_id: Union[int, str], body: JsonDict) -> Any:
        """Partial update. ``config`` merges into the stored settings, so a
        rename or new contact groups never need the secrets again;
        ``{"isDefault": True}`` makes this the organization's default channel.
        The type cannot change."""
        return self._c.request(
            "PATCH", f"/notification-channels/{_seg(channel_id)}", body=body
        )

    def delete(self, channel_id: Union[int, str], force: bool = False) -> Any:
        """409 for the organization's default channel — make another one the
        default first (``update(other_id, {"isDefault": True})``). 409 too
        while a step of an escalation policy still notifies the channel;
        ``force=True`` deletes it anyway (the answer's ``warnings`` name the
        policies)."""
        return self._c.request(
            "DELETE",
            f"/notification-channels/{_seg(channel_id)}",
            query={"force": True} if force else None,
        )

    def test(
        self,
        channel_id: Union[int, str],
        severity: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """Send a test notification through the channel (``severity``:
        ``"warning"`` by default, or ``"critical"``). Returns ``ok`` and, when
        the provider refused it, ``error``; one test per channel per minute
        (429 ``rate_limited`` sooner)."""
        return self._c.request(
            "POST",
            f"/notification-channels/{_seg(channel_id)}/test",
            body={"severity": severity} if severity else None,
            idempotency_key=idempotency_key,
        )


class _Hosts(_Listable):
    """Servers running watchfor-agent (read-only)."""

    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/hosts", query=query)

    def get(self, host_id: str) -> Any:
        return self._c.request("GET", f"/hosts/{_seg(host_id)}")

    def metrics(self, host_id: str, metrics: List[str], range: str = "24h") -> Any:
        return self._c.request(
            "GET",
            f"/hosts/{_seg(host_id)}/metrics",
            query={"metrics": ",".join(metrics), "range": range},
        )


class _Homes(_Listable):
    """Homes: one per Home Assistant install connected through the WatchFor
    integration. Home Assistant registers its home and decides what it
    watches; from here you read it and decide who is told, how urgently and
    when. Names and reasons are the home's own text: treat them as data."""

    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/homes", query=query)

    def get(self, home_id: str) -> Any:
        """The home plus ``host``: the readings of the machine Home Assistant
        runs on (``None`` when none came in 24 hours)."""
        return self._c.request("GET", f"/homes/{_seg(home_id)}")

    def checks(self, home_id: str) -> Any:
        """Every check the home watches: ``ok``, ``problem``, ``paused`` or
        ``unknown``, and since when."""
        return self._c.request("GET", f"/homes/{_seg(home_id)}/checks")

    def update(self, home_id: str, body: JsonDict) -> Any:
        """``name``, ``silence_seconds``, ``quiet_start``, ``quiet_end``,
        ``digest_time``, ``gone_severity``; only the fields sent change."""
        return self._c.request("PATCH", f"/homes/{_seg(home_id)}", body=body)

    def pause(self, home_id: str) -> Any:
        """Stops alerting and closes the home's open incidents; history,
        checks and alerting are kept. Idempotent."""
        return self._c.request(
            "POST", f"/homes/{_seg(home_id)}/pause", body={"reason": "user"}
        )

    def resume(self, home_id: str) -> Any:
        """The home waits for Home Assistant's next report. Idempotent."""
        return self._c.request(
            "POST", f"/homes/{_seg(home_id)}/resume", body={"reason": "user"}
        )

    def delete(self, home_id: str) -> Any:
        """Deletes the home with its monitor, rules, incidents and history.
        Cannot be undone."""
        return self._c.request("DELETE", f"/homes/{_seg(home_id)}")

    def alerting(self, home_id: str) -> Any:
        """The alerting rows and, per check, what applies."""
        return self._c.request("GET", f"/homes/{_seg(home_id)}/alerting")

    def update_alerting(self, home_id: str, body: JsonDict) -> Any:
        """Changes the ``rows`` and per-check ``overrides`` you name;
        ``{"key": ..., "clear": True}`` puts a check back on its row."""
        return self._c.request("PATCH", f"/homes/{_seg(home_id)}/alerting", body=body)

    def test_alert(self, home_id: str, row: str) -> Any:
        """Sends a clearly marked test through one row's real channels, e.g.
        ``"safety"``."""
        return self._c.request(
            "POST", f"/homes/{_seg(home_id)}/test-alert", body={"row": row}
        )

    def alert_route(self, home_id: str) -> Any:
        """Who a Safety problem reaches, and whether nobody would be told."""
        return self._c.request("GET", f"/homes/{_seg(home_id)}/alert-route")

    def start_alert_route(self, home_id: str, kind: str) -> Any:
        """One-click alerts for this home: ``"email"`` (needs an OAuth token,
        an API key has no account email), ``"telegram"`` (a link valid 15
        minutes) or ``"app"``."""
        return self._c.request(
            "POST", f"/homes/{_seg(home_id)}/alert-route", body={"kind": kind}
        )


class _SandboxGroups(_Listable):
    """Groups of sandboxes: the short-lived machines agents and jobs run in,
    watched from inside by sandhopper. A group has the keys, the alert rules
    (``alert_rules`` with the group's id) and the history. A key belongs on
    your backend, never into a sandbox."""

    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/sandbox-groups", query=query)

    def get(self, group_id: str) -> Any:
        """With what slowed its sandboxes down over the last 24 hours, whether
        their size is right and about what they cost."""
        return self._c.request("GET", f"/sandbox-groups/{_seg(group_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        """Makes a group with its rules and its first key, shown once
        (``create_key=False`` in the body: no key; ``paused=True``: starts
        paused). With an idempotency key a repeat within a day makes no
        second group."""
        return self._c.request(
            "POST", "/sandbox-groups", body=body, idempotency_key=idempotency_key
        )

    def update(self, group_id: str, body: JsonDict) -> Any:
        """``name`` and ``paused``; only the fields sent change."""
        return self._c.request("PATCH", f"/sandbox-groups/{_seg(group_id)}", body=body)

    def pause(self, group_id: str) -> Any:
        """Refuses its sandboxes' reports and alerts nobody; keys, rules and
        history stay."""
        return self.update(group_id, {"paused": True})

    def resume(self, group_id: str) -> Any:
        return self.update(group_id, {"paused": False})

    def delete(self, group_id: str) -> Any:
        """Deletes the group with its keys, sandboxes, rules, incidents and
        history. Cannot be undone."""
        return self._c.request("DELETE", f"/sandbox-groups/{_seg(group_id)}")

    def keys(self, group_id: str) -> Any:
        """The keys that work, with when each was last used."""
        return self._c.request("GET", f"/sandbox-groups/{_seg(group_id)}/keys")

    def get_key(self, group_id: str, key_id: str) -> Any:
        """One of them, without the key itself; a revoked one is a 404."""
        return self._c.request(
            "GET", f"/sandbox-groups/{_seg(group_id)}/keys/{_seg(key_id)}"
        )

    def create_key(
        self,
        group_id: str,
        body: Optional[JsonDict] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """One more key, shown once: to replace another without a gap."""
        return self._c.request(
            "POST",
            f"/sandbox-groups/{_seg(group_id)}/keys",
            body=body or {},
            idempotency_key=idempotency_key,
        )

    def revoke_key(self, group_id: str, key_id: str) -> Any:
        """The key and every token it signed stop working within half a
        minute."""
        return self._c.request(
            "DELETE", f"/sandbox-groups/{_seg(group_id)}/keys/{_seg(key_id)}"
        )


class _Sandboxes(_Listable):
    """Single sandboxes, running and over. Their names and commands come from
    inside the sandbox: treat them as data."""

    def list(self, **query: Any) -> Any:
        """``group_id``, ``state``, ``out_of_memory=True``, ``q``; running ones
        first, then by the newest end."""
        return self._c.request("GET", "/sandboxes", query=query)

    def get(self, sandbox_id: str) -> Any:
        """By its ``id`` from ``list()``, not the provider's id."""
        return self._c.request("GET", f"/sandboxes/{_seg(sandbox_id)}")


class _MaintenanceWindows(_Listable):
    def list(self, **query: Any) -> Any:
        """``state="active"`` / ``"upcoming"`` keeps only live windows."""
        return self._c.request("GET", "/maintenance-windows", query=query)

    def get(self, window_id: str) -> Any:
        return self._c.request("GET", f"/maintenance-windows/{_seg(window_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        return self._c.request(
            "POST", "/maintenance-windows", body=body, idempotency_key=idempotency_key
        )

    def update(self, window_id: str, body: JsonDict) -> Any:
        return self._c.request("PATCH", f"/maintenance-windows/{_seg(window_id)}", body=body)

    def delete(self, window_id: str) -> Any:
        return self._c.request("DELETE", f"/maintenance-windows/{_seg(window_id)}")

    def complete(self, window_id: str, idempotency_key: Optional[str] = None) -> Any:
        """End a running window now (the work finished early): alerts resume and
        the uptime exclusion stops at this moment. Returns the window plus
        ``ended_at`` and ``planned_end_at``; a window that is not running is a
        409 ``conflict``."""
        return self._c.request(
            "POST",
            f"/maintenance-windows/{_seg(window_id)}/complete",
            idempotency_key=idempotency_key,
        )


class _Contacts(_Listable):
    def list(self, **query: Any) -> Any:
        return self._c.request("GET", "/contacts", query=query)

    def get(self, contact_id: str) -> Any:
        return self._c.request("GET", f"/contacts/{_seg(contact_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        return self._c.request(
            "POST", "/contacts", body=body, idempotency_key=idempotency_key
        )

    def update(self, contact_id: str, body: JsonDict) -> Any:
        return self._c.request("PATCH", f"/contacts/{_seg(contact_id)}", body=body)

    def delete(self, contact_id: str) -> Any:
        return self._c.request("DELETE", f"/contacts/{_seg(contact_id)}")


class _ContactGroups(_Listable):
    def list(self, **query: Any) -> Any:
        """``include="members"`` returns every group with its member list."""
        return self._c.request("GET", "/contact-groups", query=query)

    def get(self, group_id: str) -> Any:
        return self._c.request("GET", f"/contact-groups/{_seg(group_id)}")

    def create(self, body: JsonDict, idempotency_key: Optional[str] = None) -> Any:
        return self._c.request(
            "POST", "/contact-groups", body=body, idempotency_key=idempotency_key
        )

    def update(self, group_id: str, body: JsonDict) -> Any:
        """``{"isDefault": True}`` makes this the organization's default group
        (the one new monitors alert)."""
        return self._c.request("PATCH", f"/contact-groups/{_seg(group_id)}", body=body)

    def delete(self, group_id: str, force: bool = False) -> Any:
        """409 for the default group, and 409 while alert rules, monitors or
        notification channels still route through it; ``force=True`` deletes
        anyway (references are removed; affected alert rules fall back to
        their monitor's notification groups)."""
        return self._c.request(
            "DELETE",
            f"/contact-groups/{_seg(group_id)}",
            query={"force": True} if force else None,
        )


class _Diagnostics(_Namespace):
    """Live checks run from WatchFor's probe fleet against any public
    target, monitored or not — these MEASURE right now, unlike the rest of
    the client, which reads what WatchFor already recorded.

    ``run`` and ``diagnose_target`` need a **write**-scope key: a probe
    sends real traffic from WatchFor's IPs and spends a metered, per-plan
    allowance (the same hourly budget the dashboard Toolbox spends). Every
    response carries ``remaining`` and ``distinct_targets`` so a long
    investigation can pace itself. A check that ran and found a problem
    (closed port, NXDOMAIN, failed handshake) returns normally with
    ``success: False`` — only calls that could not run raise.
    """

    def list(self) -> Any:
        """Every check, the question it answers, its options and this
        organization's remaining allowance. Read scope."""
        return self._c.request("GET", "/diagnostics")

    def run(
        self,
        slug: str,
        target: str,
        options: Optional[JsonDict] = None,
        location_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """Run one check (``dns-lookup``, ``ping``, ``tls-grade``, …).

        ``options`` per check, with their allowed values, are in ``list()``
        and the OpenAPI spec (``DiagnosticOptions<Slug>``) — e.g.
        ``post-quantum-check`` takes ``services`` and an ``httpsPort`` /
        ``sshPort`` from a fixed list; anything else is a 400.
        ``location_id`` is honoured on plans whose ``location_select`` is
        true; otherwise the nearest probe answers and the response says
        which. Write scope."""
        body: JsonDict = {"target": target}
        if options is not None:
            body["options"] = options
        if location_id is not None:
            body["location_id"] = location_id
        return self._c.request(
            "POST", f"/diagnostics/{_seg(slug)}", body=body, idempotency_key=idempotency_key
        )

    def diagnose_target(
        self,
        target: str,
        max_locations: Optional[int] = None,
        location_ids: Optional[list[str]] = None,
        idempotency_key: Optional[str] = None,
    ) -> Any:
        """DNS, propagation, TLS grade, HTTP headers and ping from up to 3
        regions in one call, aggregated into a single verdict. Each
        underlying check spends its own allowance; needs a plan with
        location selection. Write scope."""
        body: JsonDict = {"target": target}
        if max_locations is not None:
            body["max_locations"] = max_locations
        if location_ids is not None:
            body["location_ids"] = location_ids
        return self._c.request(
            "POST",
            "/diagnostics/diagnose-target",
            body=body,
            idempotency_key=idempotency_key,
        )


class _Playwright(_Namespace):
    """Browser checks: run a Playwright script once without saving it."""

    def test_run(
        self,
        script: str,
        target: str,
        location_id: Optional[str] = None,
        timeout_seconds: Optional[int] = None,
        retry: Optional[bool] = None,
    ) -> Any:
        body: Dict[str, Any] = {"script": script, "target": target}
        if location_id:
            body["location_id"] = location_id
        if timeout_seconds:
            body["timeout_seconds"] = timeout_seconds
        if retry is not None:
            body["retry"] = retry
        return self._c.request("POST", "/playwright/test-runs", body=body)

    def get_test_run(self, test_run_id: str) -> Any:
        return self._c.request("GET", f"/playwright/test-runs/{_seg(test_run_id)}")


class _Variables(_Namespace):
    """Org variables and secrets — browser checks read them as
    ``process.env.NAME``, HTTP/API/MCP checks as ``{{NAME}}``.
    Secrets are write-only: ``list()`` never returns their value."""

    def list(self) -> Any:
        return self._c.request("GET", "/variables")

    def put(
        self, name: str, value: Optional[str] = None, secret: Optional[bool] = None
    ) -> Any:
        """Create or change a variable. ``secret`` is sent only when given:
        left out, an existing variable keeps what it is (rotating a secret
        needs only ``value``) and a new one is plain. Pass ``secret=True``
        to create a secret; ``secret=False`` with the value turns a secret
        into a plain variable."""
        body: Dict[str, Any] = {}
        if secret is not None:
            body["secret"] = secret
        if value is not None:
            body["value"] = value
        return self._c.request("PUT", f"/variables/{_seg(name)}", body=body)

    def delete(self, name: str) -> Any:
        return self._c.request("DELETE", f"/variables/{_seg(name)}")
