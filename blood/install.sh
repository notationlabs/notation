#!/bin/sh
# Builds `notation` and `sim` from source and installs them in ~/.notation/bin.
#
#     sh install.sh          the latest release
#     sh install.sh v0.46.0  a tag, a branch or a full commit SHA
#
# NOTATION_HOME changes the folder. NOTATION_REPO changes the Git repository.
set -eu

repo=${NOTATION_REPO:-https://github.com/notationlabs/notation.git}
home=${NOTATION_HOME:-$HOME/.notation}
ref=${1:-}

for tool in blood git; do
  command -v "$tool" >/dev/null || { echo "Install $tool first." >&2; exit 1; }
done

if [ -z "$ref" ]; then
  ref=$(git ls-remote --tags --refs --sort=-v:refname "$repo" 'v*' |
    sed -n 's#.*refs/tags/##p' | grep -v -- - | head -n 1)
  [ -n "$ref" ] || { echo "$repo has no release." >&2; exit 1; }
fi

temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
git init -q "$temp/source"
cd "$temp/source"
git fetch -q --depth 1 "$repo" "$ref"
git checkout -q FETCH_HEAD
[ -f workspace.blood ] || { echo "Notation $ref has no Blood packages." >&2; exit 1; }

echo "Fetching Blood packages for $ref..."
blood pkg fetch
echo "Building notation from $ref. The first build can take several minutes."
blood build notation.cli.main -o "$temp/notation"
echo "Building sim from $ref..."
blood build notation.sim.main -o "$temp/sim"

# `notation new` pins an app to the revision that its tools came from.
if git ls-remote --exit-code --tags "$repo" "refs/tags/$ref" >/dev/null; then
  pin="tag: \"$ref\""
else
  pin="rev: \"$(git rev-parse HEAD)\""
fi
mkdir -p "$home/bin"
mv "$temp/notation" "$temp/sim" "$home/bin/"
# Releases up to v0.40 have no coordinator of their own.
rm -f "$home/bin/notation-coordinator.mjs"
if [ -f blood/notation-coordinator.mjs ]; then
  mv blood/notation-coordinator.mjs "$home/bin/"
fi
printf 'url: "%s", %s\n' "$repo" "$pin" > "$home/source"

echo "Installed notation and sim in $home/bin."
case ":$PATH:" in
  *":$home/bin:"*) ;;
  *) echo "Add them to your PATH: export PATH=\"$home/bin:\$PATH\"" ;;
esac
