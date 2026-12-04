#!/usr/bin/env bash
#
# Runs `nsyte deploy` and makes "nothing to upload" a success.
#
# nsyte 0.27.2 (src/commands/deploy.ts) compares dist against the files the
# relays already list for the site and, in --non-interactive mode, exits 1 when
# the comparison finds nothing new unless --sync or --force is given. Both of
# those would re-touch every blossom server on every deploy, and a rebuild of an
# unchanged app (a lint bump, a lockfile update) is not a failure of the deploy.
# There is no flag for "exit 0 when up to date", so this wrapper recognises that
# one refusal — the exact message, the exit code it uses, and the comparison
# line that proves no upload was attempted — and succeeds. Anything else nsyte
# says or exits with is passed through unchanged.
#
# Usage: scripts/nsite/deploy.sh <nsyte> deploy <dir> [nsyte options...]
# The command is run exactly as given; signing options stay with the caller.

set -uo pipefail

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <nsyte> deploy <dir> [options...]" >&2
  exit 2
fi

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

# Stream nsyte's output through unchanged; keep a copy to inspect afterwards.
"$@" 2>&1 | tee "$log"
status="${PIPESTATUS[0]}"

if [ "$status" -eq 0 ]; then
  exit 0
fi

# nsyte colours its output; compare the words, not the escape codes.
plain="$(sed -E $'s/\x1b\\[[0-9;]*m//g' "$log")"

NOOP_MESSAGE='No new files to upload. Use --sync to backfill servers, --force to re-upload all.'

if [ "$status" -eq 1 ] &&
  grep -qF -- "$NOOP_MESSAGE" <<<"$plain" &&
  grep -qE -- '^\[INFO\] deploy: Comparison result: 0 to upload, [0-9]+ unchanged' <<<"$plain"; then
  summary="$(grep -E -- '^\[INFO\] deploy: Comparison result:' <<<"$plain" | tail -1 | sed -E 's/^\[INFO\] deploy: //')"
  echo "::notice title=nsite up to date::Nothing to upload; the published nsite already matches this build ($summary)."
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    echo "**nsite:** nothing to upload — the published site already matches this build ($summary)." >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 0
fi

exit "$status"
