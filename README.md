# Mon Français

French practice app for several users. Each user has their own account and their own saved progress. New accounts can only be created with an invite code.

- `public/index.html` – the app (served only to logged-in users)
- `public/login.html` – login / registration page
- `server.js` – zero-dependency Node server
- `store.js` – file-based storage shared by the server and the CLI
- `stories.js` – stories written by a language model (optional, see "Történetek")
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
- **Mai ismétlés** (📅 on the home page, `#mai`): today's conjugation reviews. Every verb + tense a user has drilled gets its own schedule (SM-2: next due date, interval, ease factor), saved with their progress in `S.prog['c|<verb>|<tense>']`. The drill grades itself: all forms right = good (interval grows: 1, 6, then × ease days), accents only = pass but the item gets harder (ease − 0.14, floor 1.3), any wrong form = back to 1 day. The list shows what is due by midnight, most overdue first, at most 20 reviews a day; the rest waits for tomorrow. Only a review of a due item moves the schedule and uses one of the 20 daily slots: extra practice of an item that is not yet due (for example in the normal Ragozás drill) does not stretch its interval, except that a wrong answer sends it back to 1 day. A newly drilled item starts its schedule without using a slot. A mistake repeated later in the same round does not move the schedule again. Items whose verb can no longer be conjugated are left out before the cap, so they never take a slot. Records from before this feature (box numbers) carry over on their next review. The code sits between the `/*SRS*/` markers; `scripts/srs-test.js` (part of `make test`) checks it against a fixed date.
- **Voices**: by default the browser's own voices are used. Settings lets you filter by accent (France / Canada / Belgium / Switzerland) and by female or male voice. The gender is guessed from the voice name. Which voices exist depends on the device: Edge and iPhone have many, desktop Chrome often only one. The chosen accent and gender are saved, so another device picks something similar. A voice switcher (🗣️) sits in the header on every page. It lists every French voice the device and the server offer, grouped by accent.
- **Felolvasó** (📢 on the home page): paste or type any French text (up to 5000 characters) and it is read aloud sentence by sentence with the chosen voice, the current sentence highlighted. 🐢 reads it slowly, tapping a sentence replays just that one. The text is kept for the browser session. Long text is split into sentences (≤ 250 characters) because server voices take at most 300 characters per request.
- **Számok** (🔢 on the home page): 0–100, the hundreds, thousands, million and milliard, mixed numbers and years, and ordinals up to 20e. Tap a number to hear it, or practise the chosen groups in three ways: hear → type digits, see digits → write French (both the traditional and the 1990 all-hyphen spelling are accepted), hear → pick from four. Server voices play at once, see "Pregenerated number audio".
- **Külső anyagok** (🌍 on the home page): curated external French-learning sites in two tabs, for children and for 14+ learners (authentic media, teen topics, B1/B2 practice), each with a Hungarian description and age/level label, plus a suggested routine. Links open in a new window. The list lives in `RESOURCES` in `public/index.html`.
- **Memory hooks** (Settings → 🧠 Memóriakapcsok, off by default): built-in Hungarian hooks for each tense and for the common irregular verbs. Each user can rewrite any of them (✏️). Their own versions are saved with their progress.

### Server voices (optional)

