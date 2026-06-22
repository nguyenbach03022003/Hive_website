#!/bin/sh
set -eu

rm -f "/tmp/.X${DISPLAY#:}-lock" "/tmp/.X11-unix/X${DISPLAY#:}"
mkdir -p /tmp/.X11-unix
Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp -ac &

node /app/ops/bootstrap-llm-wiki.mjs

attempt=1
until node /app/ops/setup-supabase.mjs; do
  if [ "$attempt" -ge 30 ]; then
    echo "Supabase setup failed after $attempt attempts" >&2
    exit 1
  fi
  echo "Waiting for Supabase ($attempt/30)..."
  attempt=$((attempt + 1))
  sleep 2
done

exec node /app/run-stack.mjs
