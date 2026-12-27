# Changelog

The TypeScript (npm), Python (PyPI) and Ruby (RubyGems) packages share one
version number and are released together. Every release has a section here;
the release workflow refuses a tag without one. Releases before 0.33.0 are
described in the [WatchFor changelog](https://watchfor.io/changelog).

## 0.37.0 — 2026-12-27

- `sandboxGroups.getKey(groupId, keyId)` (`sandbox_groups.get_key` in Python
  and Ruby) reads one key: its name and when it was last used.
- `sandboxGroups.create` takes `create_key: false` for a group without a first
  key and `paused: true` for one that starts paused. `key` in the answer is
  null then.
- `plan` has the sandbox limits and what is used of them, and `ai_agent` with
  the credits left.

## 0.36.0 — 2026-12-27

WatchFor now watches sandboxes: the short-lived machines agents and jobs run
in (E2B, Vercel Sandbox, Modal, Daytona, Docker, Kubernetes, any Linux), from
inside, with [sandhopper](https://github.com/watchfor-io/sandhopper).

- `sandboxGroups` (`sandbox_groups` in Python and Ruby): list groups with the
  usual page iterators, create one and get its key and the code that connects
  it, read it with its day, change, pause, resume and delete it, and list,
  add and revoke its keys.
- `sandboxes`: list single sandboxes, for example those that ran out of memory,
  and read one: how it ended, what slowed it down, whether its size is right,
  about what it cost, and which addresses it can't reach.
- A new key is in the answer to its creation only. It belongs on your backend,
  never into a sandbox.
- TypeScript types follow the API as it is today. Nothing was removed.

## 0.35.0 — 2026-12-22

A home is one Home Assistant install connected to WatchFor. The API has had
homes since they launched, but the SDKs did not know them, so reading or
changing one from code meant calling the REST API by hand.

- `homes` in all three SDKs: list them (with the usual page iterators), read
  one with its host readings, read its checks and what is wrong, change its
  settings (name, quiet window, digest time, silence before "unreachable"),
  pause, resume and delete it.
- Alerting for a home: read and change who is told, how urgently and when, per
  row or per check (`updateAlerting` / `update_alerting`), send a marked test
  alert, and see who a safety problem reaches.
- Registering a home and its list of checks stay with the Home Assistant
  integration, so the SDKs have no method for them.
- TypeScript types follow the API as it is today: a monitor's
  `dependencies`, an incident's `reported_reason`, `report` and
  `related_vendor_incidents`, a third-party service's live `status` and
  `active_incidents`, a host series' `max_points`.
- TypeScript: `target` of a monitor or a check is now `string | null`. It is
  `null` for a heartbeat monitor read with a key without the write scope,
  because its ping URL is a credential (`ping_url_hidden: true`). Code that
  passes `target` on as a string needs a check.

## 0.34.0 — 2026-12-11

On Free a monitor checks from whole regions, but the examples created a
monitor with a single location id, so copying one on Free ended in a refusal.
The SDKs now read the rule from the API, and every example sends all the ids
of one region.

- `locations()` returns `whole_regions_only`: `true` when your plan checks
  from whole regions, so a monitor's `locations` must hold every id of each
  region it uses. One city alone is refused with a `403` that lists the
  region's ids.
- `plan()` returns `limits.allow_city_selection` (`false` on Free). Picking
  single cities is on Starter and higher.
- TypeScript: `locations()` returns `LocationList`, whose `data` items are
  `Location` with every field typed (`id`, `name`, `region`, `browser`,
  `capabilities`, …). Both types are exported, so filtering a region's ids
  needs no casts.
- The npm CLI's `watchfor locations` adds a line when your plan checks from
  whole regions; `--json` prints the API's JSON as before.
- READMEs: the create-monitor examples pick every location of one region and
  leave out the browser locations, which run browser checks only. The
  TypeScript example checks every 300 seconds, which every plan allows.

## 0.33.2 — 2026-12-08

First npm release published from GitHub Actions with provenance; same code as
0.33.1 (0.33.1 is on PyPI and RubyGems).

## 0.33.1 — 2026-12-08

The first release published from this repository: built and tested by GitHub
Actions and uploaded with trusted publishing, with attestations on PyPI and
RubyGems. It was published to PyPI and RubyGems only; its npm upload failed,
and 0.33.2 brings the same code to npm.

- Package metadata points at
  [github.com/watchfor-io/sdk](https://github.com/watchfor-io/sdk): source,
  issues and this changelog.
- The npm package includes the MIT license text, like the Python and Ruby
  packages (on npm from 0.33.2).

## 0.33.0 — 2026-12-07

Notification channels and on-call can now be set up from code, many monitors
can be read in one call, and a failed check explains itself.

### Notification channels

- TypeScript: `notificationChannels.create()`, `update()`, `delete()` and
  `test()`. Channels are typed, with secrets shown as `__redacted__`.
  `delete(id, { force: true })` deletes a channel that an escalation step still
  notifies; without `force` that is refused.
- Python and Ruby: `notification_channels.create()`, `update()`, `delete()` and
  `test()`.

### On-call

- **Members:** `members.list({ email })`.
- **Schedules:** `onCall.schedules.create()`, `get()`, `update()` and `delete()`
  in TypeScript; `on_call.schedules` with the same methods in Python and Ruby.
  Deleting or switching off a schedule that a policy still pages is refused
  unless you pass `force`.
- **Overrides:** `onCall.overrides.create(scheduleId, …)` and
  `delete(scheduleId, overrideId)`.
- **Escalation policies:** `onCall.escalationPolicies.list()`, `get()`,
  `create()`, `update()` and `delete()`.
- **Contact groups:** `escalationPolicyId` on create and update. In TypeScript,
  `onCall.get()` returns typed schedules.

### Bulk reads

- `monitors.list({ ids, include: ["config", "alert_rules"], limit: 100 })`
  returns up to 100 monitors with their settings and alert rules.
- `contactGroups.list({ include: "members" })` returns every group with its
  members.
- In Python and Ruby a list passed as a query option is sent comma-separated,
  as the API expects.

### Checks, incidents and diagnostics

- **Failed checks say what happened:** checks carry `error_code`
  (`dns_nxdomain`, `tls_chain_incomplete`, `bot_blocked`, …), `error_detail`,
  `blocked_by`, `diagnosis` and `diagnosis_url`; `error` keeps the raw message.
  The npm CLI's `watchfor checks` prints the code before the error.
- **Incidents:** `incidents.acknowledge(id, key)` and `resolve(id, key)` take an
  idempotency key, so a retry is always safe. A `503 service_unavailable` (the
  API's word that nothing was done) is retried like a `429` when retries are on.
- **Post-Quantum Readiness:** `diagnostics.run("post-quantum-check", …)` checks
  website, mail servers and SSH for a hybrid post-quantum key exchange.
- **Typed diagnostic options (TypeScript):** `diagnostics.run()` options follow
  each check's schema, so a misspelt option or a port the check may not probe
  is a compile error. `DiagnosticOptions<"tls-grade">` and so on are exported.
- **Monitors:** `config_warnings` is typed on `monitors.get()` too, and the
  READMEs show `acceptedStatusCodes`.

API guides: [REST API](https://watchfor.io/docs/api) ·
[On-call API](https://watchfor.io/docs/api/on-call).
