#!/bin/sh
set -eu
durable=$1
out=$2
mkdir -p "$out"
cp "$(dirname "$0")/main.blood" "$out/"
# Use the standalone grants and dependencies without editing Notation's workspace.
sed -e 's/coordinated/state_probe/g' -e "s|https://github.com/notationlabs/durable.git|file://$durable|g" \
  "$durable/blood/docs/standalone/coordinated/package.blood" > "$out/package.blood"
cd "$out"
export BLOOD_JOBS=1 BLOOD_PKG_ALLOW_LOCAL=1
blood pkg lock
blood build state_probe.main -o probe
