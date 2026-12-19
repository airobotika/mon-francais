# Mon Français

French practice app for several users. Each user has their own account and their own saved progress. New accounts can only be created with an invite code.

- `public/index.html` – the app (served only to logged-in users)
- `public/login.html` – login / registration page
- `server.js` – zero-dependency Node server
- `store.js` – file-based storage shared by the server and the CLI
- `cli.js` – admin CLI, run through `make`
- `dictionary/base.csv` – shared base dictionary, available to every user

## Invites from the app

Logged-in users can invite up to **3** people from Settings → "💌 Meghívók". Each invite is a single-use link that expires after 14 days. On phones it opens the share sheet; elsewhere the link is copied to the clipboard.

- Used invites and open invites count toward the limit. Expired invites, and open invites the user deletes, don't count, so the slot comes back. A used invite can't be deleted.
- People who were invited can invite others too, each with their own limit of 3.
- To change the limit, set the env var `USER_INVITE_LIMIT`. `0` turns off invites from the app; `make invite` from the admin CLI is never limited.
- `make invites` shows who created each invite in the `by` column (`admin` = CLI).

## Base dictionary

`dictionary/base.csv` is a word list every user gets automatically ("📘 Alapszótár" in the app). It uses the same format as the in-app CSV import: `francia;magyar;tipus;megjegyzes;lecke`. Each value in the `lecke` column becomes a separate lesson.

- It isn't stored in users' data. The server reads the file on every request, so edits show up on the next page load without a restart or redeploy of user data.
- Users can switch lessons on and off but can't edit them. Progress is tracked per word, the same as for their own lists. If a user's own list has the same word, that word's progress is shared.
- Alternatives are separated with ` / ` or `|` (e.g. `content / contente`). Nouns carry their article, so the "article required" setting can teach gender.

The file was built by hand from the class notes and dictionaries in `initial-dictionary-data/` (that folder is not committed). Lesson names and IDs come from the `lecke` text, so renaming a lesson turns it back on for anyone who had switched it off.

## Conjugation tables, voices, memory hooks

- **Ragozás → Ragozó szótár** shows a verb in 12 tenses, grouped by mood: Indicatif (présent, passé composé, imparfait, plus-que-parfait, passé simple, futur proche, futur simple, futur antérieur), Conditionnel (présent, passé), Subjonctif présent, and Impératif. Tap a row to hear it, or press **▶ Mind** to hear the whole tense in order. The drill can practise every tense too.
- The conjugation engine lives between the `/*ENGINE*/` markers in `public/index.html`. `scripts/conj-test.js` (part of `make test`) runs it in Node and checks known forms.
- **Voices**: by default the browser's own voices are used. Settings lets you filter by accent (France / Canada / Belgium / Switzerland) and by female or male voice. The gender is guessed from the voice name. Which voices exist depends on the device: Edge and iPhone have many, desktop Chrome often only one. The chosen accent and gender are saved, so another device picks something similar. A voice switcher (🗣️) sits in the header on every page. It lists every French voice the device and the server offer, grouped by accent.
- **Felolvasó** (📢 on the home page): paste or type any French text (up to 5000 characters) and it is read aloud sentence by sentence with the chosen voice, the current sentence highlighted. 🐢 reads it slowly, tapping a sentence replays just that one. The text is kept for the browser session. Long text is split into sentences (≤ 250 characters) because server voices take at most 300 characters per request.
- **Külső anyagok** (🌍 on the home page): curated external French-learning sites in two tabs, for children and for 14+ learners (authentic media, teen topics, B1/B2 practice), each with a Hungarian description and age/level label, plus a suggested routine. Links open in a new window. The list lives in `RESOURCES` in `public/index.html`.
- **Memory hooks** (Settings → 🧠 Memóriakapcsok, off by default): built-in Hungarian hooks for each tense and for the common irregular verbs. Each user can rewrite any of them (✏️). Their own versions are saved with their progress.

### Server voices (optional)

