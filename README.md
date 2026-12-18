# Ruko — رکو

**A Gemini-powered scam-call guardian for Pakistani families.**

**Live demo (Vercel): https://ruko-rose.vercel.app**

Ruko listens to a suspicious call (or plays a scripted demo call), shows the risk level and a one-line Urdu instruction in very large text, speaks the advice aloud, alerts the family on WhatsApp, and prepares an evidence pack with a drafted complaint — in Urdu / Roman Urdu / English, with an offline rules fallback.

> Prototype for a one-day hackathon. Guidance only — not legal or financial advice.

![Home screen](screenshots/01-home.png)

## What it does

| Feature | Where |
| --- | --- |
| Live co-pilot screen: green → amber → red states with big Urdu advice + spoken Urdu audio (system Urdu voice if installed, else Gemini TTS female voice) | Call screen |
| Scam type + tactics tags (urgency, fake authority, fear, secrecy, request for OTP/money) | Call screen |
| Family guardian alert: one tap opens WhatsApp with a prefilled message | “Tell my family” sheet |
| Scripted demo mode: 4 calls (fake bank, fake BISP, relative in trouble, normal friend) | Home screen |
| Real microphone mode: MediaRecorder records standalone 5-second chunks (stop + restart each cycle), each sent as multipart field `audio` → Gemini audio understanding | “Start protection” |
| Offline rules fallback: keyword + UAN-pattern checks run instantly and when Gemini fails/times out within 6 s; rules can never be less cautious than Gemini | `shared/rules.js` |
| “Did you share anything?” checklist (nothing / OTP / money / CNIC) | After-call screen |
| Evidence pack: transcript, tactics, red flags, drafted complaint, copy / share | After-call screen |
| Safe call-back list: SBP, NCCIA 1799, PTA 0800-55055 — each marked **VERIFY BEFORE DEMO** in `shared/helplines.json` | “Call back safely” sheet |
| Voice diagnostic: shows whether a system Urdu TTS voice is installed; if not, the Urdu advice is spoken with the Gemini TTS female voice (`/api/speak`) | “Voice” sheet |

## Quick start

The backend is a single zero-dependency Node.js file (`server.js`, needs Node 18+), so `npm install` has nothing to download. No Node/npm is installed on this laptop, so use Qoder’s bundled Node:

### On this machine (Qoder’s bundled Node)

```bash
cd "C:\Users\USER\Documents\Qoder\2026-12-18\3e25e8f9\ruko"
ELECTRON_RUN_AS_NODE=1 "C:\Users\USER\Documents\Qoder\Qoder.exe" server.js
```

Then open **http://127.0.0.1:3000** in your browser.

### On any machine with Node.js installed

```bash
cd ruko
npm install      # nothing to download — zero dependencies
npm start        # or: node server.js
```

## Add your Gemini API key (needed for live mic + Gemini analysis)

The app runs without a key in **Rules mode** (all four scripted demos work offline). To switch on Gemini:

1. Open **https://aistudio.google.com/apikey** (signed in with your Google account).
2. Click **Create API key** → **Create API key in new project** → copy the key.
3. Open `ruko/.env`, paste the key right after `GEMINI_API_KEY=`, save.
4. Restart the server. The header chip changes to **● Gemini connected** and “Start protection” becomes clickable.

Config lives in `.env` only:

- `GEMINI_API_KEY` — your key (stays on the server; never sent to the browser)
- `GEMINI_MODEL` — default `gemini-3.5-flash-lite`. The older `gemini-2.5-flash` returned HTTP 404 “no longer available to new users” on 2026-12-18 (the API pointed to `gemini-3.5-flash-lite`). If the model list changes again on build day, change this one variable.
- `GEMINI_TTS_MODEL` / `GEMINI_TTS_VOICE` — Gemini TTS model and voice (default `gemini-3.8-flash-tts`, voice `Kore` female); used for the spoken Urdu advice (`POST /api/speak`, no system Urdu voice needed) and by `test/audio-test.js`
- `GEMINI_SPEAK_TIMEOUT_MS` — default `12000`; abort a `/api/speak` Gemini TTS request after this and speak the English line instead
- `GEMINI_TIMEOUT_MS` — default `6000`; after this the rules layer answers and the request is retried once in the background
- `PORT` — default `3000`

## Urdu/Punjabi audio accuracy test (do this first)

