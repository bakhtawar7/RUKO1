'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const RukoRules = require('./shared/rules.js');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const SHARED_DIR = path.join(ROOT, 'shared');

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

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const GEMINI_TIMEOUT_MS = Math.max(1000, Number(process.env.GEMINI_TIMEOUT_MS || 6000));
const GEMINI_TTS_MODEL = (process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-tts').trim();
const GEMINI_TTS_VOICE = (process.env.GEMINI_TTS_VOICE || 'Kore').trim();
const GEMINI_SPEAK_TIMEOUT_MS = Math.max(1000, Number(process.env.GEMINI_SPEAK_TIMEOUT_MS || 12000));
const GEMINI_API_BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');

const taxonomy = JSON.parse(fs.readFileSync(path.join(SHARED_DIR, 'taxonomy.json'), 'utf8'));
const engine = RukoRules.prepare(taxonomy);
const TACTIC_KEYS = Object.keys(taxonomy.tactics);
const TYPE_KEYS = Object.keys(taxonomy.scam_types);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const ANALYSIS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transcript_snippet: { type: 'STRING' },
    risk: { type: 'STRING', enum: ['low', 'medium', 'high'] },
    scam_type: { type: 'STRING', enum: TYPE_KEYS.concat(['none', 'unknown']) },
    tactics: { type: 'ARRAY', items: { type: 'STRING', enum: TACTIC_KEYS } },
    red_flags: { type: 'ARRAY', items: { type: 'STRING' } },
    advice_urdu: { type: 'STRING' },
    advice_english: { type: 'STRING' },
    alert_guardian: { type: 'BOOLEAN' },
    confidence: { type: 'NUMBER' }
  },
  required: ['transcript_snippet', 'risk', 'scam_type', 'tactics', 'red_flags', 'advice_urdu', 'advice_english', 'alert_guardian', 'confidence'],
  propertyOrdering: ['transcript_snippet', 'risk', 'scam_type', 'tactics', 'red_flags', 'advice_urdu', 'advice_english', 'alert_guardian', 'confidence']
};

const EVIDENCE_SCHEMA = {
  type: 'OBJECT',
  properties: { complaint: { type: 'STRING' } },
  required: ['complaint']
};

function taxonomyPromptBlock() {
  return TYPE_KEYS.map((k) => {
    const t = taxonomy.scam_types[k];
    const cues = [].concat(t.strong || [], t.weak || []).slice(0, 12).join(', ');
    return '- ' + k + ': ' + t.label_en + '. Cues: ' + (cues || '(number pattern only)');
  }).join('\n');
}

const ANALYSIS_SYSTEM_PROMPT = [
  'You are Ruko, a real-time scam-call guardian for Pakistani families.',
  'You receive a short chunk of a phone call (audio, or a transcript chunk in Urdu / Roman Urdu / English) plus recent context.',
  'Analyze ONLY what is actually said in the NEW chunk. If speech is unclear or there is not enough evidence, use scam_type "unknown" instead of guessing.',
  'A normal friendly call must stay risk "low" with scam_type "none".',
  'Pakistan facts: scammers spoof bank and UAN helpline numbers. PTA states official UAN helplines (111-XXX-XXX) never make outgoing calls, so an incoming call from a UAN number is likely fake.',
  'Scam taxonomy (scam_type -> description and cue phrases):',
  taxonomyPromptBlock(),
  'Tactics you may report: ' + TACTIC_KEYS.join(', ') + '.',
  'Risk rules:',
  '- low: normal conversation, no scam cues.',
  '- medium: some suspicious elements or a spoofed UAN number, but no clear request for secrets or money.',
  '- high: matches a scam pattern AND (asks for OTP/PIN/card details/money, OR uses fear, secrecy, or urgent fake authority).',
  'Advice rules:',
  '- advice_urdu: ONE short instruction in Urdu script that the listener can act on in the next ten seconds. Under 12 words. Simple everyday Urdu.',
  '- advice_english: the same instruction in English.',
  '- alert_guardian: true only when risk is "high".',
  '- red_flags: short plain-language reasons, at most 4. Never accuse a named real person or organization; say "matches a known scam pattern".',
  '- transcript_snippet: what was heard in THIS chunk (for audio, transcribe it; keep it under 25 words).',
  '- confidence: 0 to 1.',
  'Return ONLY JSON that matches the schema.'
].join('\n');

function readRawBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buf, boundary) {
  const fields = {};
  const files = {};
  const delim = Buffer.from('--' + boundary);
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    const start = pos + delim.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(delim, start);
    if (next === -1) break;
    let part = buf.slice(start, next);
    if (part.slice(0, 2).toString() === '\r\n') part = part.slice(2);
    if (part.slice(-2).toString() === '\r\n') part = part.slice(0, -2);
    const sep = part.indexOf('\r\n\r\n');
    if (sep !== -1) {
      const head = part.slice(0, sep).toString('utf8');
      const content = part.slice(sep + 4);
      const nameMatch = head.match(/name="([^"]+)"/);
      const typeMatch = head.match(/content-type:\s*([^\r\n;]+)/i);
      const fileMatch = head.match(/filename="([^"]*)"/);
      if (nameMatch) {
        const name = nameMatch[1];
        if (fileMatch) files[name] = { buffer: content, mimeType: (typeMatch ? typeMatch[1] : 'application/octet-stream').trim().toLowerCase() };
        else fields[name] = content.toString('utf8');
      }
    }
    pos = next;
  }
  return { fields, files };
}

async function readRequest(req) {
  const raw = await readRawBody(req, 8 * 1024 * 1024);
  const ct = String(req.headers['content-type'] || '');
  const bm = ct.match(/multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;]+))/i);
  if (bm) {
    const parsed = parseMultipart(raw, (bm[1] || bm[2] || '').trim());
    const body = Object.assign({}, parsed.fields);
    const file = parsed.files.audio;
    if (file && file.buffer.length) {
      body.audio = { mimeType: file.mimeType, data: file.buffer.toString('base64') };
    }
    return body;
  }
  const text = raw.toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function callGemini({ systemText, parts, schema, temperature = 0.2, timeoutMs = GEMINI_TIMEOUT_MS }) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not configured');
  const url = GEMINI_API_BASE + '/v1beta/models/' + encodeURIComponent(GEMINI_MODEL) + ':generateContent';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const generationConfig = { temperature, responseMimeType: 'application/json', responseSchema: schema };
    if (/^gemini-2\.5-flash/.test(GEMINI_MODEL)) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemText }] },
        contents: [{ role: 'user', parts }],
        generationConfig
      }),
      signal: controller.signal
    });
    const raw = await res.text();
    if (!res.ok) throw new Error('Gemini HTTP ' + res.status + ': ' + raw.slice(0, 300));
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error('Gemini returned non-JSON response'); }
    const cand = data.candidates && data.candidates[0];
    const outParts = (cand && cand.content && cand.content.parts) || [];
    const text = outParts.map((p) => p.text || '').join('').trim();
    if (!text) {
      throw new Error('Gemini returned no text' + (cand && cand.finishReason ? ' (finishReason: ' + cand.finishReason + ')' : ''));
    }
    try { return JSON.parse(text); } catch { throw new Error('Gemini output was not valid JSON'); }
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Gemini timed out after ' + timeoutMs + ' ms');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function sanitizeAnalysis(r, newText) {
  r = r && typeof r === 'object' ? r : {};
  const out = {};
  out.transcript_snippet = typeof r.transcript_snippet === 'string' ? r.transcript_snippet.trim().slice(0, 300) : '';
  if (!out.transcript_snippet && newText) out.transcript_snippet = String(newText).trim().slice(0, 200);
  out.risk = ['low', 'medium', 'high'].includes(r.risk) ? r.risk : 'low';
  out.scam_type = r.scam_type === 'none' || TYPE_KEYS.includes(r.scam_type) ? r.scam_type : 'unknown';
  out.tactics = Array.isArray(r.tactics) ? r.tactics.filter((t) => TACTIC_KEYS.includes(t)).slice(0, 6) : [];
  out.red_flags = Array.isArray(r.red_flags) ? r.red_flags.filter((x) => typeof x === 'string' && x.trim()).slice(0, 4) : [];
  const advice = engine.adviceFor(out.risk, out.scam_type, out.tactics);
  out.advice_urdu = typeof r.advice_urdu === 'string' && r.advice_urdu.trim() ? r.advice_urdu.trim().slice(0, 160) : advice.ur;
  out.advice_english = typeof r.advice_english === 'string' && r.advice_english.trim() ? r.advice_english.trim().slice(0, 160) : advice.en;
  out.alert_guardian = out.risk === 'high' ? r.alert_guardian !== false : false;
  const c = Number(r.confidence);
  out.confidence = Number.isFinite(c) ? Math.max(0, Math.min(1, Math.round(c * 100) / 100)) : 0.5;
  return out;
}

