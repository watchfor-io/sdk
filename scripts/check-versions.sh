#!/usr/bin/env bash
# Prints the SDK version after checking that every place that states it agrees.
#
#   scripts/check-versions.sh            # CI: the three packages agree
#   scripts/check-versions.sh v1.2.3     # release: they also equal the tag,
#                                        # and CHANGELOG.md has a "## 1.2.3" section
#
# A registry never takes the same version twice, so a mismatch has to stop a
# release before anything is uploaded.
set -euo pipefail
cd "$(dirname "$0")/.."

npm_v=$(node -p "require('./typescript/package.json').version")
ts_v=$(sed -nE 's/.*SDK_VERSION = "([^"]+)".*/\1/p' typescript/src/version.ts)
py_v=$(sed -nE 's/^__version__ = "([^"]+)"/\1/p' python/watchfor/_version.py)
rb_v=$(sed -nE 's/^[[:space:]]*VERSION = "([^"]+)"/\1/p' ruby/lib/watchfor/version.rb)

fail() { echo "::error::$*" >&2; exit 1; }

for pair in "typescript/src/version.ts:$ts_v" "python/watchfor/_version.py:$py_v" "ruby/lib/watchfor/version.rb:$rb_v"; do
	[ "${pair#*:}" = "$npm_v" ] || fail "${pair%%:*} says ${pair#*:}, typescript/package.json says $npm_v"
done
[[ "$npm_v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "version $npm_v is not MAJOR.MINOR.PATCH"

if [ $# -gt 0 ]; then
	tag="$1"
	[ "$tag" = "v$npm_v" ] || fail "tag $tag does not match the package version $npm_v (expected v$npm_v)"
	grep -qE "^## ${npm_v//./\\.}( |$)" CHANGELOG.md || fail "CHANGELOG.md has no \"## $npm_v\" section"
fi

echo "$npm_v"