Two test scripts are in `test/audio/`: `urdu-bank-scam.txt` (Urdu fake-bank call) and `punjabi-bank-scam.txt` (the same call in Punjabi, Shahmukhi). Once the key is in `.env` and the server is restarted:

```bash
cd "C:\Users\USER\Documents\Qoder\2026-12-18\3e25e8f9\ruko"
ELECTRON_RUN_AS_NODE=1 "C:\Users\USER\Documents\Qoder\Qoder.exe" test/audio-test.js            # both scripts
ELECTRON_RUN_AS_NODE=1 "C:\Users\USER\Documents\Qoder\Qoder.exe" test/audio-test.js punjabi    # only one
```

It generates speech with Gemini TTS (`GEMINI_TTS_MODEL`, default `gemini-3.8-flash-tts`, voice `Kore`), saves `<name>.wav` in `test/audio/`, splits it into ~8-second WAV chunks and sends each one to `POST /api/analyze` as multipart field `audio` (with `context` and `callerNumber`). It prints what Gemini heard, the risk, pattern and advice per chunk, and saves the full JSON to `test/audio/<name>-result.json`.

**Final recordings (Gemini TTS, female voice `Kore`):** `test/audio/urdu-bank-scam.wav` (38.6 s) and `test/audio/punjabi-bank-scam.wav` (29.9 s); Desktop copies are `Ruko-Urdu-Bank-Call.wav` / `Ruko-Punjabi-Bank-Call.wav`. The first `gemini-2.5-flash-preview-tts` run produced Urdu audio but returned finishReason `OTHER` / no audio for Shahmukhi Punjabi; `gemini-3.8-flash-tts` generated both. Stand-in mp3s from the free Google Translate TTS (`urdu-bank-scam.mp3`, `punjabi-bank-scam.mp3`, Urdu voice reading both) are kept for offline use only.

## 3-minute demo runbook

1. Open `http://127.0.0.1:3000`.
2. Tap **Fake bank call** (scripted demo).
   - Second 0: amber — the caller number `111-727-273` looks like a real SBP helpline → “یہ کال جعلی ہے۔ نمبر خود ملائیں۔”
   - ~4 s: red — “STOP — this matches a scam pattern”, tactics tags appear.
   - ~9 s: advice becomes **“او ٹی پی مت بتائیں۔ کال فوری کاٹ دیں۔”** — spoken aloud in Urdu: with a system Urdu voice if one is installed, otherwise with the Gemini TTS female voice (`Kore`) fetched from `/api/speak`; if that fails, the English line is spoken and Urdu stays on screen.
3. Tap **Tell my family** → WhatsApp message preview (scam type, time, number, what was heard) → **Open WhatsApp**.
4. Tap **Call back safely** → official helplines (SBP 111-727-273, NCCIA 1799, PTA 0800-55055).
5. Tap **I’ve ended the call — what next?** → tap **OTP or PIN** → checklist appears.
6. Tap **Create evidence pack** → transcript + drafted complaint → **Copy** / **Share on WhatsApp**.
7. Start a new call → **Normal friend call** → stays green the whole time, pattern shows “No scam pattern (normal call)” (false-positive check).

## Architecture

```
Browser (public/)                              Node server (server.js)              Google Gemini
─────────────────                              ────────────────────────              ─────────────
Mic: MediaRecorder 5 s chunks ───────────────▶ POST /api/analyze  ─────────────────▶ generateContent
  (stop + restart each cycle, → 16 kHz WAV)     multipart: audio / text / context   responseSchema JSON
Scripted demo: transcript chunks ────────────▶  6 s timeout → rules fallback        gemini-3.5-flash-lite
Rules layer (shared/rules.js) runs instantly   POST /api/evidence  ─────────────────▶ complaint draft
and is merged as a risk floor                  POST /api/speak     ─────────────────▶ Gemini TTS audio/wav
                                               GET  /api/health
```

- **Frontend** — `public/index.html`, `public/styles.css`, `public/app.js` (vanilla JS, no build step, responsive).
- **Shared** — `shared/rules.js` (rules engine, works in Node and browser), `shared/taxonomy.json` (scam cues in Urdu / Roman Urdu / English — taxonomy keys are read at runtime, so a new scam type or cue phrase is added here with no code change), `shared/scripts.json` (4 demo calls), `shared/helplines.json`.
- **Backend** — `server.js`: zero-dependency HTTP server; holds `GEMINI_API_KEY`; serves `public/` and `shared/`; calls Gemini with `x-goog-api-key`.
- **Storage** — none. Transcripts and session state live in browser memory only.