async function handleAnalyze(body) {
  const audio = body && body.audio;
  const text = body && typeof body.text === 'string' ? body.text.trim() : '';
  const callerNumber = body && typeof body.callerNumber === 'string' ? body.callerNumber.trim() : '';
  const history = Array.isArray(body && body.history) ? body.history.filter((x) => typeof x === 'string').slice(-12) : [];
  if (body && typeof body.context === 'string' && body.context.trim()) history.push(body.context.trim());
  const rolling = normalizeRolling(history.concat(text ? [text] : []));

  if (!audio && !text) {
    return { status: 400, payload: { ok: false, error: 'Send audio or text' } };
  }

  if (!GEMINI_API_KEY) {
    const result = engine.analyze(rolling, { callerNumber });
    if (text) result.transcript_snippet = text.slice(0, 200);
    return { status: 200, payload: { ok: true, source: 'rules', note: 'GEMINI_API_KEY not configured', result } };
  }

  const contextBlock = [
    'Caller number: ' + (callerNumber || 'unknown'),
    'Recent transcript (context only, last ~45 seconds):',
    history.length ? history.map((l) => '- ' + l).join('\n') : '(none)'
  ].join('\n');

  let parts;
  const isAudio = !!(audio && audio.data);
  if (isAudio) {
    const mime = typeof audio.mimeType === 'string' && audio.mimeType.startsWith('audio/') ? audio.mimeType : 'audio/wav';
    parts = [
      { inlineData: { mimeType: mime, data: audio.data } },
      { text: contextBlock + '\n\nAnalyze the attached NEW audio chunk now. Mention the caller number in your reasoning only if the caller number pattern matters (e.g. UAN).' }
    ];
  } else {
    parts = [{ text: contextBlock + '\n\nNEW TRANSCRIPT CHUNK (what was just said):\n' + text + '\n\nAnalyze the NEW chunk now.' }];
  }

  try {
    const raw = await callGemini({ systemText: ANALYSIS_SYSTEM_PROMPT, parts, schema: ANALYSIS_SCHEMA });
    const result = sanitizeAnalysis(raw, text);
    return { status: 200, payload: { ok: true, source: isAudio ? 'gemini-audio' : 'gemini-text', result } };
  } catch (err) {
    if (text) {
      const result = engine.analyze(rolling, { callerNumber });
      result.transcript_snippet = text.slice(0, 200);
      return { status: 200, payload: { ok: true, source: 'rules-fallback', error: err.message, result } };
    }
    return { status: 502, payload: { ok: false, error: err.message } };
  }
}

function normalizeRolling(lines) {
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(-1200);
}

function labelEn(scamType) {
  if (scamType === 'none') return 'No scam pattern (normal call)';
  if (!scamType || scamType === 'unknown' || !taxonomy.scam_types[scamType]) return 'Unknown / unclassified';
  return taxonomy.scam_types[scamType].label_en;
}

function sharedLabel(shared) {
  switch (shared) {
    case 'otp': return 'OTP or PIN';
    case 'money': return 'Money sent';
    case 'cnic': return 'CNIC or personal details';
    case 'nothing': return 'Nothing';
    default: return 'Not answered yet';
  }
}

function nextStepsList(shared) {
  switch (shared) {
    case 'otp':
      return [
        'Call your bank helpline (021) 111-727-273 now and block the card / wallet.',
        'Change your PIN, app password and transaction limits.',
        'Report to NCCIA helpline 1799.'
      ];
    case 'money':
      return [
        'Call your bank / wallet helpline immediately and ask them to block or reverse the transaction.',
        'Keep the transaction ID and screenshots.',
        'Report to NCCIA helpline 1799.'
      ];
    case 'cnic':
      return [
        'Write down exactly what details you shared.',
        'Inform your bank if card or account details were shared.',
        'Report to NCCIA helpline 1799 and watch for unusual SIM or loan activity.'
      ];
    default:
      return [
        'Do not call back on the same number.',
        'Report the number to PTA (0800-55055) or NCCIA (1799).',
        'Share the alert with your family.'
      ];
  }
}

