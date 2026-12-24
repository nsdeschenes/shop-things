#!/usr/bin/env sh
set -eu

# Prek's file list omits deletions. Check both sides of renames in the index
# so moving a model input into an unrelated directory still runs the suite.
if git diff --cached --quiet; then
  # Keep manual checks with an empty index useful.
  exec pnpm run check:tla
fi

if git diff --cached --quiet --no-renames -- . \
  ':(exclude)docs/**' ':(exclude)*.md' ':(exclude)scripts/**' \
  ':(exclude)acceptance/**' ':(exclude).github/**'; then
  echo 'No staged model or application changes'
  exit 0
fi

exec pnpm run check:tla