### API

| Endpoint | Body | Returns |
| --- | --- | --- |
| `GET /api/health` | — | `{ ok, gemini, model, timeoutMs, rules }` |
| `POST /api/analyze` | `multipart/form-data`: file field `audio` (audio/webm, audio/ogg or audio/wav) and/or `text`, plus `context` (rolling transcript of the last ~30–45 s) and optional `callerNumber`. JSON body with `audio: { mimeType, data }` is also accepted. | `{ ok, source: "gemini-audio" \| "gemini-text" \| "rules" \| "rules-fallback", result }` |
| `POST /api/evidence` | JSON `{ call: { callerNumber, risk, scam_type, tactics, red_flags, transcript, time, shared } }` | `{ ok, source: "gemini" \| "template", text }` |
| `POST /api/speak` | JSON `{ text }` (Urdu advice line, ≤ 300 chars) | `audio/wav` (Gemini TTS, voice `Kore`, cached in server memory per text); `503` if no key, `400` if text is empty, `502` on Gemini TTS error |

### Live-analysis output schema (Gemini structured output)

`transcript_snippet`, `risk` (`low|medium|high`), `scam_type` (taxonomy key, `none` or `unknown`), `tactics` (subset of `urgency, fake_authority, fear, secrecy, request_for_otp, request_for_money`), `red_flags` (≤ 4 short strings), `advice_urdu` (< 12 words, action in the next 10 seconds), `advice_english`, `alert_guardian`, `confidence` (0–1).

Prompt rules follow the project plan: analyze only what is actually said, use `unknown` when unclear, a normal friendly call stays `low` with `scam_type: "none"`, never accuse a named real person/organization (“matches a known scam pattern”), include the last ~45 seconds of transcript as context. Pakistan-specific hint: PTA says UAN helplines (111-XXX-XXX) never make outgoing calls, so an incoming call from a UAN number is likely spoofed.

**Never-less-cautious rule:** every Gemini result is merged with the rules layer for the same transcript. If rules say a higher risk than Gemini (e.g. rules `high`, Gemini `low`), the higher risk, its advice, tactics and guardian alert are shown.

## Deploy on Vercel

The app is deployed as one Node serverless function at **https://ruko-rose.vercel.app** (Vercel account `sumyiabutt`, project `ruko`).

- `api/index.js` exports `server.js` (the same zero-dependency handler used locally; `server.js` only calls `listen()` when run directly).
- `vercel.json` rewrites every path to `/api/index` and bundles `public/**` and `shared/**` with the function (`includeFiles`), with `maxDuration: 30`.
- `GEMINI_API_KEY` is a **Production Secret** in the Vercel project settings (set via CLI stdin; never in the repo or the deployment files).
- `.vercelignore` keeps `.env`, `.env.*`, `screenshots/` and `README.md` out of the upload; `/.env` on the live site returns 404.
- To redeploy after a change (Vercel CLI 65.8.0 is vendored at `..\2026-10-28\f3307ebd\.vercel-cli\vendor\node_modules\vercel`):

```bash
cd ruko
ELECTRON_RUN_AS_NODE=1 "C:\Users\USER\Documents\Qoder\Qoder.exe" ..\2026-10-28\f3307ebd\.vercel-cli\vendor\node_modules\vercel\dist\index.js deploy --prod --yes
```

## Verification status (honest ledger)

**Executed and verified on this machine (2026-12-18)**

- Rules engine run over all four scripted calls:
  - Fake bank (`111-727-273`): chunk 1 `medium` (spoofed UAN), chunk 2 `high` (`fake_bank_wallet`), OTP advice from chunk 3.
  - Fake BISP: chunk 1 `medium`, chunk 2 `high` (`fake_bisp_aid`, fee request).
  - Relative in trouble: chunk 1 `medium`, chunk 2 `high` (`relative_in_trouble`, money request).
  - Normal friend: `low` for every chunk, `scam_type: "none"`, no tactics, no advice shown.
