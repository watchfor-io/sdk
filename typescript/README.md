# watchfor

Official TypeScript SDK + CLI for [WatchFor](https://watchfor.io) —
uptime & infrastructure monitoring (35 check types, confirmed alerting,
status pages, on-call).

```bash
npm install watchfor
```

## SDK

```ts
import { WatchFor } from "watchfor";

const wf = new WatchFor({ apiKey: process.env.WATCHFOR_API_KEY! });

const summary = await wf.summary();          // what's up/down right now
const firing = await wf.incidents.list({ status: "firing" });
// Free plans check from whole regions; single cities are on Starter and higher.
const { data: locations } = await wf.locations();
const europe = locations
  .filter((l) => l.region === "Europe" && !l.browser) // browser ones: browser checks
  .map((l) => l.id);
const monitor = await wf.monitors.create({
  name: "My site",
  type: "http",
  target: "https://example.com",
  interval: 300,
  locations: europe, // every id of the region
}, "create-example-1"); // optional idempotency key — safe retries
await wf.alertRules.create(monitor.id!, {
  name: "Slow response",
  metric: "response_time",
  operator: ">",
  value: "2000",
  severity: "warning",
});

// A login page that answers 401 is up: the monitor's status rule follows the
// list. config_warnings (on writes and get()) names anything that did not
// apply, e.g. a status rule you edited by hand keeps its own codes.
const updated = await wf.monitors.update(monitor.id!, {
  config: { acceptedStatusCodes: ["2xx", "401"] },
});
for (const warning of updated.config_warnings ?? []) console.warn(warning);

// Acknowledge from a script. Usually done at once; when the alerting pipeline
// is behind, the answer is 202 with command.status "queued" and it applies in
// order within seconds. A 503 service_unavailable means nothing was done
// (retried with maxRetries); the idempotency key makes any retry safe.
const acked = await wf.incidents.acknowledge(19351, "ack-19351");
if (acked.command?.status === "queued") console.log("queued, applies within seconds");

// False positive? Keep the resolved incident on record but drop it from
// uptime, SLA, reports and the status page (include() undoes it).
await wf.incidents.exclude(19351, { reason: "Probe-side DNS hiccup" });

// Post-mortem: creates the draft on first use; only the sections you name change.
await wf.incidents.updatePostmortem(19351, {
  sections: { summary: "Checkout returned 502 for 14 minutes." },
  add_action_items: [{ title: "Validate upstreams in CI" }],
});

// Irreversible: wipe a monitor's checks and incidents; uptime restarts "since reset".
await wf.monitors.reset(monitor.id!);

// Deploy: mute the prod monitors for up to 30 minutes, end the window when
// it's done — alerts resume and uptime counts again from that moment.
const win = await wf.maintenanceWindows.create(
  {
    name: "Deploy v2.14",
    startsAt: new Date().toISOString(),
    durationMinutes: 30,
    monitorTags: ["prod"],
  },
  "deploy-v2.14",
);
await wf.maintenanceWindows.complete(win.id!, "deploy-v2.14-end");

// Alert route as code: a contact group, a Slack channel linked to it, a test.
// A monitor alerts its contact groups; every enabled channel of those groups
// is notified. Secrets are write-only: the answer masks webhook_url.
const group = await wf.contactGroups.create({ name: "Platform on-call" });
const slack = await wf.notificationChannels.create(
  {
    name: "Platform Slack",
    type: "slack",
    config: { webhook_url: process.env.SLACK_WEBHOOK_URL! },
    contactGroupIds: [group.id!],
  },
  "platform-slack",
);
const sent = await wf.notificationChannels.test(slack.id!);
if (!sent.ok) console.error(sent.error);

// Bulk read: up to 100 monitors with their settings and alert rules in one
// request (an id that is not a monitor of the organization is simply absent).
const refreshed = await wf.monitors.list({
  ids: monitorIds,
  include: ["config", "alert_rules"],
  limit: 100,
});

// On-call as code: find a member by email, give them a weekly rotation,
// page that schedule from an escalation policy, and start the policy from a
// contact group. Layers and steps keep the order of their arrays.
const { data: people } = await wf.members.list({ email: "ada@example.com" });
const schedule = await wf.onCall.schedules.create(
  {
    name: "Primary",
    timezone: "Europe/Vilnius",
    layers: [
      {
        rotation: "weekly",
        handoffTime: "09:00",
        anchorDate: "2026-12-07",
        participants: [people[0].id],
      },
    ],
  },
  "oncall-primary",
);
const policy = await wf.onCall.escalationPolicies.create({
  name: "Critical",
  steps: [
    { waitMinutes: 0, targets: [{ type: "oncall", scheduleId: schedule.id! }] },
  ],
});
await wf.contactGroups.update(group.id!, { escalationPolicyId: policy.id });

// Page integrity: after a deploy, check the pages and accept what that check saw.
await wf.monitors.acceptBaseline(integrityMonitorId, { fresh: true });
// SEO: the same, taking only text changes — a new noindex or canonical is held.
await wf.monitors.acceptBaseline(seoMonitorId, {
  fresh: true,
  elements: ["title", "description", "h1"],
});

// MCP servers: before a release, keep tool drift quiet for 30 minutes (downtime still pages);
// a drift incident the user confirms was theirs is accepted as an expected change.
await wf.monitors.setExpectedChangeWindow(mcpMonitorId, { window: 30, note: "v2.4 release" });
await wf.incidents.acceptExpectedChange(19352, { note: "New search tool shipped in v2.4" });

// Browser checks: try a Playwright script once (nothing saved), then read the result.
const { id } = await wf.playwright.testRun({ script, target: "https://shop.example.com" });
const run = await wf.playwright.getTestRun(id); // status: queued | running | done | error
await wf.variables.put("LOGIN_PASSWORD", { value: process.env.PW!, secret: true });
await wf.variables.put("LOGIN_PASSWORD", { value: process.env.NEW_PW! }); // rotate: it stays a secret

// The same org secrets in HTTP/API/MCP checks: {{NAME}} in auth, a header or the body.
await wf.variables.put("API_TOKEN", { value: process.env.API_TOKEN!, secret: true });
await wf.monitors.update(apiMonitorId, {
  config: { requestHeaders: [{ key: "Authorization", value: "Bearer {{API_TOKEN}}" }] },
});

// Older checks: pass next_cursor back as cursor (keep the same hours/success)…
const page = await wf.monitors.checks(monitor.id!, { hours: 24, limit: 100 });
if (page.next_cursor) {
  await wf.monitors.checks(monitor.id!, { hours: 24, limit: 100, cursor: page.next_cursor });
}
// …or let the client walk the pages (see "Retries and paging"). A failed
// check says what happened: error_code is a stable code (dns_nxdomain,
// tls_chain_incomplete, bot_blocked, …), diagnosis the same in plain words
// with the likely cause and what to do; error keeps the raw message.
for await (const check of wf.monitors.iterateChecks(monitor.id!, { hours: 24, success: false })) {
  console.log(check.timestamp, check.error_code ?? check.error, check.diagnosis ?? "");
}

// Delete a contact group that alert rules still use (409 without force).
await wf.contactGroups.delete("<group-id>", { force: true });

// What the alerting engine sees right now: alerted, recovering 1/3, confirming 2 of 3…
const { alerting_state } = await wf.monitors.get(monitor.id!);

// Response times on a real time axis (5-min buckets for 24h, 15 min for 7d).
const uptime = await wf.monitors.uptime(monitor.id!, "24h", { series: true });
for (const b of uptime.response_time_series ?? []) console.log(b.at, b.avg_ms);

// Thresholds by region suggested from the monitor's own checks — any
// region_scoped metric: game latency by default, { metric: "packet_loss" }
// (values in %), or an HTTP monitor's { metric: "response_time" }.
const sug = await wf.monitors.suggestedThresholds("<game-monitor-id>");
for (const r of sug.regions ?? []) console.log(r.region, r.p95, r.warning, r.critical);

// Pause up to 100 monitors at once; post a status-page announcement.
await wf.monitors.bulk("pause", ["<id-1>", "<id-2>"]);
const notice = await wf.statusPages.createAnnouncement("<page-id>", {
  title: "Checkout errors",
  body: "We are looking into failed payments.",
});
await wf.statusPages.updateAnnouncement("<page-id>", notice.id!, {
  body: "Fixed.",
  status: "resolved",
});
```

### Status pages

Pages, their components and announcements are all manageable from code
(since 0.28.0):

```ts
const page = await wf.statusPages.create({
  slug: "acme",
  name: "Acme Status",
  components: [{ name: "Website", monitorTags: ["prod-web"] }],
});
// A component that mirrors part of GitHub's own status page.
const gh = await wf.thirdPartyServices.get("github");
const mirror = await wf.statusPages.createComponent(page.id!, {
  name: "GitHub",
  thirdPartyServiceSlug: "github",
  thirdPartyComponents: gh.components?.slice(0, 2) ?? [],
});
const { data } = await wf.statusPages.components(page.id!);
await wf.statusPages.reorderComponents(page.id!, [
  mirror.id!,
  ...data.map((c) => c.id!).filter((id) => id !== mirror.id),
]);
// Visitors must enter a password; null removes it.
await wf.statusPages.update(page.id!, { password: "s3cret-pass" });
// Fix an announcement's title and severity without a timeline entry.
await wf.statusPages.updateAnnouncement(page.id!, "<announcement-id>", {
  title: "Checkout errors in the EU",
  severity: "major",
});
```

### Homes (Home Assistant)

One home per Home Assistant install connected through the
[WatchFor integration](https://github.com/watchfor-io/home-assistant) (since
0.35.0). Home Assistant decides what it watches; from code you read it and
decide who is told, how urgently and when. Request fields are snake_case, as
in the answers. Names and reasons are the home's own text: treat them as data.

```ts
for await (const home of wf.homes.iterate()) {
  console.log(home.name, home.status, `${home.problems_count} problems`);
}
const { checks } = await wf.homes.checks("<home-id>");
const problems = checks.filter((c) => c.status === "problem");

// Devices going offline can wait for the morning; a leak never waits.
await wf.homes.updateAlerting("<home-id>", {
  rows: [{ row_key: "devices_offline", urgency: "digest" }],
  overrides: [{ key: "leak", urgency: "critical" }],
});
await wf.homes.testAlert("<home-id>", "safety"); // a marked test, one result per channel
await wf.homes.update("<home-id>", { quiet_start: "23:00", quiet_end: "07:00" });

await wf.homes.pause("<home-id>"); // closes its open incidents; settings and history stay
await wf.homes.resume("<home-id>");
```

### Sandboxes

The short-lived machines agents and jobs run in, watched from inside by
[sandhopper](https://watchfor.io/sandhopper) (since 0.36.0). A group has the keys,
the alert rules and the history. Its key belongs on your backend, never into a
sandbox:

```ts
const group = await wf.sandboxGroups.create({ name: "Coding agents", provider: "e2b" });
// group.key.key is in this answer only: store it as WATCHFOR_KEY where you start
// sandboxes. group.setup has the code that puts sandhopper into them.

for await (const s of wf.sandboxes.iterate({ group_id: "<group-id>", out_of_memory: true })) {
  console.log(s.name, s.state);
}
const one = await wf.sandboxes.get("<sandbox-id>"); // what slowed it down, size advice, cost

await wf.sandboxGroups.createKey("<group-id>", { name: "Backend 2" }); // then revokeKey() the old one
await wf.sandboxGroups.pause("<group-id>");

// Since 0.37.0: a group without a first key, and one key by its id.
await wf.sandboxGroups.create({ name: "CI jobs", create_key: false });
await wf.sandboxGroups.getKey("<group-id>", "<key-id>"); // last_used_at
```

### Live diagnostics

Run any of 30 checks from WatchFor's probe fleet against **any public
target**, monitored or not — this measures right now, rather than reading
what WatchFor recorded:

```ts
// What can I run, and how much budget is left?
const catalog = await wf.diagnostics.list();

// One check, from a location you choose (plan-gated).
const dns = await wf.diagnostics.run("dns-lookup", {
  target: "example.com",
  options: { recordType: "A", resolver: "8.8.8.8" },
});
// A closed port, NXDOMAIN, expired certificate or unresolvable host does NOT
// throw — `success` is false and `error` says why (`result` keeps the raw answer):
if (!dns.success) console.log("finding:", dns.error);
console.log("runs left this hour:", dns.remaining);

// Graded checks (tls-grade, http-headers, cwv-check, mcp-check, email-health,
// mail-server-check, cdn-check, smart-audit, dns-health, php-version-checker,
// software-exposure-checker) also return the
// dashboard's WatchFor Grade: letter, rubric id and what holds it down.
const headers = await wf.diagnostics.run("http-headers", {
  target: "https://example.com",
});
if (headers.grade?.letter) {
  console.log(`grade ${headers.grade.letter} (${headers.grade.rubric})`);
  for (const c of headers.grade.capped_by) {
    console.log(`  max ${c.cap}: ${c.title} — fix: ${c.fix}`);
  }
} else {
  console.log("not graded:", headers.grade?.not_graded_reason);
}

// Is it quantum safe? Website, mail servers and SSH checked for a hybrid
// post-quantum key exchange. Options are typed per check (DiagnosticOptions):
// httpsPort and sshPort take only the ports the check may probe.
const pq = await wf.diagnostics.run("post-quantum-check", {
  target: "example.com",
  options: { services: ["https", "mail", "ssh"], sshPort: 2222 },
});

// The whole picture in one call: DNS + propagation + TLS + HTTP + ping
// from up to 3 regions, aggregated into one verdict.
const report = await wf.diagnostics.diagnoseTarget({ target: "example.com" });
console.log(report.verdict.status, report.verdict.summary);
```

Runs need a **read+write** key (a probe sends real traffic from WatchFor's
IPs) and spend the same per-plan hourly allowance as the dashboard
Toolbox. Details: https://watchfor.io/docs/api/diagnostics

- Fully typed from the [OpenAPI spec](https://watchfor.io/openapi.json)
- Zero runtime dependencies (uses global `fetch`, Node ≥ 18)
- `WatchForError` carries `status`, `code` and `retryAfterSeconds`; a
  non-JSON answer (an HTML page from a wrong base URL or a proxy) is a
  short `http_error` / `invalid_response` pointing at the base URL
- `baseUrl` (and the CLI's `WATCHFOR_BASE_URL`) takes the origin
  (`https://watchfor.io`) or the full base (`https://watchfor.io/api/v1`) —
  the same value works for the Python and Ruby SDKs
- Requests time out after 30 s (`timeoutMs`, `0` = none) with a
  `WatchForError` of code `timeout`; a connection that fails (DNS, refused,
  reset, TLS) is a `WatchForError` with status `0` and code
  `network_error`; requests carry `User-Agent: watchfor-js/<version>`
- Ids are percent-encoded into the path; an empty, `.` or `..` id is
  refused before sending (status `0`, code `invalid_request`), and so is a
  body that can't be sent as JSON (a `BigInt`, a circular object)
- Request bodies are typed from the OpenAPI spec (`MonitorCreate`,
  `AlertRuleCreate`, `MaintenanceWindowCreate`, … are exported); fields
  the server defaults may be left out
- `diagnostics.run()` options are typed per check (`DiagnosticOptions<"tls-grade">`
  and so on): option names, enums and allowed ports are checked at compile
  time; a slug held in a plain `string` takes any options
- An `http://` `baseUrl` is refused before the key is sent (it would travel
  unencrypted); plain http is allowed only for localhost
- CLI: `watchfor --version`; `report --period` accepts only `7d` or `30d`
- Pass an idempotency key as the second argument of any `create` call (and of
  `incidents.acknowledge()` / `resolve()`) for safe retries

## Retries and paging

Since 0.27.0. Both are opt-in; without them the client behaves exactly
as before.

```ts
const wf = new WatchFor({ apiKey: process.env.WATCHFOR_API_KEY!, maxRetries: 3 });

// Every resolved incident, fetched page by page as the loop needs them.
for await (const incident of wf.incidents.iterate({ status: "resolved" })) {
  console.log(incident.id, incident.message);
}
```

- **`maxRetries`** (default `0` = off): a `429` is retried for every method
  — the API refused the call before doing anything — and so is a `503`
  with code `service_unavailable`, the API's word that nothing was done
  (an incident acknowledge it could not queue). Any other `5xx`, a timeout or a
  network error is retried only for GET, PATCH, PUT and DELETE, or for a
  POST sent with an idempotency key: a plain POST could run twice. Other
  `4xx` never, nor an id or a body refused before sending (status `0`,
  `invalid_request`). Waits follow `Retry-After` (seconds or an HTTP date), else
  exponential backoff with jitter from 0.5 s.
- **`maxRetryDelayMs`** (default `30000`): the longest single wait. A
  `Retry-After` longer than that is not waited out — the `WatchForError`
  is thrown at once with `retryAfterSeconds`.
- **Iterators** for every cursor-paginated list: `monitors.iterate()`,
  `monitors.iterateChecks(id)`, `monitors.iterateRuns(id)`,
  `incidents.iterate()`, `hosts.iterate()`, `homes.iterate()`,
  `notificationChannels.iterate()`,
  `maintenanceWindows.iterate()`, `contacts.iterate()`,
  `contactGroups.iterate()`, `statusPages.iterateAnnouncements(id)`,
  `iterateNotifications()` and `iterateActivity()`. They take the same
  filters as `list()` (`limit` = page size, `cursor` = where to start),
  fetch the next page only when the loop reaches it, and stop on the last
  page; `break` stops fetching.

## Organizations

An API key belongs to one organization. An **OAuth access token** acts as
the user who approved it, so it reaches every organization that user
belongs to; choose one with `organization` — the SDK sends it as the
`X-WatchFor-Organization` header on every request:

```ts
const wf = new WatchFor({ apiKey: oauthAccessToken });
const { data } = await wf.organizations.list();
// [{ id, name, slug, role: "owner", plan: "Pro", is_default: true, is_current: true }, …]

const acme = new WatchFor({ apiKey: oauthAccessToken, organization: "<organization-id>" });
await acme.me();                                  // { organization: { id, name, slug }, scope }
const other = acme.withOrganization("<another-organization-id>"); // new client, same token
await other.monitors.list();
```

- `organizations.list()` returns the ids to use: every organization of the
  token's user with their `role`, `is_default` (used without `organization`)
  and `is_current` (what this client acts on). With an API key it returns just
  the key's own organization (`role: null`).
- Without `organization`, an OAuth token acts on the user's oldest owned
  organization (else their oldest membership).
- The user must be a member of that organization (otherwise `403
  forbidden`), and their role there applies: members read, acknowledge
  incidents and run diagnostics; changes need owner or admin.
- With an API key leave it unset; it may only repeat the key's own
  organization id, and any other id is `403 forbidden` (a key never
  switches organization).
- `withOrganization(null)` drops the header again.

Details: https://watchfor.io/docs/api/authentication#how-oauth-maps-to-your-data

## Prometheus metrics (Pro plan and above)

```ts
const text = await wf.metrics({ tag: "production" }); // Prometheus text format
```

Usually you point Prometheus at `https://watchfor.io/api/v1/metrics` directly; this is for scripts and one-off checks. See https://watchfor.io/docs/api/prometheus.

## CLI

```bash
export WATCHFOR_API_KEY=wf_live_...
npx watchfor summary
npx watchfor incidents --status firing
npx watchfor monitors example.com
npx watchfor checks <monitor-id> --failed            # add --cursor <next_cursor> for older pages
npx watchfor report --period 30d
npx watchfor plan                                    # also: locations, monitor-types
npx watchfor --json incidents --status firing        # the API's JSON
npx watchfor me                                      # which organization + scope
npx watchfor organizations                           # ids for --organization

# OAuth token: pick the organization per call or via the environment
export WATCHFOR_API_KEY=<oauth-access-token>
npx watchfor --organization <organization-id> monitors
WATCHFOR_ORGANIZATION=<organization-id> npx watchfor summary
```

The three CLIs take the same commands, options and exit codes (0 done,
1 the API or the network failed, 2 wrong usage — an unknown command or
option is refused, never ignored). `--json` prints the API's JSON, the same
in all three; without it the npm CLI prints a short readable summary, while
the Python and Ruby CLIs always print the JSON. Base URLs must be
`https://` (plain `http://` only for localhost).

## Source and releases

This package, the Python and Ruby SDKs and the CLI are open source (MIT) at
[github.com/watchfor-io/sdk](https://github.com/watchfor-io/sdk). Its
GitHub Actions workflow builds, tests and publishes releases with npm trusted
publishing — no stored registry token — once a maintainer approves them.
Each release published there carries a provenance statement naming that
repository, the workflow and the commit (`npm audit signatures` checks it; see
[RELEASING.md](https://github.com/watchfor-io/sdk/blob/main/RELEASING.md#verifying-a-release)).
Bugs and ideas: [issues](https://github.com/watchfor-io/sdk/issues).

## Links

- API docs: https://watchfor.io/docs/api
- MCP server for AI agents (88 tools): https://watchfor.io/docs/api/mcp
- Create an API key: dashboard → Settings → API keys (`read` or `read+write` scope)
