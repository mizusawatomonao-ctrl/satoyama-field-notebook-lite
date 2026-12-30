#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_ACTIONS == true && $RUNNER_ENVIRONMENT == github-hosted && $(id -u) != 0 ]]
stage=prepare
trap 'printf "Failed phase %s (line %s)\n" "$stage" "$LINENO" >&2' ERR
phase() { stage=$1; printf "Phase %s at %ss\n" "$stage" "$SECONDS"; }

# Copy before starting any services. No .git, runner files or CLI state.
root=$(mktemp -d)
mkdir "$root/work" "$root/bridge"
git archive HEAD -- . ':(exclude).github' ':(exclude)ci' | tar xf - -C "$root/work"
cp ci/relay.mjs "$root/bridge"
image=mcr.microsoft.com/playwright:v1.56.1-noble@sha256:f1e7e01021efd65dd1a2c56064be399f3e4de00fd021ac561325f2bfbb2b837a
box=(docker run --rm --init --user "$(id -u):$(id -g)" --cap-drop=ALL
  --security-opt=no-new-privileges --shm-size=512m --pids-limit=512
  -e HOME=/tmp -e CI=true -w /work)
phase dependencies
docker pull "$image" >/dev/null
"${box[@]}" -v "$root/work:/work" "$image" sh -ec '
  node -e "if (!process.features.typescript) process.exit(1)"
  npm ci --ignore-scripts --no-audit --no-fund
' >/dev/null 2>&1
# Install once. Freeze all inputs (including tests, package files and tools).
# Only the compilation step and the synthetic build get writable outputs.
mkdir "$root/work/dist" "$root/work/.compiled" "$root/work/.synthetic"
box+=(--network=none -v "$root/work:/work:ro")
phase chromium
"${box[@]}" "$image" npm exec --offline -- playwright install chromium >/dev/null 2>&1
phase check
"${box[@]}" "$image" npm run check >/dev/null 2>&1
phase unit
"${box[@]}" "$image" npm test >/dev/null 2>&1

# Build and inspect the public bundle before even starting local services.
phase build
"${box[@]}" -v "$root/work/dist:/work/dist" -v "$root/work/.compiled:/work/.compiled" \
  "$image" npm run build >/dev/null 2>&1
if [[ -f tests/static.mjs ]]; then
  phase static
  "${box[@]}" "$image" node tests/static.mjs >/dev/null 2>&1
fi

phase cli
curl -fsSL --retry 2 -o "$root/cli.tgz" \
  https://github.com/supabase/cli/releases/download/v2.122.1/supabase_2.122.1_linux_amd64.tar.gz
echo "3e54b98e5ead7be0a3b0753526833d4cc9a55304e4d57da0d72f1efc342738ea  $root/cli.tgz" | sha256sum -c - >/dev/null
tar xzf "$root/cli.tgz" -C "$root"
cli="$root/supabase"
phase migrations
# A fresh local start applies supabase/migrations. Never log status or start output.
trap '"$cli" stop --no-backup >/dev/null 2>&1 || true' EXIT
"$cli" start -x realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor >/dev/null 2>&1
phase anon
SUPABASE_ANON_KEY=$("$cli" status -o json 2>/dev/null | jq -er '.ANON_KEY' 2>/dev/null)
node -e '
  const payload = Buffer.from(process.argv[1].split(".")[1], "base64url")
  if (JSON.parse(payload).role !== "anon") process.exit(1)
' "$SUPABASE_ANON_KEY" 2>/dev/null
export SUPABASE_ANON_KEY
phase relay
env -i PATH="$PATH" node ci/relay.mjs "$root/bridge/api.sock" >/dev/null 2>&1 &
relay=$!
trap 'kill "$relay" 2>/dev/null || true; "$cli" stop --no-backup >/dev/null 2>&1 || true' EXIT
for _ in {1..50}; do [[ -S "$root/bridge/api.sock" ]] && break; sleep .1; done
[[ -S "$root/bridge/api.sock" ]]
box+=(-v "$root/work/.synthetic:/work/.synthetic" -v "$root/bridge:/bridge:ro" -e SUPABASE_ANON_KEY -e SUPABASE_URL=http://127.0.0.1:57481
  "$image" node /bridge/relay.mjs /bridge/api.sock)
for script in e2e integration; do
  phase "$script"
  "${box[@]}" npm run "$script" 2>&1 |
    LC_ALL=C sed -nE '/^METRIC [a-z_]{1,32} [0-9]{1,13}$/p'
done
phase complete