- Server endpoints with the rules layer: multipart `/api/analyze` with `text` + `context`, with `audio` (WAV file in field `audio`) + `context`, `/api/evidence` (template), `/api/health`, static files, path-traversal check.
- **Live Gemini API with a real key** (`gemini-3.5-flash-lite`, 2026-12-18): `/api/health` → `gemini:true`; text `POST /api/analyze` → `source: "gemini-text"`, `risk: high`, `fake_bank_wallet`, OTP advice. `gemini-2.5-flash` returned 404 “no longer available to new users”, so `GEMINI_MODEL` was changed to the API-recommended `gemini-3.5-flash-lite`.
- **Live Gemini evidence draft** — `POST /api/evidence` → `source: "gemini"`, complaint text with caller number, pattern, tactics, shared item and NCCIA 1799 next steps (tested with a JSON call payload; not yet re-run from the browser UI with the live key).
- **Urdu/Punjabi audio accuracy test with a real key** (Gemini TTS `gemini-3.8-flash-tts`, voice `Kore`, 8 s chunks → `POST /api/analyze` multipart `audio`):
  - Urdu (5 chunks): Gemini transcribed the Urdu speech into Roman Urdu correctly; chunk 1 `medium`/`spoofed_uan` (UAN caller number), chunks 2 and 4 `high`/`fake_bank_wallet`; chunk 3 and 5 hit the 6 s timeout → HTTP 502 (`Gemini timed out after 6000 ms`); successful audio calls took 4.1–4.8 s. Earlier run with the 2.5 TTS audio: chunks 1–3 and 5 correct (high from chunk 2), chunk 4 timed out at 6 s.
  - Punjabi Shahmukhi (4 chunks): Gemini transcribed the Punjabi (Roman script) correctly on all 4 chunks; all `high` (`fake_bank_wallet` / `spoofed_uan` at chunk 2); OTP advice; latency 2.5–5.7 s.
  - Caveat: audio requests are slow enough that the 6 s timeout fires occasionally (2 of 9 chunks in the final Urdu run). Rules fallback answers on timeout. For a slow demo network, `GEMINI_TIMEOUT_MS=12000` in `.env` is the one-line knob.
