(function () {
  'use strict';

  var $ = function (sel, el) { return (el || document).querySelector(sel); };
  var $$ = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };

  var CHUNK_SECONDS = 5;
  var RING_SECONDS = 45;

  var SOURCE_LABELS = {
    rules: 'Rules layer',
    'gemini-text': 'Gemini · text',
    'gemini-audio': 'Gemini · audio',
    'rules-fallback': 'Rules fallback',
    retrying: 'Gemini unavailable — retrying…'
  };

  var state = {
    health: { gemini: false, model: '', timeoutMs: 6000 },
    engine: null,
    taxonomy: null,
    scripts: [],
    helplines: [],
    screen: 'home',
    mode: null,
    callStart: 0,
    timerInterval: null,
    demoTimer: null,
    script: null,
    nextChunk: 0,
    demoDone: false,
    seq: 0,
    lastAppliedSeq: 0,
    risk: 'low',
    lastResult: null,
    source: null,
    transcriptLog: [],
    rollingText: '',
    callerNumber: '',
    lastCall: null,
    shared: null,
    evidence: null,
    voices: { urdu: null, english: null, count: 0, supported: false },
    lastSpokenKey: null,
    lastSpokenAt: 0,
    speakSeq: 0,
    speakAudio: null,
    speakUrls: {},
    mic: null,
    guardianMessage: '',
    toastTimer: null
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fetchJson(url, opts) {
    return fetch(url, opts).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function toast(msg) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 3600);
  }

  /* ---------------- boot ---------------- */

  function boot() {
    Promise.all([
      fetchJson('/api/health'),
      fetchJson('/shared/taxonomy.json'),
      fetchJson('/shared/scripts.json'),
      fetchJson('/shared/helplines.json')
    ]).then(function (out) {
      state.health = out[0] || state.health;
      state.taxonomy = out[1];
      state.scripts = out[2];
      state.helplines = out[3];
      state.engine = window.RukoRules.prepare(state.taxonomy);
      renderChips();
      renderDemoGrid();
      renderHelplines();
      detectVoices();
      if ('speechSynthesis' in window) {
        window.speechSynthesis.onvoiceschanged = detectVoices;
      }
    }).catch(function (err) {
      toast('Could not load Ruko data: ' + err.message);
    });

    wireEvents();
  }

  function renderChips() {
    var chip = $('#chip-gemini');
    if (state.health.gemini) {
      chip.textContent = '● Gemini connected';
      chip.className = 'chip chip-live';
      chip.title = 'Model: ' + state.health.model;
    } else {
      chip.textContent = '● Rules mode (no API key)';
      chip.className = 'chip chip-rules';
      chip.title = 'GEMINI_API_KEY not set — scripted demo calls use the offline rules layer';
    }
    var note = $('#mic-note');
    var btn = $('#btn-start-mic');
    if (state.health.gemini) {
      note.innerHTML = 'Put the call on speakerphone. Audio is sent to Gemini in 5-second chunks and is not saved.';
      btn.disabled = false;
    } else {
      note.innerHTML = 'Live mic analysis needs a Gemini API key in <code>ruko/.env</code>. Scripted demo calls still work on the offline rules layer.';
      btn.disabled = true;
    }
  }

  function renderDemoGrid() {
    var grid = $('#demo-grid');
    grid.innerHTML = state.scripts.calls.map(function (c) {
      return '<button class="demo-card" data-demo="' + escapeHtml(c.id) + '" type="button">' +
        '<span class="demo-icon">' + escapeHtml(c.icon) + '</span>' +
        '<span class="demo-body"><b>' + escapeHtml(c.label) + '</b>' +
        '<span class="demo-ur" lang="ur">' + escapeHtml(c.label_ur) + '</span>' +
        '<span class="demo-meta">' + escapeHtml(c.callerNumber) + ' · ' + escapeHtml(c.duration) + '</span></span>' +
        '</button>';
    }).join('');
    $$('.demo-card', grid).forEach(function (b) {
      b.addEventListener('click', function () { startDemo(b.getAttribute('data-demo')); });
    });
  }

  function renderHelplines() {
    var wrap = $('#helplines-list');
    wrap.innerHTML = (state.helplines.helplines || []).map(function (h) {
      var action = h.tel
        ? '<a class="btn btn-primary btn-sm" href="tel:' + escapeHtml(h.tel) + '">Call</a>'
        : '<a class="btn btn-primary btn-sm" href="' + escapeHtml(h.url || '#') + '" target="_blank" rel="noopener">Open</a>';
      return '<div class="helpline"><div><b>' + escapeHtml(h.name) + '</b>' +
        '<div class="helpline-num">' + escapeHtml(h.number) + ' <span class="verify-tag">' + escapeHtml(h.status || 'VERIFY BEFORE DEMO') + '</span></div>' +
        '<p>' + escapeHtml(h.desc) + '</p></div>' + action + '</div>';
    }).join('');
  }

  /* ---------------- voices / TTS ---------------- */

  function detectVoices() {
    if (!('speechSynthesis' in window)) {
      state.voices = { urdu: null, english: null, count: 0, supported: false };
      renderVoiceSheet();
      return;
    }
    var voices = window.speechSynthesis.getVoices() || [];
    var urdu = null, english = null;
    voices.forEach(function (v) {
      var lang = v.lang || '';
      if (!urdu && /^ur([-_]|$)/i.test(lang)) urdu = v;
      if (!english && /^en[-_]PK/i.test(lang)) english = v;
    });
    if (!english) voices.forEach(function (v) { if (!english && /^en([-_]|$)/i.test(v.lang || '')) english = v; });
    state.voices = { urdu: urdu, english: english, count: voices.length, supported: true };
    renderVoiceSheet();
  }

  function renderVoiceSheet() {
    var el = $('#voice-status');
    if (!el) return;
    var v = state.voices;
    var geminiVoice = !!(state.health && state.health.gemini);
    if (!v.supported && !geminiVoice) {
      el.innerHTML = '<p class="note">Speech synthesis is not supported in this browser. The Urdu instruction is still shown in large text on screen.</p>';
      return;
    }
    el.innerHTML =
      '<div class="kv"><span>Installed voices</span><b>' + v.count + '</b></div>' +
      '<div class="kv"><span>Urdu voice (ur)</span><b>' + (v.urdu
        ? escapeHtml(v.urdu.name) + ' (' + escapeHtml(v.urdu.lang) + ')'
        : (geminiVoice ? 'Not installed — using Gemini voice' : 'Not installed')) + '</b></div>' +
      '<div class="kv"><span>English voice</span><b>' + (v.english ? escapeHtml(v.english.name) + ' (' + escapeHtml(v.english.lang) + ')' : 'Not found') + '</b></div>' +
      '<p class="note">' + (v.urdu
        ? 'Ruko will speak the Urdu advice aloud.'
        : (geminiVoice
          ? 'No system Urdu voice on this device — Ruko speaks the Urdu advice aloud with the Gemini voice (Gemini TTS, server-side, female voice).'
          : 'No Urdu voice found — Ruko shows the Urdu advice in large text and speaks the English line aloud. Install an Urdu voice (Windows Settings → Time &amp; language → Speech) to hear Urdu.')) + '</p>';
  }

  function speakText(text, lang) {
    if (!('speechSynthesis' in window)) return false;
    try {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      var v = lang === 'ur' ? state.voices.urdu : state.voices.english;
      if (v) { u.voice = v; u.lang = v.lang; } else { u.lang = lang === 'ur' ? 'ur-PK' : 'en-US'; }
      u.rate = 0.95;
      u.pitch = 1;
      window.speechSynthesis.speak(u);
      return true;
    } catch (e) {
      return false;
    }
  }

  function stopSpeaking() {
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    state.speakSeq++;
    if (state.speakAudio) {
      try { state.speakAudio.pause(); } catch (e) {}
      state.speakAudio = null;
    }
  }

  function playSpeakUrl(url) {
    var audio = new Audio(url);
    state.speakAudio = audio;
    audio.onended = function () { if (state.speakAudio === audio) state.speakAudio = null; };
    audio.play().catch(function () {});
  }

  function speakUrduWithGemini(text, englishFallback) {
    if (!(state.health && state.health.gemini)) {
      if (englishFallback) speakText(englishFallback, 'en');
      return false;
    }
    var seq = ++state.speakSeq;
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if (state.speakAudio) {
      try { state.speakAudio.pause(); } catch (e) {}
      state.speakAudio = null;
    }
    if (state.speakUrls[text]) {
      playSpeakUrl(state.speakUrls[text]);
      return true;
    }
    fetch('/api/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text })
    }).then(function (res) {
      if (!res.ok) throw new Error('speak HTTP ' + res.status);
      return res.blob();
    }).then(function (blob) {
      if (seq !== state.speakSeq) return;
      var keys = Object.keys(state.speakUrls);
      if (keys.length >= 12) {
        URL.revokeObjectURL(state.speakUrls[keys[0]]);
        delete state.speakUrls[keys[0]];
      }
      var url = URL.createObjectURL(blob);
      state.speakUrls[text] = url;
      playSpeakUrl(url);
    }).catch(function () {
      if (seq !== state.speakSeq) return;
      if (englishFallback) speakText(englishFallback, 'en');
    });
    return true;
  }

  function maybeSpeak(result) {
    var key = result.risk + '|' + result.advice_urdu + '|' + result.advice_english;
    if (state.lastSpokenKey === key) return;
    var now = Date.now();
    if (now - state.lastSpokenAt < 1500) return;
    state.lastSpokenKey = key;
    state.lastSpokenAt = now;
    if (state.voices.urdu) speakText(result.advice_urdu, 'ur');
    else speakUrduWithGemini(result.advice_urdu, result.advice_english);
  }

  /* ---------------- screens ---------------- */

  function showScreen(name) {
    state.screen = name;
    ['home', 'call', 'after'].forEach(function (n) {
      $('#screen-' + n).classList.toggle('hidden', n !== name);
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function clearTimers() {
    if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
    if (state.demoTimer) { clearInterval(state.demoTimer); state.demoTimer = null; }
  }

  function stopAllMedia() {
    if (state.mic) {
      var m = state.mic;
      state.mic = null;
      try { m.active = false; } catch (e) {}
      if (m.timer) { clearTimeout(m.timer); m.timer = null; }
      try { if (m.recorder && m.recorder.state !== 'inactive') m.recorder.stop(); } catch (e) {}
      try { m.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    }
    stopSpeaking();
  }

  function resetCallState() {
    clearTimers();
    stopAllMedia();
    state.mode = null;
    state.script = null;
    state.nextChunk = 0;
    state.demoDone = false;
    state.seq = 0;
    state.lastAppliedSeq = 0;
    state.risk = 'low';
    state.lastResult = null;
    state.source = null;
    state.transcriptLog = [];
    state.rollingText = '';
    state.callerNumber = '';
    state.lastSpokenKey = null;
    state.lastSpokenAt = 0;
    document.body.dataset.risk = 'idle';
    $('#transcript-list').innerHTML = '<div class="transcript-empty">Waiting for speech…</div>';
    $('#transcript-count').textContent = '';
    $('#call-timer').textContent = '00:00';
    var afterBtn = $('#btn-after');
    afterBtn.classList.remove('btn-attn');
    afterBtn.textContent = "I've ended the call — what next? →";
    renderCallState();
  }

  /* ---------------- call flow ---------------- */

  function updateTimer() {
    if (!state.callStart) return;
    var sec = Math.max(0, Math.floor((Date.now() - state.callStart) / 1000));
    var mm = String(Math.floor(sec / 60)).padStart(2, '0');
    var ss = String(sec % 60).padStart(2, '0');
    $('#call-timer').textContent = mm + ':' + ss;
  }

  function pruneTranscript() {
    var cutoff = Date.now() - RING_SECONDS * 1000;
    if (state.transcriptLog.length > 12) {
      state.transcriptLog = state.transcriptLog.filter(function (e) { return e.ts >= cutoff; });
    }
  }

  function pushTranscript(text, ts) {
    var clean = String(text || '').trim();
    if (!clean) return;
    state.transcriptLog.push({ ts: ts || Date.now(), text: clean });
    pruneTranscript();
    state.rollingText = state.transcriptLog.map(function (e) { return e.text; }).join(' ');
    addTranscriptLine(clean);
  }

  function addTranscriptLine(text) {
    var list = $('#transcript-list');
    var empty = list.querySelector('.transcript-empty');
    if (empty) empty.remove();
    var div = document.createElement('div');
    div.className = 'transcript-line';
    div.textContent = text;
    list.appendChild(div);
    while (list.children.length > 40) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
    var n = list.children.length;
    $('#transcript-count').textContent = n + ' chunk' + (n === 1 ? '' : 's');
  }

  function setSource(source) {
    state.source = source;
    var el = $('#call-source');
    el.textContent = source ? (SOURCE_LABELS[source] || source) : '—';
    el.dataset.src = source || '';
  }

  function applyResult(seq, result, source) {
    if (!result) return;
    if (seq < state.lastAppliedSeq) return;
    state.lastAppliedSeq = seq;
    var prevRisk = state.risk;
    var prevAdvice = state.lastResult ? state.lastResult.advice_urdu : '';
    state.lastResult = result;
    state.risk = result.risk || 'low';
    setSource(source);
    renderCallState();
    if (state.risk !== 'low' && (state.risk !== prevRisk || result.advice_urdu !== prevAdvice)) {
      maybeSpeak(result);
    }
  }

  function renderCallState() {
    var card = $('#state-card');
    var risk = state.risk || 'low';
    var r = state.lastResult;
    document.body.dataset.risk = state.mode ? risk : 'idle';
    card.className = 'state-card risk-' + risk;

    var kicker = $('#state-kicker');
    var pill = $('#risk-pill');
    if (!r) {
      kicker.textContent = state.mode === 'mic' ? 'Listening… the first chunk goes to Gemini in 5 seconds' : 'Ruko is listening…';
      pill.textContent = 'Low risk';
      pill.className = 'risk-pill pill-low';
    } else if (risk === 'low') {
      kicker.textContent = 'Ruko is listening…';
      pill.textContent = 'Low risk';
      pill.className = 'risk-pill pill-low';
    } else if (risk === 'medium') {
      kicker.textContent = 'Be careful — this looks suspicious';
      pill.textContent = 'Medium risk';
      pill.className = 'risk-pill pill-med';
    } else {
      kicker.textContent = 'STOP — this matches a scam pattern';
      pill.textContent = 'High risk';
      pill.className = 'risk-pill pill-high';
    }

    var showAdvice = !!(r && risk !== 'low');
    $('#advice-wrap').classList.toggle('hidden', !showAdvice);
    $('#low-note').classList.toggle('hidden', showAdvice);
    if (showAdvice) {
      $('#advice-urdu').textContent = r.advice_urdu || '';
      $('#advice-english').textContent = r.advice_english || '';
    }

    var tacticsRow = $('#tactics-row');
    var showTactics = !!(r && risk !== 'low' && r.tactics && r.tactics.length);
    tacticsRow.classList.toggle('hidden', !showTactics);
    tacticsRow.innerHTML = showTactics ? r.tactics.map(function (k) {
      var t = state.taxonomy.tactics[k];
      return '<span class="tag" title="' + escapeHtml(t ? t.label_ur : '') + '">' + escapeHtml(t ? t.label_en : k) + '</span>';
    }).join('') : '';

    var flagsEl = $('#red-flags');
    var showFlags = !!(r && risk !== 'low' && r.red_flags && r.red_flags.length);
    flagsEl.classList.toggle('hidden', !showFlags);
    flagsEl.innerHTML = showFlags ? r.red_flags.map(function (f) { return '<li>' + escapeHtml(f) + '</li>'; }).join('') : '';

    var typeEl = $('#call-type');
    if (r && r.scam_type && r.scam_type !== 'unknown' && r.scam_type !== 'none' && risk !== 'low') {
      typeEl.textContent = 'Pattern: ' + state.engine.labelEn(r.scam_type);
    } else {
      typeEl.textContent = '';
    }

    $('#confidence').textContent = r ? ('Confidence ' + Math.round((r.confidence || 0) * 100) + '%') : '';

    var banner = $('#alert-banner');
    banner.classList.toggle('hidden', !(r && r.alert_guardian && risk === 'high'));

    $('#btn-tell-family').className = risk === 'low' ? 'btn btn-light' : 'btn btn-wa';
  }

  /* ---------------- scripted demo ---------------- */

  function startDemo(id) {
    var script = null;
    state.scripts.calls.forEach(function (c) { if (c.id === id) script = c; });
    if (!script) return;
    resetCallState();
    state.mode = 'demo';
    state.script = script;
    state.callerNumber = script.callerNumber;
    state.callStart = Date.now();
    showScreen('call');
    $('#call-caller').innerHTML = '<b>' + escapeHtml(script.callerNumber) + '</b> <span class="call-caller-tag">' + escapeHtml(script.callerTag) + '</span>';
    setSource(null);
    renderCallState();
    state.timerInterval = setInterval(updateTimer, 500);
    state.demoTimer = setInterval(tickDemo, 250);
    tickDemo();
  }

  function tickDemo() {
    if (state.mode !== 'demo' || !state.script) return;
    var elapsed = (Date.now() - state.callStart) / 1000;
    var chunks = state.script.chunks;
    while (state.nextChunk < chunks.length && elapsed >= chunks[state.nextChunk].at) {
      handleTextChunk(chunks[state.nextChunk].text);
      state.nextChunk++;
    }
    if (state.nextChunk >= chunks.length && !state.demoDone) {
      if (elapsed >= chunks[chunks.length - 1].at + 4) {
        state.demoDone = true;
        if (state.demoTimer) { clearInterval(state.demoTimer); state.demoTimer = null; }
        if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
        var btn = $('#btn-after');
        btn.classList.add('btn-attn');
        btn.textContent = 'Call ended — see what to do next →';
      }
    }
  }

  function handleTextChunk(text) {
    var contextBefore = state.rollingText;
    pushTranscript(text, Date.now());
    var seq = ++state.seq;
    var local = state.engine.analyze(state.rollingText, { callerNumber: state.callerNumber });
    local.transcript_snippet = text.slice(0, 200);
    applyResult(seq, local, 'rules');
    if (state.health.gemini) {
      requestAnalyze({ kind: 'text', text: text, context: contextBefore, callerNumber: state.callerNumber }, seq, 0);
    }
  }

  /* ---------------- Gemini requests (multipart: audio file and/or text + context) ---------------- */

  var RISK_RANK = { low: 0, medium: 1, high: 2 };

  function buildForm(opts) {
    var fd = new FormData();
    if (opts.text) fd.append('text', opts.text);
    if (opts.context) fd.append('context', opts.context);
    if (opts.callerNumber) fd.append('callerNumber', opts.callerNumber);
    if (opts.blob) fd.append('audio', opts.blob, opts.audioName || 'chunk.wav');
    return fd;
  }

  function requestAnalyze(opts, seq, attempt) {
    var timeoutMs = (state.health.timeoutMs || 6000) + 1500;
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
    fetch('/api/analyze', {
      method: 'POST',
      body: buildForm(opts),
      signal: controller.signal
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        return { status: res.status, ok: res.ok, data: data };
      });
    }).then(function (out) {
      clearTimeout(timer);
      if (state.mode === null) return;
      var data = out.data;
      if (out.ok && data && data.ok && (data.source === 'gemini-text' || data.source === 'gemini-audio')) {
        handleGeminiResult(seq, data.result, data.source);
        return;
      }
      var errorMsg = (data && data.error) || ('HTTP ' + out.status);
      handleAnalyzeFailure(opts, seq, attempt, errorMsg);
    }).catch(function (err) {
      clearTimeout(timer);
      if (state.mode === null) return;
      var errorMsg = (err && err.name === 'AbortError') ? 'Gemini timed out' : ((err && err.message) || 'Network error');
      handleAnalyzeFailure(opts, seq, attempt, errorMsg);
    });
  }

  function handleAnalyzeFailure(opts, seq, attempt, errorMsg) {
    if (opts.kind === 'audio') {
      if (!state.lastResult) {
        var local = state.engine.analyze(state.rollingText, { callerNumber: state.callerNumber });
        local.transcript_snippet = 'Audio chunk could not be analyzed — ' + errorMsg;
        applyResult(seq, local, 'retrying');
      } else {
        setSource('retrying');
      }
    } else if (seq >= state.lastAppliedSeq) {
      setSource('rules-fallback');
    }
    if (attempt < 1 && state.mode !== null && seq >= state.seq - 1) {
      setTimeout(function () {
        if (state.mode === null) return;
        if (seq < state.seq - 1) return;
        requestAnalyze(opts, seq, attempt + 1);
      }, 1500);
    }
  }

  function mergeWithRules(gemini) {
    var local = state.engine.analyze(state.rollingText, { callerNumber: state.callerNumber });
    if ((RISK_RANK[local.risk] || 0) <= (RISK_RANK[gemini.risk] || 0)) return gemini;
    var tactics = (gemini.tactics || []).slice();
    local.tactics.forEach(function (t) { if (tactics.indexOf(t) === -1) tactics.push(t); });
    var flags = (gemini.red_flags || []).slice();
    local.red_flags.forEach(function (f) { if (flags.length < 4 && flags.indexOf(f) === -1) flags.push(f); });
    var scamType = gemini.scam_type;
    if ((!scamType || scamType === 'none' || scamType === 'unknown') && local.scam_type !== 'none') scamType = local.scam_type;
    var advice = state.engine.adviceFor(local.risk, local.scam_type !== 'none' ? local.scam_type : scamType, tactics);
    return {
      transcript_snippet: gemini.transcript_snippet,
      risk: local.risk,
      scam_type: scamType,
      tactics: tactics,
      red_flags: flags,
      advice_urdu: advice.ur,
      advice_english: advice.en,
      alert_guardian: local.risk === 'high' ? true : gemini.alert_guardian,
      confidence: Math.max(gemini.confidence || 0, local.confidence || 0)
    };
  }

  function handleGeminiResult(seq, result, source) {
    if (!result) return;
    if (source === 'gemini-audio' && result.transcript_snippet && seq >= state.lastAppliedSeq) {
      pushTranscript(result.transcript_snippet, Date.now());
    }
    applyResult(seq, mergeWithRules(result), source);
  }

  /* ---------------- mic capture: MediaRecorder standalone chunks ---------------- */

  function pickRecorderMime() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    var options = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm'];
    for (var i = 0; i < options.length; i++) {
      if (MediaRecorder.isTypeSupported(options[i])) return options[i];
    }
    return '';
  }

  function startMic() {
    if (!state.health.gemini) {
      toast('GEMINI_API_KEY is not set. Add it to ruko/.env and restart, or play a scripted demo call.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Microphone is not available in this browser. Use a scripted demo call.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      toast('MediaRecorder is not available in this browser. Use a scripted demo call.');
      return;
    }
    navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
    }).then(function (stream) {
      resetCallState();
      state.mode = 'mic';
      state.callStart = Date.now();
      state.callerNumber = '';
      var mic = { stream: stream, active: true, recorder: null, timer: null, mime: pickRecorderMime() };
      state.mic = mic;
      showScreen('call');
      $('#call-caller').innerHTML = '<b>Microphone listening</b> <span class="call-caller-tag">Put the call on speakerphone</span>';
      setSource(null);
      renderCallState();
      state.timerInterval = setInterval(updateTimer, 500);
      recordNextChunk(mic);
    }).catch(function () {
      toast('Microphone permission denied or no microphone found. Use a scripted demo call instead.');
    });
  }

  function recordNextChunk(mic) {
    if (!mic.active) return;
    var recorder;
    try {
      recorder = mic.mime ? new MediaRecorder(mic.stream, { mimeType: mic.mime }) : new MediaRecorder(mic.stream);
    } catch (e) {
      toast('Could not start recording in this browser.');
      return;
    }
    mic.recorder = recorder;
    var parts = [];
    recorder.ondataavailable = function (e) { if (e.data && e.data.size) parts.push(e.data); };
    recorder.onstop = function () {
      if (mic.timer) { clearTimeout(mic.timer); mic.timer = null; }
      if (!mic.active) return;
      var blob = new Blob(parts, { type: recorder.mimeType || mic.mime || 'audio/webm' });
      var seq = ++state.seq;
      setSource(null);
      prepareChunkAudio(blob).then(function (chunk) {
        if (!mic.active || state.mode !== 'mic') return;
        requestAnalyze({ kind: 'audio', blob: chunk.blob, audioName: chunk.name, context: state.rollingText || '', callerNumber: state.callerNumber }, seq, 0);
      });
      recordNextChunk(mic);
    };
    recorder.start();
    mic.timer = setTimeout(function () {
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch (e) {}
    }, CHUNK_SECONDS * 1000);
  }

  function prepareChunkAudio(blob) {
    var raw = function () {
      var ext = /ogg/.test(blob.type) ? 'ogg' : 'webm';
      return { blob: blob, name: 'chunk.' + ext };
    };
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (typeof blob.arrayBuffer !== 'function' || !AudioCtx) return Promise.resolve(raw());
    return blob.arrayBuffer().then(function (buf) {
      var ctx = new AudioCtx();
      var decoded = new Promise(function (resolve, reject) {
        var p = ctx.decodeAudioData(buf.slice(0), resolve, reject);
        if (p && p.then) p.then(resolve, reject);
      });
      return decoded.then(function (audio) {
        try { ctx.close(); } catch (e) {}
        var wav = encodeWav(downsampleTo16k(audio.getChannelData(0), audio.sampleRate), 16000);
        return { blob: new Blob([wav], { type: 'audio/wav' }), name: 'chunk.wav' };
      });
    }).catch(raw);
  }

  function downsampleTo16k(samples, inRate) {
    if (inRate === 16000) return samples;
    var ratio = inRate / 16000;
    var outLen = Math.floor(samples.length / ratio);
    var out = new Float32Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var start = Math.floor(i * ratio);
      var end = Math.min(samples.length, Math.floor((i + 1) * ratio));
      var sum = 0, n = 0;
      for (var j = start; j < end; j++) { sum += samples[j]; n++; }
      out[i] = n ? sum / n : 0;
    }
    return out;
  }

  function encodeWav(float32, sampleRate) {
    var buffer = new ArrayBuffer(44 + float32.length * 2);
    var view = new DataView(buffer);
    function writeStr(offset, s) {
      for (var i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + float32.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, float32.length * 2, true);
    var off = 44;
    for (var i = 0; i < float32.length; i++) {
      var s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      off += 2;
    }
    return new Uint8Array(buffer);
  }

  /* ---------------- end call / after screen ---------------- */

  function endCall() {
    clearTimers();
    stopAllMedia();
    if (state.mode) {
      var r = state.lastResult;
      state.lastCall = {
        callerNumber: state.callerNumber || '',
        risk: state.risk || (r && r.risk) || 'low',
        scam_type: r ? r.scam_type : 'unknown',
        tactics: r ? r.tactics.slice() : [],
        red_flags: r ? r.red_flags.slice() : [],
        transcript: state.rollingText.slice(0, 900),
        snippet: r && r.transcript_snippet ? r.transcript_snippet : '',
        time: new Date().toLocaleString(),
        shared: state.shared || null,
        label: state.script ? state.script.label : 'Live microphone call'
      };
    }
    state.mode = null;
    document.body.dataset.risk = 'idle';
    showScreen('after');
    renderAfter();
  }

  function renderAfter() {
    var c = state.lastCall;
    if (!c) return;
    var riskClass = c.risk === 'high' ? 'pill-high' : (c.risk === 'medium' ? 'pill-med' : 'pill-low');
    $('#after-summary').innerHTML =
      '<span class="risk-pill ' + riskClass + '">' + escapeHtml(String(c.risk || 'low').toUpperCase()) + ' risk</span>' +
      '<span><b>' + escapeHtml(c.callerNumber || 'Unknown number') + '</b></span>' +
      '<span>' + escapeHtml(state.engine.labelEn(c.scam_type)) + '</span>' +
      '<span class="muted">' + escapeHtml(c.time) + '</span>';
    state.shared = null;
    state.evidence = null;
    $$('#share-options .share-btn').forEach(function (b) { b.classList.remove('active'); });
    $('#checklist-card').classList.add('hidden');
    $('#evidence-card').classList.add('hidden');
    $('#btn-evidence').disabled = false;
    $('#btn-evidence').textContent = '📄 Create evidence pack';
  }

  function chooseShare(key) {
    state.shared = key;
    if (state.lastCall) state.lastCall.shared = key;
    $$('#share-options .share-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-share') === key);
    });
    var map = {
      nothing: {
        title: 'Nothing shared — good. Lock it in.',
        items: [
          'Do not call back on the same number.',
          'Report the number to PTA (0800-55055) or NCCIA (1799).',
          'Tell your family so they stay alert.'
        ]
      },
      otp: {
        title: 'OTP or PIN shared — act right now',
        items: [
          'Call your bank helpline (021) 111-727-273 and block the card / wallet.',
          'Change your PIN, app password and transaction limits.',
          'Report to NCCIA helpline 1799.',
          'Create the evidence pack below and keep it safe.'
        ]
      },
      money: {
        title: 'Money sent — every minute counts',
        items: [
          'Call your bank / wallet helpline immediately and ask them to block or reverse the transaction.',
          'Keep the transaction ID and screenshots.',
          'Report to NCCIA helpline 1799.',
          'Create the evidence pack below for the complaint.'
        ]
      },
      cnic: {
        title: 'CNIC or personal details shared',
        items: [
          'Write down exactly what details you shared.',
          'Inform your bank if card or account details were shared.',
          'Report to NCCIA helpline 1799.',
          'Watch for unusual SIM or loan activity on your CNIC.'
        ]
      }
    };
    var cfg = map[key] || map.nothing;
    $('#checklist-title').textContent = cfg.title;
    $('#after-checklist').innerHTML = cfg.items.map(function (i) { return '<li>' + escapeHtml(i) + '</li>'; }).join('');
    $('#checklist-card').classList.remove('hidden');
    $('#evidence-card').classList.add('hidden');
  }

  function createEvidence() {
    var c = state.lastCall;
    if (!c) return;
    var btn = $('#btn-evidence');
    btn.disabled = true;
    btn.textContent = 'Building evidence pack…';
    fetch('/api/evidence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ call: Object.assign({}, c, { shared: state.shared }) })
    }).then(function (res) { return res.json(); }).then(function (data) {
      if (!data || !data.ok || !data.text) throw new Error((data && data.error) || 'No evidence text');
      showEvidence(data.text, data.source || 'template');
    }).catch(function () {
      showEvidence('Could not create the evidence pack. Is the Ruko server still running?', 'error');
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '↻ Rebuild pack';
    });
  }

  function showEvidence(text, source) {
    state.evidence = text;
    $('#evidence-box').textContent = text;
    $('#evidence-source').textContent = source === 'gemini' ? 'Complaint drafted by Gemini' : (source === 'template' ? 'Template draft (rules layer)' : 'Error');
    $('#btn-share-evidence').href = 'https://wa.me/?text=' + encodeURIComponent(text.slice(0, 1800));
    $('#evidence-card').classList.remove('hidden');
  }

  function copyText(text, okMsg) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg || 'Copied.'); }).catch(function () { toast('Could not copy — select the text manually.'); });
    } else {
      toast('Clipboard is not available — select the text manually.');
    }
  }

  /* ---------------- guardian sheet ---------------- */

  function callForAlert() {
    if (state.screen === 'after' && state.lastCall) return state.lastCall;
    var r = state.lastResult;
    return {
      callerNumber: state.callerNumber || '',
      risk: state.risk || 'high',
      scam_type: r ? r.scam_type : 'unknown',
      tactics: r ? r.tactics : [],
      red_flags: r ? r.red_flags : [],
      transcript: state.rollingText.slice(0, 300),
      snippet: r && r.transcript_snippet ? r.transcript_snippet : '',
      time: new Date().toLocaleString(),
      shared: null
    };
  }

  function localGuardianMessage(call) {
    var lines = [];
    lines.push('*Ruko Family Alert*');
    lines.push('Your family member is on a call that matches a known scam pattern.');
    lines.push('- Scam type: ' + state.engine.labelEn(call.scam_type));
    lines.push('- Risk: ' + String(call.risk || 'high').toUpperCase());
    lines.push('- Time: ' + (call.time || new Date().toLocaleString()));
    lines.push('- Caller number: ' + (call.callerNumber || 'unknown'));
    var heard = call.snippet || String(call.transcript || '').slice(-140);
    if (heard) lines.push('- What was heard: "' + heard.slice(0, 140) + '"');
    lines.push('');
    lines.push('Call them right now and ask them to hang up. Do not share OTP, PIN or money.');
    lines.push('— Sent via Ruko (prototype)');
    return lines.join('\n');
  }

  function openGuardianSheet() {
    openSheet('sheet-guardian');
    state.guardianMessage = localGuardianMessage(callForAlert());
    $('#guardian-message').textContent = state.guardianMessage;
    updateGuardianLink();
  }

  function updateGuardianLink() {
    var raw = ($('#guardian-number').value || '').trim();
    var digits = raw.replace(/[^0-9]/g, '');
    if (digits.charAt(0) === '0') digits = '92' + digits.slice(1);
    var base = digits.length >= 10 ? 'https://wa.me/' + digits : 'https://wa.me/';
    $('#btn-guardian-wa').href = base + '?text=' + encodeURIComponent(state.guardianMessage || '');
  }

  /* ---------------- sheets ---------------- */

  function openSheet(id) {
    $$('.sheet').forEach(function (s) { s.classList.add('hidden'); });
    var s = document.getElementById(id);
    if (s) s.classList.remove('hidden');
    $('#overlay').classList.remove('hidden');
  }

  function closeSheets() {
    $$('.sheet').forEach(function (s) { s.classList.add('hidden'); });
    $('#overlay').classList.add('hidden');
  }

  /* ---------------- events ---------------- */

  function wireEvents() {
    $('#btn-start-mic').addEventListener('click', startMic);
    $('#btn-end-call').addEventListener('click', endCall);
    $('#btn-after').addEventListener('click', endCall);
    $('#btn-tell-family').addEventListener('click', openGuardianSheet);
    $('#btn-call-back').addEventListener('click', function () { openSheet('sheet-helplines'); });
    $('#btn-helplines').addEventListener('click', function () { openSheet('sheet-helplines'); });
    $('#btn-voice').addEventListener('click', function () { openSheet('sheet-voice'); });

    $$('#share-options .share-btn').forEach(function (b) {
      b.addEventListener('click', function () { chooseShare(b.getAttribute('data-share')); });
    });

    $('#btn-evidence').addEventListener('click', createEvidence);
    $('#btn-new-call').addEventListener('click', function () {
      resetCallState();
      state.lastCall = null;
      state.shared = null;
      showScreen('home');
    });

    $('#btn-copy-evidence').addEventListener('click', function () { copyText(state.evidence, 'Evidence pack copied.'); });
    $('#btn-guardian-copy').addEventListener('click', function () { copyText(state.guardianMessage, 'Guardian message copied.'); });
    $('#guardian-number').addEventListener('input', updateGuardianLink);

    $('#btn-test-urdu').addEventListener('click', function () {
      if (state.voices.urdu) { speakText('او ٹی پی مت بتائیں۔ کال فوری کاٹ دیں۔', 'ur'); return; }
      if (state.health && state.health.gemini) { speakUrduWithGemini('او ٹی پی مت بتائیں۔ کال فوری کاٹ دیں۔', null); return; }
      toast('No Urdu voice installed on this device — the Urdu advice is shown in large text instead.');
    });
    $('#btn-test-english').addEventListener('click', function () {
      speakText('Never share the OTP. Hang up now.', 'en');
    });

    $$('[data-close]').forEach(function (b) { b.addEventListener('click', closeSheets); });
    $('#overlay').addEventListener('click', closeSheets);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheets(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