function fallbackComplaint(call) {
  const time = call.time || new Date().toLocaleString();
  const tactics = (call.tactics || []).map((t) => engine.tacticLabel(t)).join(', ') || 'none';
  let sharedLine = 'I did not share any personal information, PIN, OTP or money.';
  if (call.shared === 'otp') sharedLine = 'I shared my OTP or PIN with the caller.';
  else if (call.shared === 'money') sharedLine = 'I sent money to the caller.';
  else if (call.shared === 'cnic') sharedLine = 'I shared my CNIC or personal details with the caller.';
  return 'I received a suspicious phone call on ' + time + ' from the number ' + (call.callerNumber || 'unknown') + '. ' +
    'The speech in the call matched a known scam pattern (' + labelEn(call.scam_type) + '). ' +
    'The caller used the following tactics: ' + tactics + '. ' +
    'The caller pressured me and tried to obtain my personal or financial information. ' + sharedLine + ' ' +
    'I request the authorities to investigate this phone number and take action against the persons involved.';
}

function composeEvidence(call, complaint) {
  const lines = [];
  lines.push('RUKO — SCAM CALL EVIDENCE PACK');
  lines.push('Generated: ' + (call.time || new Date().toLocaleString()));
  lines.push('');
  lines.push('Caller number: ' + (call.callerNumber || 'unknown'));
  lines.push('Risk level: ' + String(call.risk || 'unknown').toUpperCase());
  lines.push('Matches pattern: ' + labelEn(call.scam_type));
  lines.push('Tactics detected: ' + ((call.tactics || []).map((t) => engine.tacticLabel(t)).join(', ') || 'none'));
  lines.push('Red flags:');
  const flags = Array.isArray(call.red_flags) ? call.red_flags : [];
  if (flags.length) flags.forEach((f) => lines.push('  - ' + f));
  else lines.push('  - none recorded');
  lines.push('');
  lines.push('What was heard (transcript excerpt):');
  lines.push('"' + String(call.transcript || '').slice(0, 900) + '"');
  lines.push('');
  lines.push('What the user shared afterwards: ' + sharedLabel(call.shared));
  lines.push('');
  lines.push('DRAFTED COMPLAINT (for NCCIA helpline 1799 or your bank)');
  lines.push(complaint);
  lines.push('');
  lines.push('Name: ____________________   CNIC: ____________________   Contact: ____________________');
  lines.push('');
  lines.push('NEXT STEPS');
  nextStepsList(call.shared).forEach((s) => lines.push('  - ' + s));
  return lines.join('\n');
}

const EVIDENCE_SYSTEM_PROMPT = [
  'You are Ruko, helping a Pakistani scam-call victim draft a short formal complaint.',
  'Write in first-person English, 90 to 140 words, calm and factual.',
  'Use ONLY the facts given. Do not invent amounts, names, dates or transactions that are not provided.',
  'Never accuse a named real person or organization; describe the caller number and the scam pattern.',
  'Do not add placeholders other than the lines already shown to the user.',
  'Return ONLY JSON matching the schema: {"complaint": "..."}.'
].join('\n');

async function handleEvidence(body) {
  const call = (body && body.call) || {};
  const safeCall = {
    callerNumber: String(call.callerNumber || '').slice(0, 40),
    risk: ['low', 'medium', 'high'].includes(call.risk) ? call.risk : 'unknown',
    scam_type: TYPE_KEYS.includes(call.scam_type) ? call.scam_type : 'unknown',
    tactics: Array.isArray(call.tactics) ? call.tactics.filter((t) => TACTIC_KEYS.includes(t)) : [],
    red_flags: Array.isArray(call.red_flags) ? call.red_flags.filter((x) => typeof x === 'string').slice(0, 5) : [],
    transcript: String(call.transcript || '').slice(0, 900),
    time: String(call.time || new Date().toLocaleString()).slice(0, 60),
    shared: ['nothing', 'otp', 'money', 'cnic'].includes(call.shared) ? call.shared : null
  };

  if (GEMINI_API_KEY) {
    try {
      const prompt = [
        'Draft the complaint paragraph from these call facts:',
        '- Time: ' + safeCall.time,
        '- Caller number: ' + (safeCall.callerNumber || 'unknown'),
        '- Matches pattern: ' + labelEn(safeCall.scam_type),
        '- Tactics: ' + (safeCall.tactics.map((t) => engine.tacticLabel(t)).join(', ') || 'none'),
        '- What was heard: "' + safeCall.transcript + '"',
        '- What the user shared afterwards: ' + sharedLabel(safeCall.shared)
      ].join('\n');
      const raw = await callGemini({ systemText: EVIDENCE_SYSTEM_PROMPT, parts: [{ text: prompt }], schema: EVIDENCE_SCHEMA, timeoutMs: Math.max(GEMINI_TIMEOUT_MS, 8000) });
      const complaint = raw && typeof raw.complaint === 'string' ? raw.complaint.trim() : '';
      if (complaint) {
        return { status: 200, payload: { ok: true, source: 'gemini', text: composeEvidence(safeCall, complaint) } };
      }
    } catch (err) {
      return { status: 200, payload: { ok: true, source: 'template', note: err.message, text: composeEvidence(safeCall, fallbackComplaint(safeCall)) } };
    }
  }
  return { status: 200, payload: { ok: true, source: 'template', text: composeEvidence(safeCall, fallbackComplaint(safeCall)) } };
}

