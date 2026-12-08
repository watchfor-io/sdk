# Changelog

The TypeScript (npm), Python (PyPI) and Ruby (RubyGems) packages share one
version number and are released together. Every release has a section here;
the release workflow refuses a tag without one. Releases before 0.33.0 are
described in the [WatchFor changelog](https://watchfor.io/changelog).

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
