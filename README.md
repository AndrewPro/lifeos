# LifeOS

A self-hosted daily habit tracker with a training plan, a lift logger and an optional Bible-reading tracker. It runs as a small FastAPI + SQLite server and an installable, offline-first web app (PWA), with an optional Android launcher.

> **Beta.** This is a personal project I've been building for myself and it's still in beta. It's provided as is, with no warranty and no liability from my end whatsoever. Use it at your own risk. It's a cool project though, and I'm sharing it as a foundation you can build on top of for your own setup.

> **Made with AI.** The code in this project was generated with Claude Opus 5.5 (Anthropic), with me directing the design, testing it and running it day to day.

## Screenshots

Demo data from the sample config.

<p>
<img src="docs/screenshots/today.png" width="200" alt="Today: habit cards with score rings">
<img src="docs/screenshots/habit.png" width="200" alt="Habit detail: score, streaks and weekly total">
<img src="docs/screenshots/progress.png" width="200" alt="Progress: streaks, consistency and sleep">
<img src="docs/screenshots/month.png" width="200" alt="Month grid">
<img src="docs/screenshots/plan-training.png" width="200" alt="Training plan: race countdown and today's session">
<img src="docs/screenshots/lift.png" width="200" alt="Lift logger">
</p>

## Features

- **Habits.** Yes/no habits and number habits (for example miles) with a daily and a weekly target. Press and hold to check off. Habits that allow rest days take a short tap for a rest day (`/`), which doesn't break the streak or lower the score.
- **Scores and streaks.** Loop Habit Tracker's scoring formula, score rings, current and best streaks, 7 and 30 day consistency, and a classic month grid.
- **Training plan.** A week-by-week running and lifting plan from a JSON file: today's session, a week strip, weekly miles (planned vs. logged), phases, rules and a race countdown. Days with no run or lift count as planned rest days.
- **Lift logger.** Sets of weight × reps, pre-filled from your history and the plan. Finishing a workout checks off the strength habit.
- **Bible-reading tracker (optional).** Two reading tracks (the Gospels, and Acts to Revelation), one tap per chapter. A chapter logged before noon checks the `bible-am` habit, after noon the `bible-pm` habit. The tracker only appears when one of those habits exists.
- **Insights (optional, bring your own data).** Activity (resting HR, HRV, miles, weight), sleep, and a weekly audiobook card. LifeOS only displays JSON snapshots that your own scripts write; it never holds provider credentials. Without the files, these sections stay hidden.
- **Offline first.** Check-offs are stored in IndexedDB with an outbox and synced with last-write-wins. The service worker keeps the app usable without a connection.
- **Exports.** CSV and JSON for habits, CSV for lifts and readings.
- **Sign-in.** Built-in OpenID Connect (any standard provider), or trust an authenticating reverse proxy, or no sign-in for local use.
- **Android app (optional).** A tiny launcher that opens your site as a Trusted Web Activity in Chrome, with in-app update prompts for new builds.

## Architecture

- `app/` is the FastAPI server: `main.py` (API, static files, exports), `db.py` (SQLite schema and storage, WAL mode), `auth.py` (sign-in), `config.py` (habit and plan files), `scripture.py` (reading tracker).
- `static/` is a no-build PWA: plain ES modules, a service worker and a manifest. There's no bundler and nothing to compile.
  - `static/js/score.js` has Loop's formula, `score = prev*m + v*(1-m)` with `m = 0.5^(sqrt(freq)/13)`. A rest day keeps the score unchanged.
  - `static/js/store.js` keeps check-offs in IndexedDB with an outbox; `/api/sync` merges them with last-write-wins on `updated_at`.
  - `static/js/plan.js` and `static/js/lifts.js` hold the plan and lift-progression logic as pure functions.
- `config/` holds the habit set and training plan. Your own files are gitignored; the `*.example.json` files are the samples.
- `android/` is the optional Trusted Web Activity launcher (AndroidX Browser, no WebView).
- `tests/` has pytest API tests, `node --test` unit tests for the client logic, and Playwright end-to-end scripts.

The whole app is one container with one SQLite file. The day boundary and the reading tracker's noon cutoff use the time zone in `LIFEOS_TZ` (default UTC). The server passes it to the web app, so both agree.

## Quick start (local)

