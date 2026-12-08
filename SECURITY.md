# Security

## Reporting a vulnerability

Please report a suspected vulnerability privately, not in a public issue:

- **Report a vulnerability** on the Security tab of this repository (GitHub
  private vulnerability reporting), or
- write to hello@watchfor.io with "SDK security" in the subject.

Include the SDK and version, the runtime, and what is needed to reproduce it.
Leave real API keys out of the report; if a key was exposed while you
investigated, revoke it in the dashboard (**Settings → API keys**). You will get
an answer within three working days.

How WatchFor handles security in general, including the API these SDKs talk to:
[watchfor.io/docs/security](https://watchfor.io/docs/security).

## Supported versions

Security fixes are released for the latest version, as a new version of all
three packages. A published version is never replaced.

## How the SDKs handle credentials

- The API key (or OAuth access token) is sent only in the `Authorization`
  header, to the base URL you configure — `https://watchfor.io` by default.
- A base URL must be `https://`; plain `http://` is refused for every host
  except `localhost`, `127.0.0.1` and `::1`, so a key is never sent unencrypted.
  Certificates are verified by the platform (Node's `fetch`, Python's `ssl`,
  Ruby's `openssl`); the SDKs have no option to turn that off.
- Every request has a timeout (30 seconds by default).
- No runtime dependencies: nothing but the platform and the standard library
  runs inside your process.
- The SDKs send no telemetry: the only requests they make are the API calls
  you make. The `User-Agent` names the SDK and its version (for example
  `watchfor-ruby/0.33.0`).
- The CLIs read the key from `WATCHFOR_API_KEY`; they never print it.

## Release integrity

Packages are built from a version tag on `main` by the
[release workflow](.github/workflows/release.yml) and published with trusted
publishing (OpenID Connect): no registry token is stored in this repository or
anywhere else. The publishing jobs run in the `release` environment, which needs
a maintainer's approval, and the tag must point at a commit on `main`. Every
workflow action is pinned by commit.

Each release carries signed provenance that ties the package to this
repository, the workflow and the commit — see
[RELEASING.md](RELEASING.md#verifying-a-release) for how to check it.
