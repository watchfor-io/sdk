# watchfor (Python)

Official Python SDK + CLI for [WatchFor](https://watchfor.io) — uptime &
infrastructure monitoring (monitors, alert rules, incidents, maintenance
windows) over the REST API. Zero dependencies (standard library only).

There is also a [TypeScript SDK](https://www.npmjs.com/package/watchfor),
an [MCP server](https://watchfor.io/docs/api/mcp) and an
[A2A agent](https://watchfor.io/docs/api/a2a) for AI agents.

## Install

```bash
pip install watchfor
```

## Quick start

```python
from watchfor import WatchFor

wf = WatchFor(api_key="wf_live_...")  # create keys in Settings → API keys

# One-call org snapshot
print(wf.summary())

# List monitors
for m in wf.monitors.list()["data"]:
    print(m["name"], m["status"])

# Create a monitor (idempotency key optional, for safe retries).
# Free plans check from whole regions; single cities are on Starter and higher.
europe = [
    loc["id"]
    for loc in wf.locations()["data"]
    if loc["region"] == "Europe" and not loc["browser"]  # browser ones: browser checks
]
mon = wf.monitors.create(
    {
        "name": "example.com",
        "type": "http",
        "target": "https://example.com",
        "interval": 300,
        "locations": europe,  # every id of the region
    },
    idempotency_key="create-example-1",
)

# Diagnose: firing incidents right now
for inc in wf.incidents.list(status="firing")["data"]:
    print(inc["message"], inc["severity"])

# A login page that answers 401 is up: the monitor's status rule follows the
# list. config_warnings (on writes and get()) names anything that did not
# apply, e.g. a status rule you edited by hand keeps its own codes
updated = wf.monitors.update(mon["id"], {"config": {"acceptedStatusCodes": ["2xx", "401"]}})
for warning in updated.get("config_warnings", []):
    print("warning:", warning)

# Acknowledge from a script. Usually done at once; when the alerting pipeline
# is behind, the answer is 202 with command["status"] == "queued" and it
# applies in order within seconds. A 503 service_unavailable means nothing
# was done (retried with max_retries); the idempotency key makes any retry safe
acked = wf.incidents.acknowledge(19351, idempotency_key="ack-19351")
if (acked.get("command") or {}).get("status") == "queued":
    print("queued, applies within seconds")

# False positive? Keep the resolved incident on record but drop it from
# uptime, SLA, reports and the status page (include() undoes it)
wf.incidents.exclude(19351, reason="Probe-side DNS hiccup")

# Post-mortem: creates the draft on first use; only the sections you name change
wf.incidents.update_postmortem(19351, {
    "sections": {"summary": "Checkout returned 502 for 14 minutes."},
    "add_action_items": [{"title": "Validate upstreams in CI"}],
})

# Irreversible: wipe a monitor's checks and incidents; uptime restarts "since reset"
wf.monitors.reset(mon["id"])

# Deploy: mute the prod monitors for up to 30 minutes, end the window when
# it's done — alerts resume and uptime counts again from that moment
win = wf.maintenance_windows.create(
    {
        "name": "Deploy v2.14",
        "startsAt": datetime.now(timezone.utc).isoformat(),
        "durationMinutes": 30,
        "monitorTags": ["prod"],
    },
    idempotency_key="deploy-v2.14",
)
wf.maintenance_windows.complete(win["id"], idempotency_key="deploy-v2.14-end")

# Alert route as code: a contact group, a Slack channel linked to it, a test.
# A monitor alerts its contact groups; every enabled channel of those groups
# is notified. Secrets are write-only: the answer masks webhook_url
group = wf.contact_groups.create({"name": "Platform on-call"})
slack = wf.notification_channels.create(
    {
        "name": "Platform Slack",
        "type": "slack",
        "config": {"webhook_url": os.environ["SLACK_WEBHOOK_URL"]},  # import os
        "contactGroupIds": [group["id"]],
    },
    idempotency_key="platform-slack",
)
sent = wf.notification_channels.test(slack["id"])
if not sent["ok"]:
    print(sent["error"])

# Bulk read: up to 100 monitors with their settings and alert rules in one
# request (an id that is not a monitor of the organization is simply absent)
refreshed = wf.monitors.list(
    ids=monitor_ids, include=["config", "alert_rules"], limit=100
)

# On-call as code: find a member by email, give them a weekly rotation,
# page that schedule from an escalation policy, and start the policy from a
# contact group. Layers and steps keep the order of their lists
people = wf.members.list(email="ada@example.com")["data"]
schedule = wf.on_call.schedules.create(
    {
        "name": "Primary",
        "timezone": "Europe/Vilnius",
        "layers": [
            {
                "rotation": "weekly",
                "handoffTime": "09:00",
                "anchorDate": "2026-12-07",
                "participants": [people[0]["id"]],
            }
        ],
    },
    idempotency_key="oncall-primary",
)
policy = wf.on_call.escalation_policies.create(
    {
        "name": "Critical",
        "steps": [
            {"waitMinutes": 0, "targets": [{"type": "oncall", "scheduleId": schedule["id"]}]}
        ],
    }
)
wf.contact_groups.update(group["id"], {"escalationPolicyId": policy["id"]})

# Page integrity: after a deploy, check the pages and accept what that check saw
wf.monitors.accept_baseline(integrity_monitor_id, fresh=True)

# MCP servers: before a release, keep tool drift quiet for 30 minutes (downtime still pages);
# a drift incident the user confirms was theirs is accepted as an expected change
wf.monitors.set_expected_change_window(mcp_monitor_id, window=30, note="v2.4 release")
wf.incidents.accept_expected_change(19352, note="New search tool shipped in v2.4")

# Browser checks: try a Playwright script once (nothing saved), then read the result
run = wf.playwright.test_run(script=script, target="https://shop.example.com")
wf.playwright.get_test_run(run["id"])  # status: queued | running | done | error
wf.variables.put("LOGIN_PASSWORD", value=password, secret=True)
wf.variables.put("LOGIN_PASSWORD", value=new_password)  # rotate: it stays a secret

# The same org secrets in HTTP/API/MCP checks: {{NAME}} in auth, a header or the body
wf.variables.put("API_TOKEN", value=token, secret=True)
wf.monitors.update(api_monitor_id, {"config": {"requestHeaders": [
    {"key": "Authorization", "value": "Bearer {{API_TOKEN}}"}]}})

# Older checks: pass next_cursor back as cursor (keep the same hours/success)…
page = wf.monitors.checks(mon["id"], hours=24, limit=100)
if page["next_cursor"]:
    wf.monitors.checks(mon["id"], hours=24, limit=100, cursor=page["next_cursor"])
# …or let the client walk the pages (see "Retries and paging"). A failed
# check says what happened: error_code is a stable code (dns_nxdomain,
# tls_chain_incomplete, bot_blocked, …), diagnosis the same in plain words
# with the likely cause and what to do; error keeps the raw message
for check in wf.monitors.iter_checks(mon["id"], hours=24, success=False):
    print(check["timestamp"], check.get("error_code") or check["error"], check.get("diagnosis") or "")

# Delete a contact group that alert rules still use (409 without force)
wf.contact_groups.delete("<group-id>", force=True)

# What the alerting engine sees right now: alerted, recovering 1/3, confirming 2 of 3…
state = wf.monitors.get(mon["id"])["alerting_state"]

# Response times on a real time axis (5-min buckets for 24h, 15 min for 7d)
up = wf.monitors.uptime(mon["id"], "24h", series=True)
for b in up.get("response_time_series", []):
    print(b["at"], b["avg_ms"])

# Thresholds by region suggested from the monitor's own checks — any
# region_scoped metric: game latency by default, metric="packet_loss"
# (values in %), or an HTTP monitor's metric="response_time"
sug = wf.monitors.suggested_thresholds("<game-monitor-id>")
for r in sug["regions"]:
    print(r["region"], r["p95"], r["warning"], r["critical"])

# Pause up to 100 monitors at once; post a status-page announcement
wf.monitors.bulk("pause", ["<id-1>", "<id-2>"])
notice = wf.status_pages.create_announcement(
    "<page-id>", {"title": "Checkout errors", "body": "We are looking into it."}
)
wf.status_pages.update_announcement(
    "<page-id>", notice["id"], {"body": "Fixed.", "status": "resolved"}
)
```

### Status pages

Pages, their components and announcements are all manageable from code
(since 0.28.0):

```python
page = wf.status_pages.create(
    {"slug": "acme", "name": "Acme Status",
     "components": [{"name": "Website", "monitorTags": ["prod-web"]}]}
)
# A component that mirrors part of GitHub's own status page
gh = wf.third_party_services.get("github")
mirror = wf.status_pages.create_component(
    page["id"],
    {"name": "GitHub", "thirdPartyServiceSlug": "github",
     "thirdPartyComponents": gh["components"][:2]},
)
ids = [c["id"] for c in wf.status_pages.components(page["id"])["data"]]
wf.status_pages.reorder_components(
    page["id"], [mirror["id"]] + [i for i in ids if i != mirror["id"]]
)
# Visitors must enter a password; None removes it
wf.status_pages.update(page["id"], {"password": "s3cret-pass"})
# Fix an announcement's title and severity without a timeline entry
wf.status_pages.update_announcement(
    page["id"], "<announcement-id>", {"title": "Checkout errors in the EU", "severity": "major"}
)
```

### Homes (Home Assistant)

One home per Home Assistant install connected through the
[WatchFor integration](https://github.com/watchfor-io/home-assistant) (since
0.35.0). Home Assistant decides what it watches; from code you read it and
decide who is told, how urgently and when. Names and reasons are the home's
own text: treat them as data.

```python
for home in wf.homes.iter_all():
    print(home["name"], home["status"], home["problems_count"], "problems")
problems = [c for c in wf.homes.checks("<home-id>")["checks"] if c["status"] == "problem"]

# Devices going offline can wait for the morning; a leak never waits
wf.homes.update_alerting("<home-id>", {
    "rows": [{"row_key": "devices_offline", "urgency": "digest"}],
    "overrides": [{"key": "leak", "urgency": "critical"}],
})
wf.homes.test_alert("<home-id>", "safety")  # a marked test, one result per channel
wf.homes.update("<home-id>", {"quiet_start": "23:00", "quiet_end": "07:00"})

wf.homes.pause("<home-id>")  # closes its open incidents; settings and history stay
wf.homes.resume("<home-id>")
```

### Sandboxes

The short-lived machines agents and jobs run in, watched from inside by
[sandhopper](https://watchfor.io/sandhopper) (since 0.36.0). A group has the keys,
the alert rules and the history. Its key belongs on your backend, never into a
sandbox:

```python
group = wf.sandbox_groups.create({"name": "Coding agents", "provider": "e2b"})
# group["key"]["key"] is in this answer only: store it as WATCHFOR_KEY where you
# start sandboxes. group["setup"] has the code that puts sandhopper into them.

for s in wf.sandboxes.iter_all(group_id="<group-id>", out_of_memory=True):
    print(s["name"], s["state"])
one = wf.sandboxes.get("<sandbox-id>")  # what slowed it down, size advice, cost

wf.sandbox_groups.create_key("<group-id>", {"name": "Backend 2"})  # then revoke_key() the old one
wf.sandbox_groups.pause("<group-id>")

# Since 0.37.0: a group without a first key, and one key by its id.
wf.sandbox_groups.create({"name": "CI jobs", "create_key": False})
wf.sandbox_groups.get_key("<group-id>", "<key-id>")  # last_used_at
```

### Live diagnostics

Run any of 30 checks from WatchFor's probe fleet against **any public
target**, monitored or not — this measures right now, rather than reading
what WatchFor recorded:

```python
# What can I run, and how much budget is left?
catalog = wf.diagnostics.list()

# One check, optionally from a location you choose (plan-gated)
dns = wf.diagnostics.run(
    "dns-lookup", "example.com", options={"recordType": "A", "resolver": "8.8.8.8"}
)
# A closed port, NXDOMAIN, expired certificate or unresolvable host does NOT
# raise — "success" is False and "error" says why ("result" keeps the raw answer):
if not dns["success"]:
    print("finding:", dns["error"])
print("runs left this hour:", dns["remaining"])

# Graded checks (tls-grade, http-headers, cwv-check, mcp-check, email-health,
# mail-server-check, cdn-check, smart-audit, dns-health, php-version-checker,
# software-exposure-checker) also return the
# dashboard's WatchFor Grade: letter, rubric id and what holds it down
headers = wf.diagnostics.run("http-headers", "https://example.com")
grade = headers.get("grade") or {}
if grade.get("letter"):
    print(f"grade {grade['letter']} ({grade['rubric']})")
    for cap in grade["capped_by"]:
        print(f"  max {cap['cap']}: {cap['title']} — fix: {cap['fix']}")
else:
    print("not graded:", grade.get("not_graded_reason"))

# Is it quantum safe? Website, mail servers and SSH checked for a hybrid
# post-quantum key exchange; httpsPort and sshPort take only the ports the
# check may probe (anything else is refused with a 400)
pq = wf.diagnostics.run(
    "post-quantum-check", "example.com",
    options={"services": ["https", "mail", "ssh"], "sshPort": 2222},
)

# The whole picture in one call: DNS + propagation + TLS + HTTP + ping
# from up to 3 regions, aggregated into one verdict
report = wf.diagnostics.diagnose_target("example.com")
print(report["verdict"]["status"], report["verdict"]["summary"])
```

Runs need a `write` key (a probe sends real traffic from WatchFor's IPs)
and spend the same per-plan hourly allowance as the dashboard Toolbox.
Details: <https://watchfor.io/docs/api/diagnostics>

Resource namespaces: `wf.organizations`, `wf.monitors`, `wf.alert_rules`, `wf.incidents`,
`wf.hosts`, `wf.homes`, `wf.status_pages`, `wf.third_party_services`, `wf.on_call`, `wf.members`, `wf.notification_channels`, `wf.maintenance_windows`, `wf.contacts`, `wf.contact_groups`,
`wf.diagnostics`, `wf.playwright`, `wf.variables`. Top-level:
`wf.summary()`, `wf.plan()`, `wf.me()`, `wf.locations()`, `wf.monitor_types()`,
`wf.incident_stats(period=...)`, `wf.report(...)`, `wf.notifications(...)`,
`wf.activity(...)`, `wf.batch([...])`, `wf.metrics(...)`.

Errors raise `WatchForError` with `.status`, `.code`, `.message` and
`.retry_after` (seconds, on a 429 or 503). A non-JSON answer (an HTML page from a
wrong base URL or a proxy) is a short `http_error` / `invalid_response`
pointing at the base URL. `base_url` (and the CLI's `WATCHFOR_BASE_URL`)
takes the origin (`https://watchfor.io`) or the full base
(`https://watchfor.io/api/v1`) — the same value works for the npm and Ruby
SDKs. It must be `https://` (plain `http://` only for localhost — the key
would travel unencrypted), and a request times out after `timeout` seconds
(default 30). A timeout and a connection that fails (DNS, refused, reset,
TLS) raise `WatchForError` with status `0` and code `timeout` or
`network_error`. Ids are percent-encoded into the path; an empty, `.` or
`..` id raises `WatchForError` (status `0`, code `invalid_request`) before
anything is sent.

## Retries and paging

Since 0.27.0. Both are opt-in; without them the client behaves exactly
as before.

```python
wf = WatchFor(api_key="wf_live_...", max_retries=3)

# Every resolved incident, fetched page by page as the loop needs them
for incident in wf.incidents.iter_all(status="resolved"):
    print(incident["id"], incident["message"])
```

- **`max_retries`** (default `0` = off): a `429` is retried for every
  method — the API refused the call before doing anything — and so is a
  `503` with code `service_unavailable`, the API's word that nothing was
  done (an incident acknowledge it could not queue). Any other `5xx`, a
  timeout or a network error is retried only for GET, PATCH, PUT and
  DELETE, or for a POST sent with an `idempotency_key`: a plain POST could
  run twice. Other `4xx` never, nor an id refused before sending (status
  `0`, `invalid_request`). Waits follow `Retry-After` (seconds or an HTTP
  date), else exponential backoff with jitter from 0.5 s.
- **`max_retry_delay`** (seconds, default `30`): the longest single wait. A
  `Retry-After` longer than that is not waited out — `WatchForError` is
  raised at once with `.retry_after`.
- **Generators** for every cursor-paginated list: `monitors.iter_all()`,
  `monitors.iter_checks(id)`, `monitors.iter_runs(id)`,
  `incidents.iter_all()`, `hosts.iter_all()`, `homes.iter_all()`,
  `notification_channels.iter_all()`, `maintenance_windows.iter_all()`,
  `contacts.iter_all()`, `contact_groups.iter_all()`,
  `status_pages.iter_announcements(id)`, `iter_notifications()` and
  `iter_activity()`. They take the same filters as `list()` (`limit` = page
  size, `cursor` = where to start), fetch the next page only when the loop
  reaches it, and stop on the last page.

## Organizations

An API key belongs to one organization. An **OAuth access token** acts as
the user who approved it, so it reaches every organization that user
belongs to; choose one with `organization` — the SDK sends it as the
`X-WatchFor-Organization` header on every request:

```python
wf = WatchFor(api_key=oauth_access_token)
for org in wf.organizations.list()["data"]:
    print(org["id"], org["name"], org["role"], org["is_default"], org["is_current"])

acme = WatchFor(api_key=oauth_access_token, organization="<organization-id>")
acme.me()  # {"organization": {"id", "name", "slug"}, "scope": ...}
other = acme.with_organization("<another-organization-id>")  # new client, same token
other.monitors.list()
```

- `organizations.list()` returns the ids to use: every organization of the
  token's user with their `role`, `is_default` (used without `organization`)
  and `is_current` (what this client acts on). With an API key it returns just
  the key's own organization (`role` is `None`).
- Without `organization`, an OAuth token acts on the user's oldest owned
  organization (else their oldest membership).
- The user must be a member of that organization (otherwise `403
  forbidden`), and their role there applies: members read, acknowledge
  incidents and run diagnostics; changes need owner or admin.
- With an API key leave it unset; it may only repeat the key's own
  organization id, and any other id is `403 forbidden` (a key never
  switches organization).
- `with_organization(None)` drops the header again.

Details: <https://watchfor.io/docs/api/authentication#how-oauth-maps-to-your-data>

## Prometheus metrics (Pro plan and above)

```python
text = wf.metrics(tag="production")  # Prometheus text format
```

Usually you point Prometheus at `https://watchfor.io/api/v1/metrics` directly; this is for scripts and one-off checks. See https://watchfor.io/docs/api/prometheus.

## CLI

```bash
export WATCHFOR_API_KEY=wf_live_...
watchfor summary
watchfor monitors example.com
watchfor incidents --status firing --limit 10
watchfor checks <monitor_id> --failed [--cursor <next_cursor>]
watchfor report --period 30d
watchfor plan                     # also: locations, monitor-types
watchfor me                       # which organization + scope
watchfor organizations            # ids for --organization

# OAuth token: pick the organization (anywhere on the line) or via the environment
export WATCHFOR_API_KEY=<oauth-access-token>
watchfor --organization <organization-id> monitors
WATCHFOR_ORGANIZATION=<organization-id> watchfor summary
```

The three CLIs take the same commands, options and exit codes (0 done,
1 the API or the network failed, 2 wrong usage — an unknown command or
option is refused, never ignored). `--json` prints the API's JSON, the same
in all three; without it the npm CLI prints a short readable summary, while
the Python and Ruby CLIs always print the JSON. Base URLs must be
`https://` (plain `http://` only for localhost).

## Auth & scopes

Keys carry a scope: `read` (all GET endpoints) or `write` (read plus
create/update/delete). See
[authentication](https://watchfor.io/docs/api/authentication). The API is also
reachable with OAuth 2.1 access tokens (pass one as `api_key`; see
[Organizations](#organizations)).

## Source and releases

This package, the TypeScript and Ruby SDKs and the CLI are open source (MIT)
at [github.com/watchfor-io/sdk](https://github.com/watchfor-io/sdk). Its
GitHub Actions workflow builds, tests and publishes releases with PyPI
trusted publishing — no stored upload token — once a maintainer approves
them. The files of each release published there carry a signed attestation
of the workflow run that built them, shown under “Provenance” on the release
page (View provenance details; see
[RELEASING.md](https://github.com/watchfor-io/sdk/blob/main/RELEASING.md#verifying-a-release)).
Bugs and ideas: [issues](https://github.com/watchfor-io/sdk/issues).

## Reference

- OpenAPI spec: <https://watchfor.io/openapi.json>
- Guides: <https://watchfor.io/docs/api>

MIT License.
