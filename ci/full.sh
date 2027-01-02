#!/usr/bin/env bash
set -euo pipefail
[[ $GITHUB_ACTIONS == true && $RUNNER_ENVIRONMENT == github-hosted && $(id -u) != 0 ]]
stage=prepare
trap 'printf "Failed phase %s (line %s)\n" "$stage" "$LINENO" >&2' ERR
phase() { stage=$1; printf "Phase %s at %ss\n" "$stage" "$SECONDS"; }

# Require exit success (pipefail) and the fixed end markers. Only numeric
# contract metrics may reach logs. Never forward raw tool or test output.
complete() {
  LC_ALL=C awk -v required="$*" '
    BEGIN { count = split(required, keys, /[|]/) }
    { for (i = 1; i <= count; ++i) if ($0 == keys[i]) seen[i] = 1 }
    /^METRIC [a-z_]{1,32} [0-9]{1,13}$/ { print }
    END { for (i = 1; i <= count; ++i) if (!seen[i]) exit 1 }'
}

# Copy before starting any services. No .git, runner files or CLI state.
if [[ ${1:-app} == b1 ]]; then
  root=$(mktemp -d)
  trap 'rm -rf -- "$root"' EXIT
  mkdir "$root/work" "$root/browser" "$root/deps" "$root/quality" "$root/evidence"
  git archive HEAD -- .gitattributes .gitignore README.md app tests build.mjs loopback.mjs \
    package-lock.json package.json start.mjs tsconfig.json | tar xf - -C "$root/work"
  git archive HEAD -- ci/b1-quality.mjs ci/b1-regression | tar xf - --strip-components=1 -C "$root/quality"
  phase b1-lock
  node "$root/quality/b1-quality.mjs" lock "$root/work" >"$root/lock.log" 2>&1
  cp "$root/work/package.json" "$root/work/package-lock.json" "$root/deps/"
  image=mcr.microsoft.com/playwright:v1.56.1-noble@sha256:f1e7e01021efd65dd1a2c56064be399f3e4de00fd021ac561325f2bfbb2b837a
  box=(docker run --rm --init --user "$(id -u):$(id -g)" --cap-drop=ALL
    --security-opt=no-new-privileges --shm-size=512m --pids-limit=512
    -e HOME=/tmp -e CI=true -e PLAYWRIGHT_BROWSERS_PATH=/browser -w /work)
  phase b1-sandbox-profile
  # Use the upstream default matching this amd64 server. Only the offline
  # browser container gets the additional Chromium namespace/chroot rules.
  security_options=$(docker info --format '{{range .SecurityOptions}}{{println .}}{{end}}')
  if ! grep -Fxq 'name=seccomp,profile=builtin' <<< "$security_options"; then
    printf 'Expected Docker built-in seccomp profile\n' >&2
    exit 1
  fi
  engine=$(docker version --format '{{.Server.Version}} {{.Server.GitCommit}} {{.Server.Arch}}')
  case "$engine" in
    '28.0.4 6430e49 amd64'|'28.0.4 6430e49a55babd9b8f4d08e70ecb2b68900770fe amd64')
      seccomp_url='https://raw.githubusercontent.com/moby/moby/6430e49a55babd9b8f4d08e70ecb2b68900770fe/profiles/seccomp/default.json'
      seccomp_sha='9c1025c88ccaa517b648da571961838744ea2137f176bfe6a48b21294cae9c76'
      ;;
    '29.7.2 6a43e3d amd64'|'29.7.2 6a43e3d5afddf4111da0f864bbc7cae5d7e95001 amd64')
      seccomp_url='https://raw.githubusercontent.com/moby/moby/6a43e3d5afddf4111da0f864bbc7cae5d7e95001/vendor/github.com/moby/profiles/seccomp/default.json'
      seccomp_sha='536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74'
      ;;
    *) printf 'Unsupported Docker server for the B1 sandbox profile\n' >&2; exit 1 ;;
  esac
  curl --fail --silent --show-error --location --proto "=https" --proto-redir "=https" \
    --max-time 30 --output "$root/default-seccomp.json" "$seccomp_url"
  printf '%s  %s\n' "$seccomp_sha" "$root/default-seccomp.json" | sha256sum --check --status
  node - "$root/default-seccomp.json" "$root/b1-seccomp.json" <<'NODE'
