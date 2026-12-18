(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RukoRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TACTIC_KEYS = ['urgency', 'fake_authority', 'fear', 'secrecy', 'request_for_otp', 'request_for_money'];
  var TYPE_KEYS = ['fake_bank_wallet', 'fake_bisp_aid', 'fake_pta_fia_police', 'relative_in_trouble', 'prize_lottery', 'spoofed_uan'];

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
      .replace(/[\u200c\u200d]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildMatcher(cues) {
    return (cues || []).map(function (cue) {
      var norm = normalize(cue);
      var isLatin = /^[a-z0-9 ]+$/.test(norm);
      var re;
      if (isLatin) {
        var body = escapeRegex(norm).replace(/ /g, '\\s+');
        re = new RegExp('(^|[^a-z0-9])' + body + '([^a-z0-9]|$)', 'i');
      } else {
        re = new RegExp(escapeRegex(norm), 'i');
      }
      return { cue: cue, re: re };
    });
  }

  function countHits(matchers, text) {
    var hits = 0;
    var seen = {};
    for (var i = 0; i < matchers.length; i++) {
      var m = matchers[i];
      if (seen[m.cue]) continue;
      if (m.re.test(text)) {
        seen[m.cue] = true;
        hits++;
      }
    }
    return hits;
  }

  function prepare(taxonomy) {
    if (!taxonomy || !taxonomy.scam_types || !taxonomy.tactics) {
      throw new Error('RukoRules.prepare: taxonomy with scam_types and tactics is required');
    }
    var tacticKeys = Object.keys(taxonomy.tactics);
    var typeKeys = Object.keys(taxonomy.scam_types);
    var compiled = { tactics: {}, types: {} };
    tacticKeys.forEach(function (k) {
      compiled.tactics[k] = buildMatcher(taxonomy.tactics[k].cues);
    });
    typeKeys.forEach(function (k) {
      var t = taxonomy.scam_types[k];
      compiled.types[k] = { strong: buildMatcher(t.strong), weak: buildMatcher(t.weak) };
    });
    var uanRe = new RegExp(taxonomy.uan_number_pattern || '^111[\\s-]?\\d{3}[\\s-]?\\d{3}$');

    function isUAN(callerNumber) {
      if (!callerNumber) return false;
      var n = String(callerNumber).trim();
      return uanRe.test(n) || /^111\d{6}$/.test(n.replace(/[\s-]/g, ''));
    }

    function labelEn(key) {
      if (key === 'none') return 'No scam pattern (normal call)';
      if (!key || !taxonomy.scam_types[key]) return 'Unknown';
      return taxonomy.scam_types[key].label_en;
    }

    function tacticLabel(key) {
      if (!key || !taxonomy.tactics[key]) return key;
      return taxonomy.tactics[key].label_en;
    }

    function adviceFor(risk, scamType, tactics) {
      var has = function (k) { return tactics.indexOf(k) !== -1; };
      if (risk === 'low') {
        return { ur: 'کال معمول کی لگ رہی ہے۔ محتاط رہیں۔', en: 'This looks like a normal call. Stay alert.' };
      }
      if (has('request_for_otp')) {
        return { ur: 'او ٹی پی مت بتائیں۔ کال فوری کاٹ دیں۔', en: 'Never share the OTP. Hang up now.' };
      }
      if (scamType === 'relative_in_trouble') {
        if (has('request_for_money')) {
          return { ur: 'پیسے مت بھیجیں۔ رشتہ دار کو خود کال کریں۔', en: 'Do not send money. Call your relative yourself.' };
        }
        return { ur: 'کال کاٹ کر رشتہ دار کو خود کال کریں۔', en: 'Hang up and call your relative yourself.' };
      }
      if (scamType === 'prize_lottery') {
        if (has('request_for_money')) {
          return { ur: 'کوئی فیس مت دیں۔ کال کاٹ دیں۔', en: 'Do not pay any fee. Hang up now.' };
        }
        return { ur: 'انعام کے لیے فیس مت دیں۔ کال کاٹ دیں۔', en: 'Never pay a fee for a prize. Hang up.' };
      }
      if (scamType === 'fake_pta_fia_police' || ((!scamType || scamType === 'unknown' || scamType === 'none') && has('fear') && !has('request_for_money') && !has('request_for_otp'))) {
        return { ur: 'دھمکی جعلی ہے۔ کال کاٹ دیں۔', en: 'The threat is fake. Hang up now.' };
      }
      if (scamType === 'fake_bisp_aid' && !has('request_for_money')) {
        return { ur: 'کال کاٹ دیں۔ امداد دفتر سے تصدیق کریں۔', en: 'Hang up. Verify aid at the official office.' };
      }
      if (has('request_for_money')) {
        return { ur: 'پیسے مت بھیجیں۔ کال کاٹ کر بینک سے بات کریں۔', en: 'Do not send money. Hang up and call your bank.' };
      }
      if (scamType === 'spoofed_uan') {
        return { ur: 'یہ کال جعلی ہے۔ نمبر خود ملائیں۔', en: 'This call is fake. Dial the official number yourself.' };
      }
      if (scamType === 'fake_bisp_aid') {
        return { ur: 'کال کاٹ دیں۔ امداد دفتر سے تصدیق کریں۔', en: 'Hang up. Verify aid at the official office.' };
      }
      return { ur: 'کوئی ذاتی معلومات یا پیسے نہ دیں۔', en: 'Do not share personal details or money.' };
    }

    function analyze(text, opts) {
      opts = opts || {};
      var norm = normalize(text);
      var callerNumber = opts.callerNumber || '';

      var tacticHits = {};
      var tactics = [];
      TACTIC_KEYS.forEach(function (k) {
        var n = compiled.tactics[k] ? countHits(compiled.tactics[k], norm) : 0;
        if (n > 0) { tacticHits[k] = n; tactics.push(k); }
      });

      var bestType = null;
      var bestScore = 0;
      typeKeys.forEach(function (k) {
        if (!compiled.types[k]) return;
        var s = countHits(compiled.types[k].strong, norm);
        var w = countHits(compiled.types[k].weak, norm);
        if (s >= 1 || w >= 2) {
          var score = s * 3 + w;
          if (score > bestScore) { bestScore = score; bestType = k; }
        }
      });

      var uan = isUAN(callerNumber);
      if (!bestType && uan) bestType = 'spoofed_uan';

      var has = function (k) { return !!tacticHits[k]; };
      var socEng = ['urgency', 'fake_authority', 'fear', 'secrecy'].filter(has).length;

      var risk = 'low';
      if (bestType) {
        if (has('request_for_otp') || has('request_for_money') || has('fear') || has('secrecy') ||
            (has('urgency') && has('fake_authority')) || socEng >= 3) {
          risk = 'high';
        } else {
          risk = 'medium';
        }
      } else if (has('request_for_otp') && (has('fake_authority') || has('urgency') || has('fear') || has('secrecy'))) {
        risk = 'high';
      } else if (has('request_for_otp') || has('request_for_money') || tactics.length >= 2) {
        risk = 'medium';
      }
      if (uan && risk !== 'high') risk = 'medium';

      var advice = adviceFor(risk, bestType, tactics);

      var flags = [];
      if (has('request_for_otp')) flags.push('Asks for OTP, PIN or card code');
      if (has('request_for_money')) flags.push('Asks to send money or pay a fee');
      if (has('secrecy')) flags.push('Asks you to keep the call secret');
      if (has('fear')) flags.push('Uses threats of blocking or arrest');
      if (bestType && bestType !== 'spoofed_uan') flags.push('Matches a known ' + labelEn(bestType).toLowerCase() + ' pattern');
      if (uan) flags.push('Caller number looks like a UAN helpline — PTA says these never make outgoing calls');
      if (has('urgency')) flags.push('Pushes you to act immediately');
      if (has('fake_authority')) flags.push('Claims to be from a bank or official department');
      flags = flags.slice(0, 5);

      var conf = 0.5 + 0.07 * (tactics.length + (bestType && bestType !== 'spoofed_uan' ? 2 : 0) + (uan ? 1 : 0));
      conf = Math.round(Math.max(0.5, Math.min(0.9, conf)) * 100) / 100;

      return {
        transcript_snippet: String(text || '').trim().slice(-160),
        risk: risk,
        scam_type: bestType || 'none',
        tactics: tactics,
        red_flags: flags,
        advice_urdu: advice.ur,
        advice_english: advice.en,
        alert_guardian: risk === 'high',
        confidence: risk === 'low' && !bestType && tactics.length === 0 ? 0.6 : conf
      };
    }

    return {
      analyze: analyze,
      adviceFor: adviceFor,
      isUAN: isUAN,
      labelEn: labelEn,
      tacticLabel: tacticLabel
    };
  }

  return {
    prepare: prepare,
    normalize: normalize,
    TACTIC_KEYS: TACTIC_KEYS,
    TYPE_KEYS: TYPE_KEYS
  };
});