The server can proxy the TTS service ([airobotika/tts](https://github.com/airobotika/tts), `https://tts.airobotika.com`), which sounds the same on every device. A user gets it either with their own token (Settings → 🖥️ Szerver hangok, or `make tts NAME=anna TOKEN=…`) or, when the admin switches it on, with the shared token in the `TTS_TOKEN` env var (`make tts NAME=anna ON=1`, `ON=0` to turn it off again, `CLEAR=1` to remove a user's own token).

- Env: `TTS_URL` (default `https://tts.airobotika.com`), `TTS_TOKEN` (optional, shared) and `TTS_CACHE_MAX_MB` (default 512, see "Audio cache").
- Tokens are stored in the account file only. They never reach the browser and aren't part of the saved state or the backups.
- `GET /api/tts?text=&voice=&rate=` returns the audio (WAV or MP3, whatever the service makes). The server keeps every clip in its audio cache (below) and the browser keeps it for 30 days. Only clips that really have to be made count towards the limit of 600 per user per 10 minutes. `make users` shows who has TTS access.
- Every French voice of the service is offered, whichever engine makes it: the Piper voices (fast) and the OmniVoice voices (more expressive; the first sentence after a pause can take about 20 seconds while the model loads). Canadian French exists only as a browser voice.
- Play buttons: every conjugation form and table row, every tongue twister (Felolvasó page), every Külső anyagok item (🔊 speaks the resource's name the French way; the descriptions are Hungarian and are not read), plus the free-text Felolvasó.

### Audio cache

Each clip is made **once** by the TTS service and stored on the data volume. Replaying it never calls the service again, so a replay costs nothing and works during a TTS outage.

- Where: `/data/tts-cache/<sha256>.<mp3|wav>`. The key is voice + speed (two decimals) + text, so the same sentence at another speed or in another voice is its own clip. The cache is shared by all users. Each request still checks that the user has TTS access.
- Size cap: `TTS_CACHE_MAX_MB` (default `512`, `0` = no cap). A value that isn't a plain number (e.g. `512MB`, `-1`) keeps 512 MB and logs a warning at start, so a typo never removes the cap. The app logs `TTS cache: N clips, X MB, cap 512 MB` at start.
- If a clip can't be written (disk full, permissions), it is still played; it just isn't kept, and the log says so.
- What gets removed: when a new clip pushes the cache over the cap, the least recently played clips are deleted until it is at 90% of the cap. A clip's file time is updated every time it is played, so this order survives restarts. A deleted clip is simply made again the next time someone plays it.
- Expected size: the site has about 4,900 distinct things to say per voice and speed (4,104 conjugation forms, 526 base-dictionary words, 239 tongue twisters, 30 resource names). A short clip is about 26 KB of MP3 (measured on the live service in MONFR-9), so playing *everything* in one voice at normal and slow speed comes to roughly 250 MB. That fits under the default cap, so in practice nothing is ever removed. The 4 family users play only a small part of it.
- Cost: none. The clips sit on the existing volume, and the TTS service is called less than before.
- Safe to delete: `rm -rf /data/tts-cache` (or just part of it) loses nothing but time. Clips are made again on demand. Leave it out of backups (`tar --exclude=./tts-cache`); it is a cache, not data.
- When the TTS service is down: cached clips still play. For a new clip the browser voice reads it instead, the button gets an amber ↻ mark ("tap again to retry"), and the page keeps working. The next tap tries the server voice again, and the mark goes away once it plays.

### Pregenerated number audio

The numbers are not made on demand: `public/audio/numbers/<voice>/<key>.mp3` holds every number of `public/numbers.js` in every French voice of the TTS service (Piper and OmniVoice), plus the sentence that is heard when a voice is picked. They ship with the app, so they play without calling the TTS service, even when it is down.

- The clips are recorded at normal speed. The user's speed setting and 🐢 change the playback speed (not the pitch), so one clip serves every speed.
- Any page that says one of these numbers in a server voice uses the clip. A voice missing from `manifest.js` works as before, through `/api/tts`.
- Run `make numbers-audio` after changing `public/numbers.js` or when the TTS service gets a new French voice, then commit the files. It makes only the missing clips and needs `ffmpeg`, which brings every clip to the same volume. On niko set `TTS_URL` to the service's LAN address (no token needed); elsewhere set `TTS_TOKEN`.
- A clip that sounds wrong: `node scripts/gen-numbers-audio.js --retake=<folder>/<key>:<1-8>` (e.g. `omni-fr-man/72:2`) records it again with other punctuation or at a slower pace. Listen, and try another number if needed. The choice is kept in `scripts/numbers-retakes.json`, so remaking the clip later gives the same take.
- If a voice changes in the TTS service itself, delete its folder and run `make numbers-audio` again.

## Történetek: stories written by a language model (optional)

The 📖 Történetek module trains reading in context. The server asks a model on our Ollama server (`https://ollama.airobotika.com`, on niko) for a short French story built from the user's active word lists plus a few words they don't have yet. The user:

1. reads the story (new words are underlined, no meaning shown; ▶ / 🐢 reads it aloud, tapping a sentence replays it),
2. guesses each new word from its sentence (4 Hungarian meanings), then sees the word, its meaning and the clue in the text,
3. answers 5 questions in French (4 answers each, 🇭🇺 Fordítás on request), each followed by a Hungarian explanation and the sentence that proves it,
4. gets the score, the Hungarian translation, and can add the new words to their own list "Történetek szavai", so the other exercises and later stories use them.

Each answer counts towards the daily streak. Story answers don't change the repetition schedule of any word.

**Turning it on**

1. Set `OLLAMA_API_KEY` for the app (in Coolify: the app's Environment Variables) to the Ollama server's key and redeploy. At start the log says `Stories: niko38:latest, 5 per user per day`, or `Stories: off (OLLAMA_API_KEY is not set)`.
2. `make stories NAME=anna ON=1` (`ON=0` turns it off; without `ON` it only shows the setting). Only these users get the tile. `make users` has a `stories` column.

| Env var | Default | |
|---|---|---|
| `OLLAMA_API_KEY` | none | The Ollama server's key, sent as a bearer token. Without it nobody can start a story; stories already written can still be read. |
| `OLLAMA_URL` | `https://ollama.airobotika.com` | Another Ollama server. One without a key works too. |
| `STORY_MODEL` | `niko38:latest` | Any model on that server. See "Which model" below before changing it. |
| `STORY_DAILY_LIMIT` | `5` | New stories per user per day (the server's clock). `0` stops new stories. A value that isn't a whole number keeps 5 and logs a warning. |

**What the model gets:** the level, the length, the optional topic, up to 20 words to practise with their Hungarian meaning, and the French side of the active word lists, so it knows which words are new. The username and the progress are not sent. With a local model nothing leaves our own server; the `:cloud` models of Ollama run at Ollama.

**Which model:** tested on 2027-01-01 with this prompt. `niko38:latest` (Qwen 3.8 27B) wrote the best French and Hungarian of the local models. `qwen3.6:27b` is usable but slower. Don't use `gemma4` (it translated "singe", monkey, with an ethnic name throughout), `gpt-oss:20b` (new words with wrong meanings) or `ornith-1.5:35b` (too short, clues in French). The Hungarian is not perfect with any of them, so read a few stories after changing the model.

**How it works**

- `stories.js` holds the prompt, the output schema, the call, the checks and the storage. It calls Ollama's `POST /api/chat` with a JSON schema and reads the reply as a stream, because Cloudflare gives up on an answer that takes 100 seconds to begin.
- Writing takes about 1–2 minutes, 10–15 minutes when another job holds niko's GPU 0 (measured: 6 instead of about 95 tokens per second), so `POST /api/stories` only starts it (`202` with the id) and the page asks every 3 seconds. The user can leave and come back. One story at a time per user.
- The server checks every story before saving it: a new word must really be in the text and must not be in the user's lists (such a word is dropped; at least 3 must remain), and there must be 5 questions with 4 different answers. A story that fails or is cut short is asked for again, up to 3 times in all.
- Errors: when the server is busy, restarting or can't be reached, the request is tried up to 5 times over about 2 minutes. A failed story is listed with its reason and its daily slot is given back. So is one that was being written when the app restarted.
- The stories need niko: when it is off, or another job holds its GPU, they fail or take much longer (see above). Nothing else in the app depends on it.
- Storage: `/data/users/<user>/stories/<id>.json`, the newest 50 per user. They are outside `state.json`, so the daily backups don't grow. Only the scores are in the saved state (`stories`). `make delete-user NAME=… PURGE=1` removes them with the rest of the user's data.
- API, all for logged-in users with stories turned on: `GET /api/stories` (list and today's numbers), `POST /api/stories` (start one), `GET /api/stories/item?id=` (one story), `POST /api/stories/delete`.
- Stories need a connection; they don't work offline.

## Admin commands

```
make help                              list everything
make invite NOTE="Anna" [DAYS=14]      single-use invite code + link (DAYS=0: never expires)
make invites                           list invites and who used them
make revoke-invite CODE=ABCD...
make users                             users, last save, word count, who has server voices and stories
make create-user NAME=anna [PASS=...]  create an account without an invite
make passwd NAME=anna [PASS=...]       reset password (random if omitted); logs them out
make logout NAME=anna                  log out on all devices
make delete-user NAME=anna [PURGE=1]   delete account (data kept unless PURGE=1)
make import-legacy NAME=anna [FORCE=1] give the old single-user data to an account
make tts NAME=anna ON=1|0             server voices with the shared TTS_TOKEN (TOKEN=… own token, CLEAR=1 removes it)
make stories NAME=anna ON=1|0         stories written by a model on our Ollama server (needs OLLAMA_API_KEY, see "Történetek")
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
6. Optional: for the stories module set `OLLAMA_API_KEY`, redeploy and run `make stories NAME=… ON=1` (see "Történetek").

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
/data/users/<user>/stories/<id>.json             stories written for the user, newest 50 (see "Történetek")
/data/users/<user>/story-quota.json              how many stories the user asked for today
/data/tts-cache/<sha256>.mp3|wav                 spoken audio cache, disposable (see "Audio cache")
```

The volume survives redeploys, rebuilds and restarts. Never choose "delete volumes" when removing the resource.
If you use the **Dockerfile** build pack instead, add a Persistent Storage entry for `/data`.
For off-server safety, enable Coolify backups or copy `/data` elsewhere now and then.
Users can also download their own backup from Settings → "Mentés letöltése".

## Phone app and offline use

The site installs as an app from the browser menu ("Add to Home Screen" / "Install app"): `public/manifest.webmanifest` and the icons in `public/`.
`public/sw.js` (the service worker, served by `server.js` with the version filled in) lets it open without a network:

- The app page (`/`) is loaded from the network first; the last good copy is kept and shown when offline or after 4 s of weak signal.
  Lists, progress and the base dictionary already live in the browser, so practice works offline; saving to the server resumes when the network is back.
- `/api/*` is never cached by the worker. Logging out (or an expired session) deletes the cached page, so a shared phone never shows the last user's page.
- Every release changes `sw.js`, so phones pick up the new version on their next online visit.

`node scripts/pwa-test.js` checks the manifest, the icons and the worker's offline rules without a browser.

## Versioning

The version lives in `package.json` and is shown at the bottom of every page (and in `/health`).
Don't edit it by hand; the **Version bump** GitHub Action does it in two steps, because `main` only accepts pull requests:

1. After every merge to `main` it opens (or updates) one pull request, `Release vX.Y.Z [skip bump]`.
2. When you merge that pull request, it tags `main` as `vX.Y.Z`.

Several merges before the release PR is merged make one release. It is a patch release unless one of the merged
PR titles has `#minor` or `#major`. `[skip bump]` in a PR title skips step 1 for that merge.
Keep `[skip bump]` in the release PR's merge message (it is there by default): it is what starts step 2.

The action needs one repo setting: Settings → Actions → General → Workflow permissions →
"Allow GitHub Actions to create and approve pull requests".

The app shows the new version only after a deploy that includes the merged release PR.

## Development

```
make run     # http://localhost:3000, data in ./data
make dev     # same, restarts on changes
make numbers-audio  # missing clips of the numbers module (needs the TTS service)
make test    # numbers test + stories test + conjugation engine test + spaced-repetition test + PWA test + TTS cache test + end-to-end smoke test (throwaway data dirs)
make up / make down / make logs   # docker compose
```

## License

Copyright (C) 2026 A.I. Robotika Kft.

Mon Français is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. See [LICENSE](LICENSE).

If you run a modified version as a network service, the AGPL requires you to offer its source code to your users. The footer's "Forráskód" link does this for this repository; point it at your own fork if you change the code.