Requires Python 3.11+ (the Docker image uses 3.13) and, for the client tests, Node 20+.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt pytest
LIFEOS_AUTH=none LIFEOS_DB=$PWD/data/dev.db .venv/bin/uvicorn app.main:app --port 8000
```

Open http://127.0.0.1:8000. `LIFEOS_AUTH=none` turns sign-in off, so only do this on your own machine.

## Using it

- **Yes/no habits:** press and hold toggles ✗/✓. A short tap shows a hint (or toggles a rest day if the habit allows one).
- **Number habits:** press and hold opens number entry. Partial values give partial credit toward the daily target.
- Today only counts toward the score once it has an entry.
- **Lifts:** open **Start workout** on a lift day (Today card) or go to `#/lift/YYYY-MM-DD`. Days with no planned lift offer the plan's templates; future days are blocked. Sets are pre-filled by `static/js/lifts.js`:
  - no history: the plan's starting load
  - every set hit the top of the rep range last time: +5 lb
  - otherwise: the same weight
  - last session more than 14 days ago: restart at the lower of the plan load and 90% of the last weight
  - weeks with `lift_pct` (taper): about 80% and no progression; `lift_sets` and `skip` trim a week's sessions
- Changing a set's weight carries forward to later unfinished sets, and ✓ starts a rest timer. **Finish** checks off the `strength` habit for that day; **Delete** removes the session and clears the habit.

## Configuration

Copy `.env.example` to `.env` (`chmod 600 .env`, it holds secrets). Every variable the app reads:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LIFEOS_AUTH` | `oidc` | `oidc`, `proxy` or `none` (see "Sign-in"). |
| `LIFEOS_PUBLIC_URL` | | Public base URL, no trailing slash. Required for `oidc`. An `https://` URL turns on Secure, `__Host-` cookies. |
| `OIDC_ISSUER` | | Issuer URL; must serve `/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | | OIDC client ID. |
| `OIDC_CLIENT_SECRET` | | OIDC client secret. |
| `OIDC_SCOPES` | `openid profile email offline_access` | Requested scopes. `offline_access` gives a refresh token. |
| `LIFEOS_SESSION_SECRET` | | Signs the short-lived sign-in cookie. Required for `oidc`. Generate with `openssl rand -hex 32`. |
| `LIFEOS_ALLOWED_USERS` | | Who may sign in: comma-separated `preferred_username` or `sub` values (an email counts only when the provider marks it verified). Required for `oidc` and `proxy`. |
| `LIFEOS_ALLOW_ANY_USER` | off | Set to `1` to let in every account your provider can sign in, instead of an allow-list. |
| `LIFEOS_TZ` | `UTC` | Time zone (IANA name, for example `America/Chicago`) for day boundaries, streaks and reading times. |
| `LIFEOS_PROXY_USER_HEADER` | `X-Forwarded-User` | Username header for `proxy` mode. |
| `LIFEOS_TRUSTED_PROXIES` | | `proxy` mode only, required: your reverse proxy's IP or subnet (comma-separated). The user header is ignored from anyone else. |
| `LIFEOS_SESSION_MAX_DAYS` | `30` | Hard cap on a session, even while the provider keeps refreshing it. |
| `LIFEOS_DB` | `data/lifeos.db` (Docker: `/data/lifeos.db`) | SQLite file. |
| `LIFEOS_CONFIG` | `config/` (Docker: `/srv/config`) | Directory with your `habits.json` and `plan.json`. |
| `LIFEOS_INSIGHTS` | unset (compose: `/insights`) | Directory with the optional `health.json` and `books.json`. |
| `LIFEOS_ANDROID` | `/android` | Directory with `assetlinks.json`, `latest.json` and APKs for the Android app. |
| `LIFEOS_VERSION` | `dev` | Release label, shown by `/healthz`. It's also the service worker cache name, so each new value refreshes the offline copy on every device. |

## Your habits and plan

LifeOS reads `config/habits.json` and `config/plan.json` (or the same names in `LIFEOS_CONFIG`). If a file is missing it uses the committed sample, `config/habits.example.json` or `config/plan.example.json`. Your own files are gitignored.

```bash
cp config/habits.example.json config/habits.json
cp config/plan.example.json config/plan.json
```

### Habits

The habit list seeds an empty database once. After that the habits live in the database, so edit `habits.json` before the first start (or start over with a fresh database). Each entry:

```json
{"id": "miles", "name": "Miles Ran", "time_label": "", "description": "Log the miles.",
 "kind": "number", "target": 2, "weekly_target": 12, "unit": "mi", "allow_skip": false, "color": "#50fa7b"}
