# WatchFor SDKs

Official TypeScript, Python and Ruby SDKs and CLI for [WatchFor](https://watchfor.io) —
uptime & infrastructure monitoring. Each SDK covers the
[REST API](https://watchfor.io/docs/api): monitors and alert rules, incidents and
post-mortems, maintenance windows, status pages, on-call schedules and escalation
policies, notification channels, reports and live diagnostics. Each ships the same
`watchfor` command-line tool.

[![npm](https://img.shields.io/npm/v/watchfor?label=npm)](https://www.npmjs.com/package/watchfor)
[![PyPI](https://img.shields.io/pypi/v/watchfor?label=PyPI)](https://pypi.org/project/watchfor/)
[![RubyGems](https://img.shields.io/gem/v/watchfor?label=RubyGems)](https://rubygems.org/gems/watchfor)
[![CI](https://github.com/watchfor-io/sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/watchfor-io/sdk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

| Language | Install | Runtime | Guide |
| --- | --- | --- | --- |
| TypeScript / JavaScript | `npm install watchfor` | Node 18+ | [typescript/README.md](typescript/README.md) |
| Python | `pip install watchfor` | Python 3.9+ | [python/README.md](python/README.md) |
| Ruby | `gem install watchfor` | Ruby 3.0+ | [ruby/README.md](ruby/README.md) |

None of them has a runtime dependency: the TypeScript SDK uses the platform's
`fetch`, the Python and Ruby SDKs their standard libraries. The oldest
versions listed are tested in CI on a best-effort basis; all three are past
their end of life upstream.

## Quick start

Create an API key in the dashboard under **Settings → API keys** (`read`, or
`read+write` to change things) and put it in `WATCHFOR_API_KEY`.

```ts
import { WatchFor } from "watchfor";

const wf = new WatchFor({ apiKey: process.env.WATCHFOR_API_KEY! });
console.log(await wf.summary());
const firing = await wf.incidents.list({ status: "firing" });
```

```python
import os
from watchfor import WatchFor

wf = WatchFor(api_key=os.environ["WATCHFOR_API_KEY"])
print(wf.summary())
firing = wf.incidents.list(status="firing")
```

```ruby
require "watchfor"

wf = Watchfor::Client.new(api_key: ENV.fetch("WATCHFOR_API_KEY"))
pp wf.summary
firing = wf.incidents.list(status: "firing")
```

## CLI

The three CLIs take the same commands, options and exit codes (0 done, 1 the API
or the network failed, 2 wrong usage):

```bash
export WATCHFOR_API_KEY=wf_live_...
npx watchfor summary                       # or: watchfor summary (pip / gem)
watchfor incidents --status firing
watchfor checks <monitor-id> --failed
watchfor --json monitors                   # the API's JSON
```

## Behaviour you can rely on

- **https only.** A base URL must be `https://` (plain `http://` only for
  localhost), so an API key is never sent unencrypted.
- **Retries only where a repeat is safe** (opt in with `maxRetries` /
  `max_retries`). A `429` or a `503 service_unavailable` is retried for every
  call; other 5xx, timeouts and network errors only for GET, PATCH, PUT, DELETE
  and POSTs sent with an idempotency key. Waits honour `Retry-After`.
- **One error type** per language with the API's `code`, `message` and status.
- **Paging iterators** that follow `next_cursor` for you.
- **Types from the API.** `typescript/src/schema.d.ts` is generated from the
  live [OpenAPI description](https://watchfor.io/openapi.json).

The guides for each language show every resource with examples.

## Links

- API guides: https://watchfor.io/docs/api
- OpenAPI description: https://watchfor.io/openapi.json
- MCP server for AI agents: https://watchfor.io/docs/api/mcp
- Changes: [CHANGELOG.md](CHANGELOG.md) · https://watchfor.io/changelog

## About this repository

The SDK sources are maintained in WatchFor's main repository, next to the API
they describe, and exported here for every release; this repository is where
they are tested in the open and published from. Issues are welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

Releases are built and published by [GitHub Actions](.github/workflows/release.yml)
from a version tag, with trusted publishing on npm, PyPI and RubyGems — no stored
registry tokens — and with signed provenance for each package
([RELEASING.md](RELEASING.md) shows how to verify it).

MIT License.
