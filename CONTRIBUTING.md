# Contributing

Thank you for looking. Bug reports and ideas are very welcome as
[issues](https://github.com/watchfor-io/sdk/issues/new/choose).

## Where the code comes from

`typescript/`, `python/`, `ruby/` and `tests/` are exported from WatchFor's main
repository, where the SDKs live next to the API they describe; the TypeScript
types in `typescript/src/schema.d.ts` are generated from the
[OpenAPI description](https://watchfor.io/openapi.json). Each release replaces
those four directories with a fresh export, so a change made only here would be
lost at the next release.

So for anything in those directories, **please open an issue** (a pull request
that shows the fix is a fine way to explain it). We make the change at the
source, it comes back here with the next export, and the issue is closed with a
link to the release. The rest of this repository — `README.md`,
`CHANGELOG.md`, `SECURITY.md`, `RELEASING.md` and `.github/` — belongs here, and
pull requests to it are merged directly.

## Running the tests

You need Node 20 or newer, Python 3.9+ and Ruby 3.0+ on `PATH`.

```bash
npm ci
npm test
```

The tests in `tests/` run all three SDKs and CLIs against local mock servers and
check that they send the same requests, refuse the same mistakes and print the
same output. A case for Python or Ruby is skipped when `python3` or `ruby` is
missing; CI runs everything on current runtimes, and — on a best-effort basis —
on the oldest ones the packages declare (Node 18, Python 3.9, Ruby 3.0).

Building each package:

```bash
(cd typescript && npm ci && npm run build)                          # dist/
(cd python && python3 -m pip install build && python3 -m build)     # dist/*.whl, *.tar.gz (CI: hashed tools, see .github/requirements)
(cd ruby && gem build watchfor.gemspec)                             # watchfor-<version>.gem
```

No test talks to the real API, and none needs an account or an API key.
