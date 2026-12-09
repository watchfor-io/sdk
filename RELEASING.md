# Releasing

One version number, three packages, one tag. A tag `vX.Y.Z` on `main` starts the
[release workflow](.github/workflows/release.yml), which checks, builds and
tests everything and then — after a maintainer approves the `release`
environment — publishes:

| Registry | Package | Trusted publisher | Signed provenance |
| --- | --- | --- | --- |
| npm | [`watchfor`](https://www.npmjs.com/package/watchfor) | `watchfor-io/sdk`, `release.yml`, environment `release` | npm provenance statement |
| PyPI | [`watchfor`](https://pypi.org/project/watchfor/) | `watchfor-io/sdk`, `release.yml`, environment `release` | PEP 740 attestations |
| RubyGems | [`watchfor`](https://rubygems.org/gems/watchfor) | `watchfor-io/sdk`, `release.yml`, environment `release` | Sigstore attestation |

No registry token exists for any of them: each publish job exchanges the run's
GitHub OIDC token for a short-lived upload credential, and only jobs in the
`release` environment of this workflow file are accepted. The `release`
environment admits only `v*` tags and waits for `watchfor-release` (who cannot
approve a run they started; admins cannot skip it).

Each publish job checks the SHA-256 of what it uploads against the checksums
the build job recorded, and the gem is signed before any RubyGems credential
exists in its job; a gem is never published without its attestation. The
Python build tools (`build`, `twine`, the `setuptools` backend) are installed
from `.github/requirements/build.txt`, pinned by hash; `build.in` there says how
to regenerate it.

## Steps

1. **Version.** In WatchFor's main repository the three packages get the new
   version (they must agree; a test there and `scripts/check-versions.sh` here
   refuse a mismatch) and the change is merged.
2. **Export.** From the main repository:
   `node scripts/sdk-public/export.mjs --to <clone of this repo> --branch export/X.Y.Z --push`.
   The export scrubs the tree (no internal hostnames, keys, addresses or
   names), runs the tests and opens a pull request here.
3. **Changelog.** Add a `## X.Y.Z — YYYY-MM-DD` section to `CHANGELOG.md` in that
   pull request. The release refuses a tag without one.
4. **Merge** once CI ("SDK checks") is green and `watchfor-release` approved it.
5. **Tag** the merge commit on `main` as `watchfor-io` and push the tag:
   `git tag vX.Y.Z <commit> && git push origin vX.Y.Z`. Only the repository
   admin may create a `v*` tag, nobody can move or delete one, and the release
   refuses a tag that is not on `main`.
6. **Approve.** The run waits at the three publish jobs; `watchfor-release`
   approves the `release` environment once (Actions → the run → Review
   deployments) and all three publish in parallel.
7. **Check** the run's three "The registry serves it" steps, then the
   [verification](#verifying-a-release) below.

### Dry run

Actions → **Release** → **Run workflow** on any branch or tag runs the same
checks, build and tests, including `npm publish --dry-run` and `twine check`,
and keeps the three packages as artifacts of the run. A **Dry run** job then
checks the packages against the build job's checksums and signs the gem with
Sigstore, as the RubyGems job would. It runs outside the `release`
environment, so its token cannot publish anywhere; nothing is published and no
approval is asked for. (npm provenance and the PyPI upload cannot be tried
without publishing.)

### When one registry fails

The other two may already have published; a version can never be uploaded
twice. Fix the cause (usually the trusted publisher settings on that registry)
and use **Re-run failed jobs**: each publish job skips a registry that already
has the version. Whoever starts a run cannot approve it, so a re-run is
started by `watchfor-io` and approved by `watchfor-release`, like the first
run.

## Verifying a release

```bash
# npm: the provenance statement names this repository, the workflow and the commit
npm view watchfor@X.Y.Z dist.attestations
npm install watchfor@X.Y.Z && npm audit signatures

# PyPI: the attestations of each file (also on pypi.org: "Provenance" on the release page, View provenance details)
curl -s https://pypi.org/integrity/watchfor/X.Y.Z/watchfor-X.Y.Z-py3-none-any.whl/provenance

# RubyGems: the version page links the Sigstore attestation and the workflow run
#   https://rubygems.org/gems/watchfor/versions/X.Y.Z
```

## Break-glass manual release

Only when GitHub Actions or a registry's trusted publishing is unavailable and
a release cannot wait. Use the packages from a dry run of the same commit
(the run's artifacts), so the bytes are the ones CI built and tested:

1. npm: `npm login`, then `npm publish watchfor-X.Y.Z.tgz --access public`
   (two-factor prompt). This works even with "disallow tokens" set, because it
   is an interactive publish.
2. PyPI: create an API token scoped to the `watchfor` project, run
   `twine upload watchfor-X.Y.Z*`, then delete the token at once.
3. RubyGems: `gem push watchfor-X.Y.Z.gem` with your account and its
   one-time code (the gem requires MFA).

Then tag the same commit here as usual, so the tag and the registries agree;
the release workflow finds the version on each registry and skips it. Note in
the CHANGELOG section that the release was published by hand (it has no
provenance).
