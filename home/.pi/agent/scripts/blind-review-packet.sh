#!/usr/bin/env bash
# blind-review-packet.sh snapshot            -> prints a tree ID
# blind-review-packet.sh packet BASE BRIEF   -> prints the packet folder
set -euo pipefail

snapshot() (
  cd "$(git rev-parse --show-toplevel)"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  index="$(git rev-parse --git-path index)"
  if [[ -f "$index" ]]; then cp "$index" "$tmp/index"; fi
  export GIT_INDEX_FILE="$tmp/index"
  git add -A
  git write-tree
)

usage() { sed -n '2,3p' "$0" >&2; exit 2; }

case "${1:-}" in
  snapshot)
    [[ $# -eq 1 ]] || usage
    snapshot
    ;;
  packet)
    [[ $# -eq 3 ]] || usage
    base="$2"
    brief="$3"
    [[ -s "$brief" && -f "$brief" ]] || { echo "Brief is missing or empty: $brief" >&2; exit 2; }
    now="$(snapshot)"
    if [[ "$base" == "$now" ]]; then
      echo 'No changes since the base snapshot.' >&2
      exit 3
    fi
    mkdir -p "$HOME/.cache/review-packets"
    out="$(mktemp -d "$HOME/.cache/review-packets/packet.XXXXXX")"
    cp -- "$brief" "$out/brief.md"
    git diff --no-relative --no-color --no-ext-diff --no-textconv --binary "$base" "$now" -- > "$out/change.diff"
    echo "Size:$(git diff --no-relative --shortstat "$base" "$now" --)" >&2
    if grep -nEi '^\+.*(opus|claude|anthropic|astra|gpt-|openai|co-authored-by)' "$out/change.diff" >&2; then
      echo 'WARNING: the added lines above may reveal the author.' >&2
    fi
    echo "$out"
    ;;
  *) usage ;;
esac
