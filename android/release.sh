#!/usr/bin/env bash
# LifeOS Android release.
#   bash android/release.sh <code> 'Release notes'            build + test + sign locally (android/build/distribution)
#   bash android/release.sh <code> 'Release notes' --publish  ...then deploy web, asset links, APK, and finally the feed
# Settings come from android/release.env (gitignored; start from android/release.env.example).
# Web-only changes never need this: the app opens the live site, and the service worker applies new releases.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f android/release.env ]] || { echo "missing android/release.env (copy android/release.env.example)" >&2; exit 1; }
set -a; . android/release.env; set +a
[[ -f android/assetlinks.json ]] || { echo "missing android/assetlinks.json (copy android/assetlinks.example.json)" >&2; exit 1; }
app_id=${LIFEOS_APP_ID:?LIFEOS_APP_ID missing in android/release.env}
site=${LIFEOS_SITE:?LIFEOS_SITE missing in android/release.env}
site=${site%/}
code=${1:?versionCode required}
notes=${2:?notes required}
min=${LIFEOS_MIN_CODE:-1}
[[ $code =~ ^[1-9][0-9]{0,8}$ && $code -ge $min ]] || { echo "code must be an integer >= $min" >&2; exit 1; }
(( ${#notes} <= 180 )) || { echo "notes must be 180 characters or fewer" >&2; exit 1; }
export ANDROID_HOME=${ANDROID_HOME:?set ANDROID_HOME (Android SDK with build-tools 35 and Gradle)}
tools=$ANDROID_HOME/build-tools/35.0.0
gradle=${GRADLE:-$ANDROID_HOME/gradle/bin/gradle}
keys=${LIFEOS_ANDROID_KEYS:?LIFEOS_ANDROID_KEYS missing in android/release.env}
keystore=${LIFEOS_KEYSTORE:-$keys/lifeos-release.jks}
alias=${LIFEOS_KEY_ALIAS:-lifeos}
remote=${LIFEOS_DEPLOY_HOST:-}
stack=${LIFEOS_DEPLOY_PATH:-}
out=android/build/distribution
name=lifeos-$code.apk
[[ -f $keystore && -f $keys/signing.env ]] || { echo "missing keystore or signing.env in $keys" >&2; exit 1; }
[[ $(jq -r '.[0].target.package_name' android/assetlinks.json) == "$app_id" ]] \
  || { echo "android/assetlinks.json package_name is not $app_id" >&2; exit 1; }
exec 9>"$keys/release.lock"
flock -n 9

# Tests gate the build: API + client units, in-app update e2e, then the launcher (Robolectric) and the APK.
.venv/bin/python -m pytest -q tests
for f in tests/*.test.mjs; do node --test "$f" >/dev/null; done
.venv/bin/python tests/e2e_updates.py "${TMPDIR:-/tmp}/lifeos-e2e-updates" >/dev/null
"$gradle" -q -p android -Pcode="$code" -PLIFEOS_APP_ID="$app_id" -PLIFEOS_SITE="$site" testReleaseUnitTest assembleRelease
mkdir -p "$out"
unsigned=(android/build/outputs/apk/release/*-unsigned.apk)
[[ ${#unsigned[@]} == 1 ]]

# Sign with the original key (in-place upgrades depend on it). Passwords come from the 600 env file
# (LIFEOS_KEYSTORE_PASSWORD, LIFEOS_KEY_PASSWORD; Bubblewrap's BUBBLEWRAP_* names also work) and are passed by
# env: reference only, never on the command line.
(set -a; . "$keys/signing.env"; set +a
 export LIFEOS_KEYSTORE_PASSWORD=${LIFEOS_KEYSTORE_PASSWORD:-${BUBBLEWRAP_KEYSTORE_PASSWORD:?no keystore password in signing.env}}
 export LIFEOS_KEY_PASSWORD=${LIFEOS_KEY_PASSWORD:-${BUBBLEWRAP_KEY_PASSWORD:-$LIFEOS_KEYSTORE_PASSWORD}}
 "$tools/apksigner" sign --ks "$keystore" --ks-key-alias "$alias" \
   --ks-pass env:LIFEOS_KEYSTORE_PASSWORD --key-pass env:LIFEOS_KEY_PASSWORD \
   --out "$out/$name" "${unsigned[0]}")
rm -f "$out/$name.idsig"
cert=$("$tools/apksigner" verify --verbose --print-certs "$out/$name")
pin=$(jq -r '.[0].target.sha256_cert_fingerprints[0]' android/assetlinks.json | tr -d ':' | tr A-F a-f)
[[ $cert == *"certificate SHA-256 digest: $pin"* ]] || { echo "APK certificate does not match android/assetlinks.json" >&2; exit 1; }
badging=$("$tools/aapt" dump badging "$out/$name")
[[ $badging == *"package: name='$app_id' versionCode='$code'"* ]]
[[ $badging == *"launchable-activity: name='$app_id.LauncherActivity'"* ]]
hash=$(sha256sum "$out/$name" | cut -d' ' -f1)
jq -n --argjson code "$code" --arg notes "$notes" --arg sha256 "$hash" '{code:$code,notes:$notes,sha256:$sha256}' > "$out/latest.json"
printf 'Verified %s %s\n' "$name" "$hash"
[[ ${3:-} == --publish ]] || exit 0

# Publishing deploys to a Docker host over SSH: the stack directory holds compose.yml and an android-dist/ dir.
[[ -n $remote && -n $stack ]] || { echo "set LIFEOS_DEPLOY_HOST and LIFEOS_DEPLOY_PATH to publish" >&2; exit 1; }
old=$(ssh "$remote" "if test -f $stack/android-dist/latest.json; then cat $stack/android-dist/latest.json; else printf '{\"code\":0}'; fi" | jq -er .code)
[[ $old =~ ^[0-9]+$ && $code -gt $old ]] || { echo "code $code must be above the published $old" >&2; exit 1; }

# 1. Web (updater, service worker, routes). Your gitignored config/*.json and compose.override.yml go along.
version=$(date +%Y%m%d%H%M)-apk$code
rsync -a --exclude .venv --exclude data --exclude .git --exclude android --exclude insights --exclude .env \
  --exclude local ./ "$remote:$stack/"
ssh "$remote" "cd $stack && LIFEOS_VERSION=$version docker compose up -d --build lifeos"
for _ in $(seq 60); do
  ssh "$remote" "docker exec lifeos python -c 'import urllib.request as u;print(u.urlopen(\"http://127.0.0.1:8000/healthz\").read().decode())'" 2>/dev/null \
    | grep -q "\"$version\"" && break
  sleep 2
done
served() { ssh "$remote" "docker exec lifeos python -c 'import sys,urllib.request as u;sys.stdout.buffer.write(u.urlopen(\"http://127.0.0.1:8000/$1\").read())'"; }
served healthz | grep -q "\"$version\"" || { echo "web deploy did not come up as $version" >&2; exit 1; }

# 2. Asset links, 3. APK, 4. feed last: the offer only appears once the verified APK is served.
ssh "$remote" "mkdir -p $stack/android-dist"
rsync -a --chmod=F644 android/assetlinks.json "$remote:$stack/android-dist/"
served .well-known/assetlinks.json | cmp - android/assetlinks.json
rsync -a --chmod=F644 "$out/$name" "$remote:$stack/android-dist/"
served "android/$name" | cmp - "$out/$name"
rsync -a --chmod=F644 "$out/latest.json" "$remote:$stack/android-dist/"
served android/latest.json | cmp - "$out/latest.json"
ssh "$remote" "cd $stack/android-dist && ls lifeos-*.apk | sort -t- -k2 -n | head -n -3 | xargs -r rm -f"

# 5. From outside: the feed and APKs need a session, asset links are public JSON, and Google links the app.
# A reverse proxy that waits for the container healthcheck (Traefik does) answers 404 until then, so wait.
for _ in $(seq 45); do
  [[ $(ssh "$remote" "docker inspect lifeos --format '{{.State.Health.Status}}'") == healthy ]] && break
  sleep 2
done
sleep 3
for path in "android/latest.json" "android/$name" "android/"; do
  status=$(curl -s -o /dev/null -w '%{http_code}' "$site/$path")
  # 401 from LifeOS sign-in; 302 if a forward-auth proxy sits in front.
  [[ $status == 401 || $status == 302 ]] || { echo "$path answered $status without a session (expected 401)" >&2; exit 1; }
done
curl -sf "$site/.well-known/assetlinks.json" | cmp - android/assetlinks.json
[[ $(curl -s -o /dev/null -w '%{content_type}' "$site/.well-known/assetlinks.json") == application/json* ]]
dal=$(curl -sf "https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=$site&relation=delegate_permission/common.handle_all_urls")
fp=$(jq -r '.[0].target.sha256_cert_fingerprints[0]' android/assetlinks.json)
[[ $dal == *"$app_id"* && $dal == *"$fp"* ]] || echo "warning: Digital Asset Links API does not list the app yet (it caches; recheck later)" >&2
printf 'Published and verified: build %s (%s), web %s\n' "$code" "$hash" "$version"
