'use strict';

// Urdu / Punjabi audio accuracy test:
//   1. Reads test/audio/<name>.txt (urdu-bank-scam / punjabi-bank-scam)
//   2. Generates speech audio with Gemini TTS (needs GEMINI_API_KEY in .env)
//   3. Splits it into ~8 s WAV chunks and sends each to the running server's /api/analyze
//   4. Prints what Gemini heard, the risk, pattern and advice
//
// Run:  ELECTRON_RUN_AS_NODE=1 "C:/Users/USER/Documents/Qoder/Qoder.exe" test/audio-test.js [urdu|punjabi]

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const AUDIO_DIR = path.join(__dirname, 'audio');

function loadEnvFile() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(m[1] in process.env)) process.env[m[1]] = v;
  }
}
loadEnvFile();

const KEY = (process.env.GEMINI_API_KEY || '').trim();
const API_BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
const TTS_MODEL = (process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts').trim();
const VOICE = (process.env.GEMINI_TTS_VOICE || 'Kore').trim();
const SERVER = 'http://127.0.0.1:' + (process.env.PORT || 3000);
const CALLER = '111-727-273';
const SEGMENT_SECONDS = 8;
const SCRIPTS = ['urdu-bank-scam', 'punjabi-bank-scam'];

function wavWrap(pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function splitWav(wav, seconds) {
  const rate = wav.readUInt32LE(24);
  const pcm = wav.slice(44);
  const segBytes = rate * 2 * seconds;
  const out = [];
  for (let off = 0; off < pcm.length; off += segBytes) {
    out.push(wavWrap(pcm.slice(off, Math.min(pcm.length, off + segBytes)), rate));
  }
  return out;
}

async function makeSpeech(text) {
  const url = API_BASE + '/v1beta/models/' + encodeURIComponent(TTS_MODEL) + ':generateContent';
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } } }
      }
    })
  });
  const raw = await res.text();
  if (!res.ok) throw new Error('TTS HTTP ' + res.status + ': ' + raw.slice(0, 300));
  const data = JSON.parse(raw);
  const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
  const inline = parts.map((p) => p.inlineData).find(Boolean);
  if (!inline || !inline.data) throw new Error('TTS returned no audio: ' + raw.slice(0, 300));
  const mime = String(inline.mimeType || '');
  const buf = Buffer.from(inline.data, 'base64');
  if (/wav/i.test(mime) && buf.slice(0, 4).toString() === 'RIFF') return buf;
  const rateMatch = mime.match(/rate=(\d+)/);
  return wavWrap(buf, rateMatch ? Number(rateMatch[1]) : 24000);
}

async function analyzeChunk(wavBuf, index, context) {
  const fd = new FormData();
  fd.append('audio', new Blob([wavBuf], { type: 'audio/wav' }), 'chunk-' + (index + 1) + '.wav');
  fd.append('context', context);
  fd.append('callerNumber', CALLER);
  const t0 = Date.now();
  const res = await fetch(SERVER + '/api/analyze', { method: 'POST', body: fd });
  const data = await res.json();
  return { ms: Date.now() - t0, status: res.status, data };
}

async function runOne(name, model) {
  const script = fs.readFileSync(path.join(AUDIO_DIR, name + '.txt'), 'utf8').trim();
  console.log('\n===== ' + name + ' =====');
  console.log('1) Generating speech with ' + TTS_MODEL + ' (voice ' + VOICE + ')…');
  const wav = await makeSpeech(script);
  const wavPath = path.join(AUDIO_DIR, name + '.wav');
  fs.writeFileSync(wavPath, wav);
  console.log('   Saved ' + wavPath + ' (' + Math.round(wav.length / 1024) + ' KB, ' + (wav.readUInt32LE(40) / 2 / wav.readUInt32LE(24)).toFixed(1) + ' s)');

  const chunks = splitWav(wav, SEGMENT_SECONDS);
  console.log('2) Sending ' + chunks.length + ' chunks of ~' + SEGMENT_SECONDS + ' s to ' + SERVER + '/api/analyze…');
  let context = '';
  const log = [];
  for (let i = 0; i < chunks.length; i++) {
    const r = await analyzeChunk(chunks[i], i, context);
    const d = r.data || {};
    const ok = d.ok && d.result;
    console.log('   chunk ' + (i + 1) + ': HTTP ' + r.status + ' ' + r.ms + ' ms' + (ok ? ' | source=' + d.source + ' risk=' + d.result.risk + ' type=' + d.result.scam_type : ' | error=' + (d.error || 'unknown')));
    if (ok) {
      console.log('     heard: ' + d.result.transcript_snippet);
      console.log('     urdu : ' + d.result.advice_urdu);
      console.log('     en   : ' + d.result.advice_english);
      if (d.source === 'gemini-audio' || d.source === 'gemini-text') context = (context + ' ' + d.result.transcript_snippet).trim().slice(-1200);
    }
    log.push({ chunk: i + 1, ms: r.ms, status: r.status, data: d });
  }
  const jsonPath = path.join(AUDIO_DIR, name + '-result.json');
  fs.writeFileSync(jsonPath, JSON.stringify({ model, ttsModel: TTS_MODEL, voice: VOICE, script, chunks: log }, null, 2));
  console.log('3) Full result saved to ' + jsonPath);
}

async function main() {
  const only = process.argv[2];
  const names = SCRIPTS.filter((n) => fs.existsSync(path.join(AUDIO_DIR, n + '.txt')) && (!only || n.indexOf(only) === 0));
  if (!names.length) {
    console.log('No script found in ' + AUDIO_DIR + (only ? ' for "' + only + '"' : ''));
    process.exit(1);
  }
  if (!KEY) {
    console.log('GEMINI_API_KEY is empty in ' + path.join(ROOT, '.env'));
    console.log('Paste the key after GEMINI_API_KEY=, restart the server, then run this again.');
    process.exit(1);
  }
  const health = await (await fetch(SERVER + '/api/health')).json();
  if (!health.gemini) {
    console.log('Server at ' + SERVER + ' says gemini:false. Restart the server so it loads the new .env, then run again.');
    process.exit(1);
  }
  for (const name of names) await runOne(name, health.model);
}

main().catch((err) => {
  console.error('Audio test failed: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