const fs = require('node:fs');
const [source, destination] = process.argv.slice(2);
const profile = JSON.parse(fs.readFileSync(source, 'utf8'));
if (profile.defaultAction !== 'SCMP_ACT_ERRNO' || !Array.isArray(profile.syscalls)) {
  throw new Error('Unexpected Docker seccomp base');
}
const exactArg = (name, value) => ({
  names: [name],
  action: 'SCMP_ACT_ALLOW',
  args: [{ index: 0, value, op: 'SCMP_CMP_EQ' }],
});
profile.syscalls.push(
  exactArg('unshare', 0x10000000),
  exactArg('clone', 0x10000011),
  exactArg('clone', 0x70000011),
  exactArg('clone', 0x20000011),
  { names: ['chroot'], action: 'SCMP_ACT_ALLOW' },
);
fs.writeFileSync(destination, JSON.stringify(profile));
NODE
  phase b1-dependencies
  docker pull "$image" >/dev/null
  "${box[@]}" -v "$root/deps:/work" -v "$root/browser:/browser" "$image" sh -ec '
    npm ci --ignore-scripts --no-audit --no-fund
    node node_modules/playwright-core/cli.js install chromium
  ' >/dev/null 2>&1
  mv "$root/deps/node_modules" "$root/work/node_modules"
  mkdir "$root/work/dist-basic" "$root/work/.compiled" "$root/work/.test-results"
  box+=(--network=none -v "$root/work:/work:ro" -v "$root/browser:/browser:ro" -v "$root/quality:/quality:ro")
  phase b1-light
  "${box[@]}" -v "$root/work/.compiled:/work/.compiled" \
    -v "$root/work/dist-basic:/work/dist-basic" "$image" node /quality/b1-quality.mjs light /work >"$root/light.log" 2>&1
  phase b1-e2e
  "${box[@]}" --read-only --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=512m \
    --security-opt "seccomp=$root/b1-seccomp.json" \
    -v "$root/work/.test-results:/work/.test-results" -v "$root/evidence:/evidence" \
    "$image" sh -ec '
      browser=$(node -p "require(\"playwright-core\").chromium.executablePath()")
      test "$browser" = /browser/chromium-1243/chrome-linux64/chrome
      printf "%s  %s\n" 8c599d43aec53f2460a31ae2f4af6bd863f8258b34ff519564bc5d4726bfaa1e "$browser" |
        sha256sum --check --status
      B1_CHROMIUM_PATH="$browser" node /quality/b1-quality.mjs e2e /work /evidence
    ' >"$root/e2e.log" 2>&1
  grep -hEx 'B1-QUALITY (light|e2e) PASS|B1-REGRESSION (nojs|basic|faults|purge-r8|update|csp) PASS|B1-FEATURES PASS' "$root/light.log" "$root/e2e.log"
  phase b1-complete
  exit
fi

[[ ${1:-app} == app ]]
root=$(mktemp -d)
mkdir "$root/work" "$root/bridge"
# Keep documentation out of the build, scripts and test containers.
git archive HEAD -- app tests supabase .gitignore build.mjs package-lock.json \
  package.json server.mjs tsconfig.json | tar xf - -C "$root/work"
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
"${box[@]}" "$image" npm test 2>&1 | complete '# pass 3|# fail 0'

# Build and inspect the public bundle before even starting local services.
phase build
"${box[@]}" -v "$root/work/dist:/work/dist" -v "$root/work/.compiled:/work/.compiled" \
  "$image" npm run build >/dev/null 2>&1
if [[ -f tests/static.mjs ]]; then
  phase static
  "${box[@]}" "$image" node tests/static.mjs 2>&1 | complete 'METRIC stage 4|METRIC page_errors 0'
  phase discard
  "${box[@]}" "$image" node tests/discard.mjs 2>&1 |
    complete 'METRIC restore_cancel 1|METRIC saved_again 1|METRIC no_export_required 1|METRIC page_errors 0'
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
  if [[ "$script" == e2e ]]; then
    end='METRIC stage 43'
  else
    end='METRIC stage 89'
  fi
  "${box[@]}" npm run "$script" 2>&1 |
    complete "$end"
done
phase complete