```

- `kind`: `bool` (yes/no) or `number` (with a daily `target`, a `weekly_target` and a `unit`).
- `allow_skip`: allow rest days (`/`) that don't break the streak.
- A few ids have built-in behavior. `strength` and `miles` link to the training plan: planned rest days, today's session, the lift logger, and a weekly miles goal that follows the plan's week total. `bible-am` and `bible-pm` are checked by the reading tracker; leave both out to hide the tracker.

### Training plan

`plan.json` holds:

- `race`: `name`, `date`, `where`, `url`, `registered`, `register_by`, `price_now`, `goal`
- `start` (a Monday) and `weeks`, each with `n`, `start`, `phase`, `total`, `runs` (`day`, `mi`, `type`; a `RACE` run is the race), `note`, `lift_note`, and optional `lift_days`, `lift_sets`, `lift_pct` and `skip` (for example `{"fri": ["Front Squat"]}`)
- `phases` (`name`, `weeks: [first, last]`, `focus`), `rules`, `floor`, `morning`, `easy_hr_cap`
- `lifts` (templates `A`, `B`, ... with `items` of `ex`, `sets`, `reps`, `load`), `lift_days` and `lift_by_day`
- `aliases`: exercise names from other apps mapped onto your plan's names
- optional `rest_note` and `rest_labels` (for example `{"sun": "Family day"}`) for rest-day cards

`config/plan.example.json` is a complete 8-week half-marathon example. `tests/plan.test.mjs` shows the checks a plan should pass.

## Insights: bring your own data

The Progress and Plan screens can show activity, sleep and an audiobook card. LifeOS doesn't talk to any fitness, sleep or audiobook service. `GET /api/insights` returns selected keys from two JSON files in `LIFEOS_INSIGHTS` (mounted read-only at `/insights` by `compose.yml`). Write them with your own scheduled job (cron, a systemd timer, anything), for example with `rsync` to the server. If a file or key is missing, that section is hidden.

`health.json`:

```json
{
  "activity": {
    "synced": "2026-12-14T15:00:00Z",
    "failed": false,
    "days": [{"day": "2026-12-14", "rhr": 52, "hrv": 61, "miles": 3.1, "weight": 160.2}]
  },
  "sleep": {
    "synced": "2026-12-14T15:00:00Z",
    "days": [{"day": "2026-12-14", "minutes": 432, "bed": "22:15"}]
  }
}
```

- `days`: the last 30 days, one object per date (`YYYY-MM-DD`). Every metric is optional; leave out what you don't have. Units: `rhr` in bpm, `hrv` in ms, `miles` in mi, `weight` in lb, sleep `minutes` per night, `bed` as 24-hour `HH:MM`.
- `synced`: ISO time of the last successful refresh. The card shows "Refresh overdue" after about 6 hours.
- `failed: true` shows "Refresh failed" while keeping the last good `days`.

`books.json`:

```json
{
  "synced": "2026-12-14T15:00:00Z",
  "failed": false,
  "books": [{"id": "abc123", "title": "Book Title", "author": "Author Name", "minutes": 540,
             "position": 120, "weekMinutes": 45, "url": "https://audiobooks.example.com/item/abc123"}]
}
```

- `minutes` is the book's length, `position` the minutes listened, `weekMinutes` the minutes advanced since Monday (used for the finish forecast), and `url` an optional `https://` "Resume" link.
- The weekly book choice is stored per device. The card shows "Refresh overdue" after about 20 minutes, so refresh about every 15 minutes or ignore the warning.

## Sign-in

### OpenID Connect (`LIFEOS_AUTH=oidc`)

LifeOS runs the authorization-code flow with PKCE against any standards-compliant provider (Authentik, Keycloak, Authelia, Zitadel, Google and others). It keeps a server-side session in SQLite and gives the browser only an opaque random cookie. While you use the app, the session is renewed with the provider's refresh token, so the provider decides how long you stay signed in. **Sign out** ends the LifeOS session and, when the provider supports it, the provider session too.

At the provider, create a confidential client with:

- Redirect URI: `https://<host>/auth/callback`
- Post-logout redirect URI (optional): `https://<host>/`
- Scopes: `openid profile email offline_access`

