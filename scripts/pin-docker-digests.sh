#!/bin/bash
# Pin floating base image tags in Dockerfiles to their current manifest digests.
#
# Usage: ./scripts/pin-docker-digests.sh
#
# For every `FROM <image>:<tag>` line in the Dockerfiles below that is not yet
# digest-pinned, resolves the multi-arch index digest via
# `docker buildx imagetools inspect` and rewrites the line to
# `FROM <image>:<tag>@sha256:<digest>`. Review the diff before committing.
#
# Requires: docker with buildx, network access to the registry.

set -euo pipefail

cd "$(dirname "$0")/.."

DOCKERFILES=(
  "backend/Dockerfile"
  "frontend/Dockerfile"
  "indexer/Dockerfile"
)

if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker is required" >&2
  exit 1
fi

for file in "${DOCKERFILES[@]}"; do
  [ -f "$file" ] || { echo "error: missing $file" >&2; exit 1; }

  # Unique image references used in FROM lines that have no digest yet.
  refs=$(grep -E '^FROM ' "$file" | awk '{print $2}' | grep -v '@sha256:' | sort -u || true)

  for ref in $refs; do
    digest=$(docker buildx imagetools inspect "$ref" --format '{{.Manifest.Digest}}')
    if [[ ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
      echo "error: could not resolve digest for $ref (got: '$digest')" >&2
      exit 1
    fi
    echo "$file: $ref -> $digest"
    # Escape regex/sed metacharacters in the image reference (dots, slashes).
    escaped=$(printf '%s' "$ref" | sed 's/[.[\/*^$]/\\&/g')
    sed -i.bak -E "s|^(FROM ${escaped})( |$)|\1@${digest}\2|" "$file"
    rm -f "$file.bak"
  done
done

echo "Done. Review with: git diff -- ${DOCKERFILES[*]}"
