/* vosk-asr.js — локальное офлайн-распознавание русской речи в браузере (Vosk WASM).
 * Модель (~45 МБ) скачивается один раз с того же домена и кэшируется в Cache API.
 * Используется автоматически, если встроенный SpeechRecognition браузера недоступен
 * (например, в Яндекс Браузере при ошибке network). */
(function (global) {
  'use strict';

  var VOSK_SCRIPT = 'vendor/vosk.js';
  var MODEL_URL = 'models/vosk-model-small-ru-0.22.tar.gz';
  var CACHE_NAME = 'speech-trainer-vosk-v1';

  var scriptPromise = null;
  var modelPromise = null;
  var loadedModel = null;

  var active = false;
  var owner = null;
  var ctx = null;
  var stream = null;
  var source = null;
  var proc = null;
  var sink = null;
  var rec = null;
  var committed = '';
  var sessionId = 0;

  function loadScript() {
    if (global.Vosk && typeof global.Vosk.createModel === 'function') return Promise.resolve();
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = VOSK_SCRIPT;
      s.async = true;
      s.onload = function () {
        if (global.Vosk && typeof global.Vosk.createModel === 'function') resolve();
        else reject(new Error('Vosk library did not initialize'));
      };
      s.onerror = function () { scriptPromise = null; reject(new Error('Не удалось загрузить модуль распознавания')); };
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  async function fetchModelBlobUrl(onProgress) {
    var cache = null;
    try { if (global.caches && global.caches.open) cache = await global.caches.open(CACHE_NAME); } catch (e) { cache = null; }
    if (cache) {
      try {
        var hit = await cache.match(MODEL_URL);
        if (hit && hit.ok) {
          if (onProgress) onProgress({ phase: 'init', loadedMB: 45, totalMB: 45, pct: 100 });
          var cachedBlob = await hit.blob();
          return URL.createObjectURL(cachedBlob);
        }
      } catch (e) { /* ignore cache miss */ }
    }

    var resp = await fetch(MODEL_URL);
    if (!resp.ok) throw new Error('Не удалось скачать словарь речи (HTTP ' + resp.status + ')');
    var total = +(resp.headers.get('content-length') || 46236816);
    var totalMB = Math.max(1, Math.round(total / (1024 * 1024)));

    if (!resp.body || !resp.body.getReader) {
      if (onProgress) onProgress({ phase: 'download', loadedMB: 0, totalMB: totalMB, pct: 10 });
      var blob0 = await resp.blob();
      if (cache) { try { await cache.put(MODEL_URL, new Response(blob0)); } catch (e) { /* ignore */ } }
      if (onProgress) onProgress({ phase: 'init', loadedMB: totalMB, totalMB: totalMB, pct: 100 });
      return URL.createObjectURL(blob0);
    }

    var reader = resp.body.getReader();
    var chunks = [];
    var loaded = 0;
    var lastReport = 0;
    while (true) {
      var step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      loaded += step.value.byteLength;
      var now = performance.now();
      if (onProgress && (now - lastReport > 120 || loaded >= total)) {
        lastReport = now;
        var loadedMB = Math.min(totalMB, Math.round(loaded / (1024 * 1024)));
        onProgress({ phase: 'download', loadedMB: loadedMB, totalMB: totalMB, pct: Math.min(99, Math.round((loaded / total) * 100)) });
      }
    }
    var blob = new Blob(chunks, { type: 'application/gzip' });
    if (cache) { try { await cache.put(MODEL_URL, new Response(blob, { headers: { 'Content-Type': 'application/gzip' } })); } catch (e) { /* ignore */ } }
    if (onProgress) onProgress({ phase: 'init', loadedMB: totalMB, totalMB: totalMB, pct: 100 });
    return URL.createObjectURL(blob);
  }

  function ensureModel(onProgress) {
    if (loadedModel) return Promise.resolve(loadedModel);
    if (modelPromise) return modelPromise;
    modelPromise = (async function () {
      try {
        if (onProgress) onProgress({ phase: 'download', loadedMB: 0, totalMB: 45, pct: 2 });
        await loadScript();
        var blobUrl = await fetchModelBlobUrl(onProgress);
        var model = await global.Vosk.createModel(blobUrl);
        try { URL.revokeObjectURL(blobUrl); } catch (e) { /* ignore */ }
        loadedModel = model;
        return model;
      } catch (err) {
        modelPromise = null;
        throw err;
      }
    })();
    return modelPromise;
  }

  function teardown() {
    try { if (proc) { proc.onaudioprocess = null; proc.disconnect(); } } catch (e) { /* ignore */ }
    try { if (source) source.disconnect(); } catch (e) { /* ignore */ }
    try { if (sink) sink.disconnect(); } catch (e) { /* ignore */ }
    try { if (rec && rec.remove) rec.remove(); } catch (e) { /* ignore */ }
    if (stream) { try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ } }
    if (ctx) { try { ctx.close(); } catch (e) { /* ignore */ } }
    proc = null; source = null; sink = null; rec = null; stream = null; ctx = null;
  }

  async function start(o) {
    stop();
    owner = o;
    active = true;
    committed = '';
    var myId = ++sessionId;

    var AC = global.AudioContext || global.webkitAudioContext;
    if (!global.navigator || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !AC) {
      active = false;
      if (owner && owner.onError) owner.onError('Браузер не поддерживает запись с микрофона.', 'not-supported');
      return;
    }

    // Запрашиваем микрофон сразу, пока активен клик пользователя
    var micStream;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } });
    } catch (e1) {
      var n1 = e1 && e1.name;
      if (n1 === 'NotAllowedError' || n1 === 'PermissionDeniedError' || n1 === 'SecurityError') {
        active = false;
        if (owner && owner.onError) owner.onError('Доступ к микрофону запрещён. Разрешите его в браузере или выберите «Автотемп».', 'not-allowed');
        return;
      }
      if (n1 === 'NotFoundError' || n1 === 'DevicesNotFoundError') {
        active = false;
        if (owner && owner.onError) owner.onError('Микрофон не найден. Подключите его или выберите «Автотемп».', 'audio-capture');
        return;
      }
      try { micStream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (e2) {
        active = false;
        if (owner && owner.onError) owner.onError('Не удалось открыть микрофон.', 'audio-capture');
        return;
      }
    }

    if (!active || myId !== sessionId) {
      try { micStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
      return;
    }

    var model;
    try {
      model = await ensureModel(function (p) {
        if (active && myId === sessionId && owner && owner.onProgress) owner.onProgress(p);
      });
    } catch (err) {
      try { micStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
      if (!active || myId !== sessionId) return;
      active = false;
      if (owner && owner.onError) owner.onError((err && err.message) || 'Не удалось загрузить локальный словарь речи.', 'vosk-load-error');
      return;
    }

    if (!active || myId !== sessionId) {
      try { micStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
      return;
    }

    try {
      stream = micStream;
      ctx = new AC();
      if (ctx.state === 'suspended') { try { await ctx.resume(); } catch (e) { /* ignore */ } }
      var sr = ctx.sampleRate || 48000;
      rec = attachRec(model, sr, myId);

      source = ctx.createMediaStreamSource(stream);
      proc = ctx.createScriptProcessor(4096, 1, 1);
      var gateDb = (o && typeof o.noiseDb === "number" && isFinite(o.noiseDb)) ? Math.max(-52, Math.min(-32, o.noiseDb + 7)) : -45;
      var gateRms = Math.pow(10, gateDb / 20);
      var hangUntil = 0;
      proc.onaudioprocess = function (ev) {
        if (!active || !rec || myId !== sessionId) return;
        var ch = ev.inputBuffer.getChannelData(0);
        var sum = 0;
        for (var i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
        var rms = Math.sqrt(sum / ch.length);
        var now = performance.now();
        if (rms >= gateRms) hangUntil = now + 350;
        if (now > hangUntil) return;
        try { rec.acceptWaveform(ev.inputBuffer); } catch (e) { /* ignore */ }
      };
      sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(proc);
      proc.connect(sink);
      sink.connect(ctx.destination);

      if (owner && owner.onReady) owner.onReady();
    } catch (err2) {
      teardown();
      active = false;
      if (owner && owner.onError) owner.onError('Ошибка запуска локального распознавания: ' + (err2 && err2.message || err2), 'vosk-start-error');
    }
  }

  function attachRec(model, sr, myId) {
    var r = new model.KaldiRecognizer(sr);
    r.on('result', function (m) {
      if (!active || myId !== sessionId || rec !== r) return;
      var t = m && m.result && m.result.text ? m.result.text.trim() : '';
      if (t) committed = committed ? committed + ' ' + t : t;
      if (owner && owner.onText && committed) owner.onText(committed);
    });
    r.on('partialresult', function (m) {
      if (!active || myId !== sessionId || rec !== r) return;
      var p = m && m.result && m.result.partial ? m.result.partial.trim() : '';
      var full = committed ? (p ? committed + ' ' + p : committed) : p;
      if (owner && owner.onText && full) owner.onText(full);
    });
    return r;
  }

  function resetBase() {
    committed = '';
    if (active && loadedModel && ctx) {
      var old = rec;
      rec = attachRec(loadedModel, ctx.sampleRate || 48000, sessionId);
      try { if (old && old.remove) old.remove(); } catch (e) { /* ignore */ }
    }
  }

  function stop() {
    active = false;
    sessionId++;
    committed = '';
    teardown();
  }

  global.VoskASR = {
    start: start,
    stop: stop,
    resetBase: resetBase,
    isLoaded: function () { return !!loadedModel; },
    isOn: function () { return active; }
  };
})(window);