Then set `LIFEOS_PUBLIC_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `LIFEOS_SESSION_SECRET` in `.env`. Set `LIFEOS_ALLOWED_USERS` too, unless every account at your provider should get in.

### Example: Authentik

1. **Applications → Providers → Create → OAuth2/OpenID Provider.**
   - Client type: **Confidential**.
   - Redirect URIs: `https://<host>/auth/callback` (strict).
   - Scopes: keep `openid`, `profile` and `email`, and add `offline_access`.
   - Optional: post-logout redirect URI `https://<host>/`.
   - Copy the client ID and client secret.
2. **Applications → Applications → Create.** Slug `lifeos`, provider from step 1.
3. **Bind the application to specific users or a group** (the application's Policy / Group / User Bindings). Without a binding every Authentik user can sign in, so add at least one.
4. In `.env`:

   ```env
   LIFEOS_AUTH=oidc
   LIFEOS_PUBLIC_URL=https://lifeos.example.com
   OIDC_ISSUER=https://auth.example.com/application/o/lifeos
   OIDC_CLIENT_ID=<client id>
   OIDC_CLIENT_SECRET=<client secret>
   LIFEOS_SESSION_SECRET=<output of openssl rand -hex 32>
   LIFEOS_ALLOWED_USERS=<your authentik username>
   ```

The issuer is `https://<authentik host>/application/o/<application slug>`. Authentik rotates refresh tokens: each refresh returns a new one and LifeOS stores it. You stay signed in as long as you open the app within the refresh-token validity set on the provider. Two tabs refreshing at the same moment are handled; a refresh token the provider has revoked signs you out.

### Reverse proxy (`LIFEOS_AUTH=proxy`)

If a forward-auth proxy (an Authentik outpost, Authelia, oauth2-proxy) already authenticates every request, LifeOS can trust the username header it sets (`LIFEOS_PROXY_USER_HEADER`, default `X-Forwarded-User`). Set `LIFEOS_TRUSTED_PROXIES` to the proxy's IP or subnet: the header is ignored from any other peer, so another container on the same network can't fake a sign-in. The proxy must also strip that header from client requests. Leave uvicorn's `FORWARDED_ALLOW_IPS` at its default in this mode. Leave `/.well-known/assetlinks.json` reachable without sign-in if you use the Android app.

### No sign-in (`LIFEOS_AUTH=none`)

For local development or a fully private network only. Anyone who can reach the server can read and change your data.

## Deploy with Docker

```bash
cp .env.example .env && chmod 600 .env      # then edit it
cp compose.override.example.yml compose.override.yml
mkdir -p data insights android-dist && sudo chown 1000:1000 data
LIFEOS_VERSION=$(date +%Y%m%d%H%M) docker compose up -d --build
```

`compose.yml` runs the container read-only, as UID 1000, with all capabilities dropped, and mounts `./config` so plan edits apply without a rebuild. `docker compose` merges `compose.override.yml` automatically. The example has two variants:

- **Published port** (default): `127.0.0.1:8000`. Put a TLS-terminating reverse proxy (Caddy, nginx, Traefik) in front and pass `Host` and `X-Forwarded-Proto` through; the container trusts forwarded headers.
- **Traefik labels** on an external Docker network. Set `LIFEOS_HOST` in `.env` and adjust the entrypoint, cert resolver and network names.

Sign-in cookies, the service worker and the Android app all need HTTPS. Every response carries `X-Robots-Tag: noindex`.

To update, get the new code and run the `docker compose up` line again with a new `LIFEOS_VERSION`. Open apps pick up the release in the background and reload when nothing is in progress (not in the lift logger, not with a field focused or a sheet open). Back up `data/lifeos.db`; `sqlite3 data/lifeos.db ".backup backup.db"` makes a consistent copy.

## Android app (optional)

`android/` builds a small launcher APK that opens your site as a Trusted Web Activity in Chrome (no WebView, no local copy). Sign-in, offline data and pending changes live in Chrome, exactly as on the web. If Chrome's custom-tabs service doesn't answer within 2.5 s, the launcher opens the site in the default browser.

- **Web changes never need a new APK.** The service worker installs each deploy in the background.
- **New APKs are offered in the app.** Started from the APK, the site checks the signed-in `/android/latest.json` (`{code, notes, sha256}`) on start, on resume, when back online and every 5 minutes. It shows the notes, downloads `lifeos-N.apk`, checks the SHA-256 and hands it to Android's installer, which checks the signature.

Setup:

1. Install JDK 21 and an Android SDK with platform 36, build-tools 35.0.0 and Gradle 8.11 or newer.
2. `cp android/release.env.example android/release.env` and set your package name (`LIFEOS_APP_ID`), site, SDK path and signing directory. Pick the package name once: changing it later makes a different app.
3. Create a signing key in that directory. Keep it private and backed up; without it, installed apps can't be updated.

   ```bash
   keytool -genkeypair -keystore lifeos-release.jks -alias lifeos -keyalg RSA -keysize 4096 -validity 10000
   ```

   Next to it, create `signing.env` (mode 600) that sets `LIFEOS_KEYSTORE_PASSWORD` and `LIFEOS_KEY_PASSWORD`.
4. `cp android/assetlinks.example.json android/assetlinks.json`, set `package_name`, and put your certificate's SHA-256 fingerprint in `sha256_cert_fingerprints` (from `keytool -list -v -keystore lifeos-release.jks`). Chrome hides its URL bar only when the site serves this file at `/.well-known/assetlinks.json`.
5. `bash android/release.sh <code> 'Release notes'` runs the tests, builds, signs and verifies the APK into `android/build/distribution/`. With `--publish` it also deploys the web app, `assetlinks.json`, the APK and finally the update feed to `LIFEOS_DEPLOY_HOST:LIFEOS_DEPLOY_PATH` over SSH, checking the served bytes at each step. Version codes must keep increasing; versionName is `1.0.<code>`.

For the first install, sign in with the phone's Chrome and open `https://<host>/android/lifeos-<code>.apk`. To roll back, rebuild known-good source with a higher code and the same key. Don't uninstall to roll back: Chrome may offer to clear the site's data, including changes that haven't synced yet.

The launcher component is always `<LIFEOS_APP_ID>.LauncherActivity`, a one-line subclass that `android/build.gradle` generates. Keep it stable: renaming it drops a pinned home-screen icon on upgrade.

## Tests

```bash
.venv/bin/pip install pytest playwright
.venv/bin/python -m pytest -q tests
for f in tests/*.test.mjs; do node --test "$f"; done
```

The tests always use the sample config, never your own files. The `tests/e2e_*.py` scripts drive Chrome through Playwright (`/usr/bin/google-chrome`). `e2e_updates.py` starts its own server; run each of the others against a fresh server on the sample config. Their fixed test clocks are in US Pacific time, so start that server with `LIFEOS_TZ=America/Los_Angeles`:

```bash
mkdir -p /tmp/lifeos-e2e/conf
LIFEOS_AUTH=none LIFEOS_TZ=America/Los_Angeles LIFEOS_CONFIG=/tmp/lifeos-e2e/conf LIFEOS_DB=/tmp/lifeos-e2e/plan.db .venv/bin/uvicorn app.main:app --port 8766 &
.venv/bin/python tests/e2e_plan.py http://127.0.0.1:8766 /tmp/lifeos-e2e
```

## Security notes

- Keep `.env` at mode 600: it holds the OIDC client secret and the session secret. `.gitignore` excludes it along with your own `config/*.json`, `compose.override.yml`, `android/release.env`, `android/assetlinks.json`, keystores and APKs.
- Use HTTPS. With an `https://` public URL the session cookie is `__Host-` prefixed, Secure, HttpOnly and SameSite=Lax.
- Sessions are stored server-side and the database keeps only a SHA-256 of the cookie, so a copy of the database can't be replayed as a cookie. It does hold refresh tokens, so treat `data/` as sensitive.
- Without a session, only the app shell, `/healthz`, the sign-in routes and `/.well-known/assetlinks.json` respond. Everything under `/api/` and `/android/` returns 401.
- Responses send a strict Content-Security-Policy (`script-src 'self'`), `nosniff`, `Referrer-Policy: same-origin` and `noindex`.
- This is a single-user app: every signed-in user sees and edits the same data. Bind the OIDC application to specific users at your provider and set `LIFEOS_ALLOWED_USERS`.
- The app only reads insights files. Keep provider credentials in the job that writes them, not on the LifeOS server.

## License

MIT. See [LICENSE](LICENSE). The bundled Inter fonts are under the SIL Open Font License 1.1; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