The server can proxy the TTS service ([airobotika/tts](https://github.com/airobotika/tts), `https://tts.airobotika.com`), which sounds the same on every device. A user gets it either with their own token (Settings → 🖥️ Szerver hangok, or `make tts NAME=anna TOKEN=…`) or, when the admin switches it on, with the shared token in the `TTS_TOKEN` env var (`make tts NAME=anna ON=1`, `ON=0` to turn it off again, `CLEAR=1` to remove a user's own token).

- Env: `TTS_URL` (default `https://tts.airobotika.com`) and `TTS_TOKEN` (optional, shared).
- Tokens are stored in the account file only. They never reach the browser and aren't part of the saved state or the backups.
- `GET /api/tts?text=&voice=&rate=` returns WAV audio that the browser caches for 30 days, with a limit of 600 requests per user per 10 minutes. `make users` shows who has TTS access.
- Every French voice of the service is offered, whichever engine makes it: the Piper voices (fast) and the OmniVoice voices (more expressive; the first sentence after a pause can take about 20 seconds while the model loads). Canadian French exists only as a browser voice.

## Admin commands

```
make help                              list everything
make invite NOTE="Anna" [DAYS=14]      single-use invite code + link (DAYS=0: never expires)
make invites                           list invites and who used them
make revoke-invite CODE=ABCD...
make users                             users, last save, word count
make create-user NAME=anna [PASS=...]  create an account without an invite
make passwd NAME=anna [PASS=...]       reset password (random if omitted); logs them out
make logout NAME=anna                  log out on all devices
make delete-user NAME=anna [PURGE=1]   delete account (data kept unless PURGE=1)
make import-legacy NAME=anna [FORCE=1] give the old single-user data to an account
make tts NAME=anna ON=1|0             server voices with the shared TTS_TOKEN (TOKEN=… own token, CLEAR=1 removes it)
```

Where the command runs:

| You are…                                  | Run                                   |
|-------------------------------------------|---------------------------------------|
| in Coolify's **Terminal** for the app     | `make invite NOTE=Anna`               |
| on the Coolify host via SSH               | `make invite NOTE=Anna CONTAINER=<container-name>` (find it with `docker ps`) |
| local, with `docker compose up`           | `make invite NOTE=Anna COMPOSE=1`     |
| local, with `make run`                    | `make invite NOTE=Anna`               |

User names are passed as `NAME=`, not `USER=`, because `USER` is already your shell's login name.

## Deploy on Coolify

1. Push this folder to a Git repo.
2. In Coolify: **New Resource → Application → your repo**, build pack **Docker Compose**.
3. Set the domain for the `app` service (port 3000), e.g. `https://francia.example.com:3000`.
4. Optional: set the env var `PUBLIC_URL=https://francia.example.com` so `make invite` prints full links.
5. Deploy, open the app's **Terminal** in Coolify and run `make invite NOTE="…"`. Send the link.

### Upgrading from the single-user version

The old server data (`/data/state.json`) is still in the volume. Register the original user's account with an invite, then run `make import-legacy NAME=<username>`.
If that user's browser still has the old local copy, it is also moved into their account the first time she logs in on that device.

## Data & persistence

Everything is stored in the named volume `mon-francais-data`, mounted at `/data`:

```
/data/accounts/<user>.json                       login (scrypt-hashed password)
/data/invites/<CODE>.json                        invites
/data/sessions/…                                 logins (1 year, extended on use)
/data/users/<user>/state.json                    current progress
/data/users/<user>/backups/state-YYYY-MM-DD.json one snapshot per day, kept forever
```

The volume survives redeploys, rebuilds and restarts. Never choose "delete volumes" when removing the resource.
If you use the **Dockerfile** build pack instead, add a Persistent Storage entry for `/data`.
Off-server backup, retention, failure alerting and restore are automatic and documented in [Operations](#operations-backup-and-restore) below (MONFR-7).
Users can also download their own backup from Settings → "Mentés letöltése".

## Operations: backup and restore

monfrancais.hu runs as the Coolify app `mon-francais` on the server **neuro**. All user data lives in the Docker volume `kfy12vc4abtwfhxa4r4f5otv_mon-francais-data`. The app's own daily snapshots sit inside that same volume, so losing the volume or the disk would lose everything. MONFR-7 adds an off-server nightly backup and a proven restore.

### Nightly backup

- Job: `/home/csiszi/bin/monfrancais-backup.sh` on the server **niko**, run by cron every night at 04:50 (Budapest). The same script is kept in this repo at `scripts/monfrancais-backup.sh`; the niko copy is the live one. Change both together.
- How it works: a throwaway `alpine` container mounts the volume read-only on neuro and tars it over ssh to `niko:/mnt/backup/monfrancais/monfrancais-<UTC-timestamp>.tar`. The app keeps running during the copy. The directory is mode 700 on purpose: the archives hold password hashes, session tokens and user data.
- Integrity: the script lists the tar and compares its file count with the volume's, counted right after the copy. A mismatch fails the run. The disposable TTS audio cache (`/data/tts-cache`, MONFR-14) is excluded from both the archive and the count: it is regenerable and clips written mid-copy would otherwise break the count.
- Retention: archives older than 14 days are deleted every night.
- Failures are never silent: a failed run, an empty volume or a newest archive older than 36 hours sends a message to the Discord channel `#general`. The run log is `/mnt/backup/logs/monfrancais-backup.log` on niko.
- The backup is independent of the restic off-site repo on neuro; it does not touch it.

### Restore

To verify or restore from the newest archive (both live on niko):

1. Copy it to neuro: `scp /mnt/backup/monfrancais/monfrancais-<stamp>.tar neuro:/tmp/`
2. Extract to a scratch dir: `mkdir -p /tmp/monfr-restore && tar xf /tmp/monfrancais-<stamp>.tar -C /tmp/monfr-restore`
3. Start a throwaway container from the same image the live app uses (see `docker ps` on neuro; the image is `kfy12vc4abtwfhxa4r4f5otv_app:<sha>`), with the scratch dir at `/data`:
   `docker run -d --name monfr-restore -p 127.0.0.1:3999:3000 -v /tmp/monfr-restore:/data -e DATA_DIR=/data <image>`
4. Health: `curl http://127.0.0.1:3999/health` must return `{"ok":true,...}` with HTTP 200.
5. Login: restored accounts keep their original scrypt hashes, so every known user's password works as before. Without knowing a user's password, create a test account in the container and log in with it:
   `docker exec -e DATA_DIR=/data monfr-restore node cli.js create-user restore-check <password>` then `POST /api/login` with that username/password; expect HTTP 200 and a session cookie.
6. Clean up when done: `docker rm -f monfr-restore && rm -rf /tmp/monfr-restore /tmp/monfrancais-<stamp>.tar`. The scratch copy holds real user data, so delete it.

To restore the live volume itself: stop the app, replace the volume's contents from a verified archive, start the app. Always run the throwaway drill first; never overwrite the live volume from an unverified archive.

### Restore drill, 2026-12-18

Run against `monfrancais-20261218-035001.tar` (7,877,120 bytes), the newest archive at drill time:

- `/health` returned HTTP 200, `{"ok":true,"version":"1.1.16"}`.
- All four account files and all four user state files were restored byte-identical (sha256 matched against the live volume).
- A test account created inside the restored container logged in: `/api/login` HTTP 200, `/api/me` with the session cookie HTTP 200. A wrong-password control returned HTTP 401.
- An earlier drill (archive `monfrancais-20261217-173446.tar`) also registered a new user with a restored, unused invite code, proving the invite flow works from backup data.

## Versioning

The version lives in `package.json` and is shown at the bottom of every page (and in `/health`).
It is bumped automatically: on every push to `main` (every merged PR) the **Version bump** GitHub Action
bumps the patch version, commits `Release vX.Y.Z` and tags it. Put `#minor` or `#major` in the PR title
for a bigger bump, or `[skip bump]` in the commit message to skip it. Don't edit the version by hand.

Coolify may deploy twice per merge (the merge commit, then the release commit); the second one carries the new version.

## Development

```
make run     # http://localhost:3000, data in ./data
make dev     # same, restarts on changes
make test    # conjugation engine test + end-to-end smoke test (throwaway data dir)
make up / make down / make logs   # docker compose
```

## License

Copyright (C) 2026 A.I. Robotika Kft.

Mon Français is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

If you run a modified version as a network service, the AGPL requires you to offer its source code to your users. The footer's "Forráskód" link does this for this repository; point it at your own fork if you change the code.