function wavFromPcm(pcm, sampleRate) {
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

const speechCache = new Map();

async function handleSpeak(body) {
  const text = body && typeof body.text === 'string' ? body.text.trim().slice(0, 300) : '';
  if (!text) return { status: 400, payload: { ok: false, error: 'Send text' } };
  if (!GEMINI_API_KEY) return { status: 503, payload: { ok: false, error: 'GEMINI_API_KEY is not configured' } };
  if (speechCache.has(text)) return { status: 200, audio: speechCache.get(text) };

  const url = GEMINI_API_BASE + '/v1beta/models/' + encodeURIComponent(GEMINI_TTS_MODEL) + ':generateContent';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_SPEAK_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: GEMINI_TTS_VOICE } } }
        }
      }),
      signal: controller.signal
    });
    const raw = await res.text();
    if (!res.ok) throw new Error('Gemini TTS HTTP ' + res.status + ': ' + raw.slice(0, 200));
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error('Gemini TTS returned non-JSON response'); }
    const outParts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    const inline = outParts.map((p) => p.inlineData).find(Boolean);
    if (!inline || !inline.data) throw new Error('Gemini TTS returned no audio');
    const mime = String(inline.mimeType || '');
    let audio = Buffer.from(inline.data, 'base64');
    if (!/wav/i.test(mime)) {
      const rateMatch = mime.match(/rate=(\d+)/);
      audio = wavFromPcm(audio, rateMatch ? Number(rateMatch[1]) : 24000);
    }
    if (speechCache.size >= 40) speechCache.delete(speechCache.keys().next().value);
    speechCache.set(text, audio);
    return { status: 200, audio };
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Gemini TTS timed out after ' + GEMINI_SPEAK_TIMEOUT_MS + ' ms');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function serveStatic(req, res, pathname) {
  let base = PUBLIC_DIR;
  let rel = pathname;
  if (pathname.startsWith('/shared/')) {
    base = SHARED_DIR;
    rel = pathname.slice('/shared'.length);
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch { decoded = rel; }
  const filePath = path.normalize(path.join(base, decoded));
  if (filePath !== base && !filePath.startsWith(base + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        gemini: Boolean(GEMINI_API_KEY),
        model: GEMINI_MODEL,
        timeoutMs: GEMINI_TIMEOUT_MS,
        rules: 'ready'
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/speak') {
      const body = await readRequest(req);
      const out = await handleSpeak(body);
      if (out.audio) {
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Content-Length': out.audio.length,
          'Cache-Control': 'no-store'
        });
        res.end(out.audio);
      } else {
        sendJson(res, out.status, out.payload);
      }
      return;
    }

    if (req.method === 'POST' && (pathname === '/api/analyze' || pathname === '/api/evidence')) {
      const body = await readRequest(req);
      const out = pathname === '/api/analyze' ? await handleAnalyze(body) : await handleEvidence(body);
      sendJson(res, out.status, out.payload);
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: 'Unknown API route' });
      return;
    }

    if (req.method === 'GET') {
      serveStatic(req, res, pathname);
      return;
    }

    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method not allowed');
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    if (!res.headersSent) sendJson(res, status, { ok: false, error: err && err.message ? err.message : 'Server error' });
  }
}

module.exports = handleRequest;

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, HOST, () => {
    console.log('Ruko server running at http://' + HOST + ':' + PORT);
    console.log(GEMINI_API_KEY
      ? 'Gemini: configured (model ' + GEMINI_MODEL + ', timeout ' + GEMINI_TIMEOUT_MS + ' ms)'
      : 'Gemini: NOT configured (no GEMINI_API_KEY) — scripted demos run on the rules layer only');
  });
}