- Gemini code path against a local mock Gemini server: multipart audio forwarded as `inlineData` + `audio/wav` to the configured model's `:generateContent`, multipart text, response sanitizer, 6 s timeout (2 s override) → rules fallback, evidence complaint draft, and the never-less-cautious merge (mock Gemini returned `low`/`none`, UI still showed **High risk** with the rules advice).
- **Spoken Urdu voice via Gemini TTS (`POST /api/speak`)**: an elevated `Get-WindowsCapability -Online -Name 'Language.TextToSpeech*'` check listed 49 TTS language capabilities and **none is Urdu (`ur-PK`)**, so there is no Windows Urdu voice to download/install. Instead the app asks `/api/speak` for the Urdu advice line and plays the returned WAV. Verified with the live key: `200 audio/wav`, 295,280 bytes in 4.35 s for the OTP advice line, cached repeat in 4 ms, a new phrase 247,760 bytes in 4.0 s, empty text → `400 {"ok":false,"error":"Send text"}`. In the browser, the “Voice” sheet shows “Urdu voice (ur): Not installed — using Gemini voice”; the Voice test button fires `/api/speak`; the Fake bank demo reached **High risk** with `/api/speak` calls made and 7 `Audio.play()` calls with no errors; console errors/warnings list empty.
- **Vercel production deployment (https://ruko-rose.vercel.app, 2026-12-18)**: `/api/health` → `gemini:true`, `model: gemini-3.5-flash-lite`, `rules: ready`; `/`, `/styles.css`, `/app.js`, `/shared/rules.js`, `/shared/*.json` → 200; `/.env` → 404. Live `POST /api/analyze` (text) → `source: "gemini-text"`, `risk: high`, `fake_bank_wallet`, OTP advice, confidence 0.98. Live `POST /api/evidence` → `source: "gemini"`. Live `POST /api/speak` → `200 audio/wav` (RIFF, 172,880 bytes, 4.27 s). Browser on the live site: home + 4 demos load, Fake bank demo reaches **High risk** with the big OTP advice; 6 of 12 `/api/speak` calls in that demo returned `audio/wav`, the rest returned `500` because Gemini TTS answered `429 You exceeded your current quota` (free-tier TTS quota/rate limit hit by the burst) — the app fell back to English speech as designed. A client-side cache (`state.speakUrls`) now avoids re-fetching the same Urdu line; the quota itself is an account/billing limit, not a code bug.
- Browser UI driven end-to-end (in-app browser, zero page errors): bank demo turns high with big Urdu advice/tags/red flags/alert banner, friend demo stays green, guardian sheet message + WhatsApp link, helplines sheet (`tel:` links + VERIFY BEFORE DEMO tags), after-call checklist, evidence pack, voice diagnostic. Old screenshots are in `screenshots/` (taken before the community section was removed).

**Not verified (needs your action)**

- **Real microphone capture** — MediaRecorder chunking + 16 kHz WAV conversion + multipart upload is written and the audio request shape was tested with real Gemini using TTS-generated WAV chunks, but recording from a real mic (permission + speakerphone audio) was not exercised here. Test once before the demo.
- **Noisy-audio robustness and live human Urdu/Punjabi speech** — the accuracy test used Gemini TTS speech; background noise, phone-line compression and dialects are untested.
- **Browser UI with the live key** — the bank demo (HIGH, OTP advice from Gemini, evidence pack drafted by Gemini) and the friend demo (LOW) were run in the browser with the live key and zero console errors; the spoken Urdu playback path was exercised but not heard (see Urdu speech synthesis above).
- **Urdu speech synthesis** — Windows reports 3 voices and no Urdu (`ur`) voice, and there is no `ur-PK` TTS capability to install, so Ruko speaks the Urdu advice with the Gemini TTS voice (`Kore`, female) via `/api/speak` (needs the key and uses Gemini TTS quota). The browser tests confirmed WAV responses and `Audio.play()` calls without errors, but the audio was **not listened to** on real speakers — check it once on the demo laptop. **Quota caveat:** the free-tier TTS quota returned `429` after a burst of calls during the live browser demo; when that happens the app speaks the English line with the system voice and keeps the Urdu on screen. Without a key it does the same.
- **WhatsApp send** — the button opens `wa.me` with the message prefilled; nothing was actually sent.
- **Helpline numbers** — checked against public sources on 2026-12-18 (SBP `(021) 111-727-273`, NCCIA `1799` / `complaint.nccia.gov.pk`, PTA `0800-55055` / `complaint.pta.gov.pk`). **Re-verify before the demo.**
- **Key hygiene** — the key was pasted once in chat before being placed in `.env`; rotate it at `aistudio.google.com/apikey` (delete + create new) when convenient, and keep the new one only in `.env`.

## Stack note (deviation from the written spec)

The spec asked for Express + the official `@google/genai` SDK + `multer`. This laptop has **no Node.js and no npm**, so packages cannot be installed. Ruko therefore runs on the same API contract using Qoder’s bundled Node with a zero-dependency HTTP server and direct calls to the same Gemini `generateContent` REST endpoint (`x-goog-api-key`, `responseSchema`, `systemInstruction`). The frontend uses the browser-native `MediaRecorder` and sends `multipart/form-data` with the field `audio`, as specified. Everything is otherwise kept to the must-haves and should-haves.

## Safety, privacy and limits

- No API key reaches the browser; it is read from `.env` on the server and sent to Gemini in the `x-goog-api-key` header.
- No call recording is saved, no accounts, no database. Transcripts live in browser memory for the session only; audio chunks are processed and discarded.
- On-screen note (home screen): Ruko gives guidance, not legal or financial advice; AI output is a warning to the user and never an automatic action; in this prototype audio goes to Gemini in the cloud; call 1122 or the police if in danger.
- Ruko never blocks or acts on a call automatically.
- Helpline sheet note: for banks and wallets use the number printed on your card or in the official app.
- Listening to calls via speakerphone is a user-initiated prototype demo; OS/carrier integration and consent rules are not implemented and would need legal review.

## Files

```
ruko/
├── server.js              zero-dependency Node backend + Gemini client (local server + Vercel handler)
├── api/index.js           Vercel serverless entry (exports server.js)
├── vercel.json            Vercel rewrites + function bundle settings
├── .vercelignore          keeps .env and non-runtime files out of the upload
├── package.json           npm start → node server.js
├── .env                   your key + model + timeout (gitignored)
├── .env.example           template
├── shared/
│   ├── rules.js           rules engine (Node + browser)
│   ├── taxonomy.json      scam types, tactics and cue phrases (Urdu/Roman/English)
│   ├── scripts.json       4 scripted demo calls
│   └── helplines.json     official helplines
├── public/
│   ├── index.html         app shell (Home / Call / After + sheets)
│   ├── styles.css         responsive dark UI, green/amber/red risk states
│   └── app.js             UI logic, demo player, MediaRecorder mic chunks, TTS (system + Gemini voice)
├── screenshots/           captured UI screenshots (home, high-risk call, guardian, after-call, low-risk call)
└── README.md
```
