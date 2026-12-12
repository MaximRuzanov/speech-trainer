/* audio-engine.js — микрофонный движок «Тренажёра дыхания и плавной речи».
   Всё считается локально в браузере (Web Audio API), звук никуда не отправляется.
   Уровень считается в децибелах (логарифмическая шкала), чтобы тихое дыхание было видно и пересекало порог. */
(function (global) {
  'use strict';

  var DB_MIN = -65, DB_MAX = -10;           // шкала индикатора: -65 дБ .. -10 дБ → 0..100%
  var THR_DB_MIN = -62, THR_DB_MAX = -15;   // диапазон порога (чувствительность 100 → -62 дБ, 0 → -15 дБ)
  var HYST_DB = 3;                          // гистерезис: выключение на 3 дБ ниже порога
  var GRACE_MS = 200;                       // «окно прощения» микро-пауз (180–250 мс)
  var CAL_SKIP_MS = 400;                    // отбрасываем щелчок/стук нажатия в начале калибровки
  var SPIKE_DB = -9;                        // только экстремальный уровень / клиппинг
  var SPIKE_HOLD_MS = 400;
  var MANUAL_LEVEL = 0.6, MANUAL_THRESHOLD = 0.3;
  var WINDOW = 45;

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function dbToLevel(db) { return clamp((db - DB_MIN) / (DB_MAX - DB_MIN), 0, 1); }
  function rmsToDb(rms) { return 20 * Math.log10(Math.max(rms, 1e-7)); }
  function thrDbFromSensitivity(s) { return THR_DB_MAX - (THR_DB_MAX - THR_DB_MIN) * clamp(s, 0, 100) / 100; }
  function sensitivityFromThrDb(db) { return clamp(Math.round((THR_DB_MAX - db) / (THR_DB_MAX - THR_DB_MIN) * 100), 0, 100); }
  function percentile(arr, p) {
    if (!arr.length) return DB_MIN;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    return a[clamp(Math.floor(p * (a.length - 1)), 0, a.length - 1)];
  }

  function explainError(err) {
    var n = err && err.name;
    if (n === 'UnsupportedError') return 'Браузер не даёт доступ к микрофону (нужен безопасный адрес https://). Используйте режим «Без микрофона».';
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError')
      return 'Доступ к микрофону запрещён. Разрешите его в настройках браузера (iPhone: Настройки → Safari → Микрофон, или «аА» в адресной строке → Настройки веб-сайта) и нажмите «Включить микрофон» ещё раз — или перейдите в режим «Без микрофона».';
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return 'Микрофон не найден. Подключите его или используйте режим «Без микрофона».';
    if (n === 'NotReadableError' || n === 'TrackStartError') return 'Микрофон занят другим приложением. Закройте его и попробуйте снова — или используйте режим «Без микрофона».';
    if (n === 'AbortError') return 'Запуск микрофона был прерван. Попробуйте ещё раз.';
    return 'Не удалось включить микрофон. Попробуйте ещё раз или перейдите в режим «Без микрофона».';
  }

  function BreathEngine() {
    this.mode = 'mic';
    this.ctx = null; this.stream = null; this.source = null; this.analyser = null; this.sink = null;
    this.fbuf = null; this.bbuf = null; this.useFloat = true;
    this.micOn = false;
    this.sensitivity = 60;
    this.thresholdDb = thrDbFromSensitivity(60);
    this.manualHold = false;
    this.subs = []; this.interruptSubs = []; this.statusSubs = [];
    this.calibration = null;
    this.trackLabel = '';
    this._db = DB_MIN; this._level = 0; this._raw = 0;
    this._above = false; this._active = false; this._lastAboveAt = -1e9; this._startedAt = 0;
    this._spikeUntil = 0; this._win = []; this._smooth = 100; this._penalty = 0; this._lastDuration = 0;
    this._last = 0; this._raf = 0; this._zeroSince = 0; this._rebuilt = false; this._signalSeen = false;
    this._m = this._metrics(0, 0, false);
    var self = this;
    this._tick = function () { self._frame(); };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) self._resume(); });
    }
  }
  BreathEngine.prototype.explainError = explainError;
  BreathEngine.prototype.isSupported = function () {
    return !!(global.navigator && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (global.AudioContext || global.webkitAudioContext));
  };
  BreathEngine.prototype.onStatus = function (fn) { this.statusSubs.push(fn); };
  BreathEngine.prototype._emitStatus = function (text) { this.statusSubs.forEach(function (f) { try { f(text); } catch (e) { /* ignore */ } }); };
  BreathEngine.prototype._resume = function () {
    if (this.ctx && this.ctx.state !== 'running' && this.ctx.resume) { try { return this.ctx.resume(); } catch (e) { /* ignore */ } }
    return null;
  };

  BreathEngine.prototype._buildGraph = function () {
    var ctx = this.ctx;
    this.source = ctx.createMediaStreamSource(this.stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this.source.connect(this.analyser);
    // «тихий» выход в destination: граф гарантированно обрабатывается (Safari/Chrome), звук в динамики не идёт
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.analyser.connect(this.sink);
    this.sink.connect(ctx.destination);
    this.useFloat = typeof this.analyser.getFloatTimeDomainData === 'function';
    this.fbuf = new Float32Array(this.analyser.fftSize);
    this.bbuf = new Uint8Array(this.analyser.fftSize);
  };
  BreathEngine.prototype._teardownGraph = function () {
    try { if (this.source) this.source.disconnect(); } catch (e) { /* ignore */ }
    try { if (this.analyser) this.analyser.disconnect(); } catch (e) { /* ignore */ }
    try { if (this.sink) this.sink.disconnect(); } catch (e) { /* ignore */ }
    this.source = null; this.analyser = null; this.sink = null;
  };

  /* Вызывать прямо из обработчика клика/тапа (требование iOS Safari). */
  BreathEngine.prototype.start = async function () {
    if (this.micOn) return { ok: true };
    if (!this.isSupported()) return { ok: false, error: explainError({ name: 'UnsupportedError' }), name: 'UnsupportedError' };
    var AC = global.AudioContext || global.webkitAudioContext;
    try {
      if (!this.ctx || this.ctx.state === 'closed') this.ctx = new AC();
      var pending = this._resume();                // в рамках жеста пользователя
      var stream;
      try {
        // noiseSuppression:false критично — иначе браузер вырезает ровное «ффф/шшш» как фон.
        // autoGainControl:true — тихое дыхание усиливается и уверенно видно.
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
      } catch (e1) {
        var n1 = e1 && e1.name;
        if (n1 === 'NotAllowedError' || n1 === 'SecurityError' || n1 === 'PermissionDeniedError' || n1 === 'NotFoundError' || n1 === 'DevicesNotFoundError') throw e1;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      if (pending && pending.then) { try { await pending; } catch (e2) { /* ignore */ } }
      if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e3) { /* ignore */ } }
      this.stream = stream;
      try { var tr = stream.getAudioTracks ? stream.getAudioTracks()[0] : null; this.trackLabel = tr && tr.label || ''; } catch (e4) { this.trackLabel = ''; }
      this._buildGraph();
      this.micOn = true; this.mode = 'mic';
      this._zeroSince = 0; this._rebuilt = false; this._signalSeen = false;
      this._resetSignal();
      this._ensureLoop();
      return { ok: true, ctxState: this.ctx.state };
    } catch (err) {
      this._releaseMic();
      return { ok: false, error: explainError(err), name: err && err.name };
    }
  };

  BreathEngine.prototype._releaseMic = function () {
    this._teardownGraph();
    if (this.stream) { try { this.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ } }
    this.stream = null; this.micOn = false;
  };
  BreathEngine.prototype.stopMic = function () {
    this._releaseMic();
    if (this.calibration) { var c = this.calibration; this.calibration = null; if (c.reject) c.reject(new Error('Микрофон выключен.')); }
    this._resetSignal();
  };
  BreathEngine.prototype.setMode = function (mode) {
    this.mode = mode === 'manual' ? 'manual' : 'mic';
    if (this.mode === 'manual') this.stopMic();
    this.manualHold = false;
    this._resetSignal();
    this._ensureLoop();
  };
  BreathEngine.prototype.setManualHold = function (v) { this.manualHold = !!v; this._ensureLoop(); };
  BreathEngine.prototype.setSensitivity = function (s) {
    this.sensitivity = clamp(+s || 0, 0, 100);
    this.thresholdDb = thrDbFromSensitivity(this.sensitivity);
  };
  BreathEngine.prototype.getThresholdLevel = function () { return this.mode === 'manual' ? MANUAL_THRESHOLD : dbToLevel(this.thresholdDb); };

  /* Калибровка тишины: 2 с; первые 400 мс отбрасываются, шум = медиана (устойчиво к щелчку/кашлю). */
  BreathEngine.prototype.calibrate = function (ms, onProgress) {
    var self = this;
    ms = ms || 2000;
    return new Promise(function (resolve, reject) {
      if (!self.micOn) { reject(new Error('Сначала включите микрофон.')); return; }
      self._resetSignal();
      self.calibration = { start: performance.now(), ms: ms, samples: [], onProgress: onProgress, resolve: resolve, reject: reject };
      self._ensureLoop();
    });
  };

  BreathEngine.prototype.subscribe = function (fn) {
    this.subs.push(fn); var self = this; this._ensureLoop();
    return function () { self.subs = self.subs.filter(function (f) { return f !== fn; }); };
  };
  BreathEngine.prototype.onInterrupt = function (fn) {
    this.interruptSubs.push(fn); var self = this;
    return function () { self.interruptSubs = self.interruptSubs.filter(function (f) { return f !== fn; }); };
  };
  BreathEngine.prototype.getMetrics = function () { return this._m; };
  BreathEngine.prototype.resetSmoothness = function () { this._smooth = 100; this._penalty = 0; this._win.length = 0; };
  BreathEngine.prototype._ensureLoop = function () {
    if (!this._raf && typeof requestAnimationFrame === 'function') { this._raf = requestAnimationFrame(this._tick); }
  };
  BreathEngine.prototype._resetSignal = function () {
    this._above = false; this._active = false; this._lastAboveAt = -1e9; this._spikeUntil = 0; this._win.length = 0;
  };

  /* Возвращает { db, peak } или null, если сигнала нет. */
  BreathEngine.prototype._readMic = function () {
    var an = this.analyser; if (!an) return null;
    var sum = 0, peak = 0, i, v, n = an.fftSize;
    if (this.useFloat) {
      an.getFloatTimeDomainData(this.fbuf);
      var f = this.fbuf;
      for (i = 0; i < n; i++) { v = f[i]; sum += v * v; v = v < 0 ? -v : v; if (v > peak) peak = v; }
    } else {
      an.getByteTimeDomainData(this.bbuf);
      var b = this.bbuf;
      for (i = 0; i < n; i++) { v = (b[i] - 128) / 128; sum += v * v; v = v < 0 ? -v : v; if (v > peak) peak = v; }
    }
    return { rms: Math.sqrt(sum / n), peak: peak };
  };

  BreathEngine.prototype._frame = function () {
    this._raf = 0;
    var now = performance.now();
    var dt = this._last ? (now - this._last) / 1000 : 1 / 60;
    this._last = now;
    if (dt > 0.25) dt = 1 / 60;
    var manual = this.mode === 'manual';
    var rawDb = DB_MIN - 10, peak = 0, rawLevel = 0;

    if (manual) {
      rawLevel = this.manualHold ? MANUAL_LEVEL : 0;
    } else if (this.micOn) {
      if (this.ctx && this.ctx.state === 'suspended') this._resume();
      var r = this._readMic();
      if (r) {
        rawDb = rmsToDb(r.rms); peak = r.peak; rawLevel = dbToLevel(rawDb);
        // сторож: если браузер отдаёт абсолютный ноль >1.5 с — пересобираем граф один раз
        if (r.rms === 0) {
          if (!this._zeroSince) this._zeroSince = now;
          else if (now - this._zeroSince > 1500 && !this._signalSeen) {
            if (!this._rebuilt) { this._rebuilt = true; this._zeroSince = 0; this._teardownGraph(); try { this._buildGraph(); this._resume(); } catch (e) { /* ignore */ } }
            else if (now - this._zeroSince > 1500) { this._emitStatus('Браузер не передаёт звук с микрофона. Проверьте, что микрофон не выключен и не занят, затем выключите и снова включите его.'); this._zeroSince = now + 1e9; }
          }
        } else { this._zeroSince = 0; this._signalSeen = true; }
      }
    }
    this._raw = rawLevel;
    var tau = rawLevel > this._level ? 0.035 : 0.1;
    this._level += (rawLevel - this._level) * (1 - Math.exp(-dt / tau));
    if (this._level < 0.0005) this._level = 0;
    this._db = DB_MIN + this._level * (DB_MAX - DB_MIN);

    var cal = this.calibration, calibrating = false;
    if (cal) {
      calibrating = true;
      var el = now - cal.start;
      if (el > CAL_SKIP_MS) cal.samples.push(rawDb);
      var p = clamp(el / cal.ms, 0, 1);
      if (cal.onProgress) { try { cal.onProgress(p); } catch (e) { /* ignore */ } }
      if (p >= 1) {
        var med = percentile(cal.samples, 0.4);
        var p80 = percentile(cal.samples, 0.8);
        var thr = clamp(Math.max(med + 8, p80 + 3), THR_DB_MIN, -25);
        this.thresholdDb = thr;
        this.sensitivity = sensitivityFromThrDb(thr);
        this.calibration = null; calibrating = false;
        cal.resolve({ noiseDb: med, thresholdDb: thr, sensitivity: this.sensitivity, samples: cal.samples.length });
      }
    }

    var thrLevel = this.getThresholdLevel();
    var offLevel = manual ? thrLevel * 0.85 : dbToLevel(this.thresholdDb - HYST_DB);
    var interrupted = false;
    this._above = calibrating ? false : this._level > (this._above ? offLevel : thrLevel);
    if (this._above) this._lastAboveAt = now;

    if (!manual && !calibrating && this.micOn && (rawDb > SPIKE_DB || peak > 0.99)) this._spikeUntil = now + SPIKE_HOLD_MS;
    var spike = now < this._spikeUntil;

    var act = this._above || (this._active && (now - this._lastAboveAt) <= GRACE_MS);
    if (act && !this._active) { this._startedAt = now; this._win.length = 0; }
    if (!act && this._active) {
      interrupted = true;
      this._lastDuration = Math.max(0, (this._lastAboveAt - this._startedAt) / 1000);
      this._penalty = Math.min(0.6, this._penalty + 0.2);
    }
    this._active = act;

    if (manual) this._smooth = 100;
    else if (act && now - this._startedAt > 250) {
      this._win.push(this._level);
      if (this._win.length > WINDOW) this._win.shift();
      if (this._win.length >= 15) {
        var m = 0, k, s2 = 0;
        for (k = 0; k < this._win.length; k++) m += this._win[k];
        m /= this._win.length;
        for (k = 0; k < this._win.length; k++) s2 += (this._win[k] - m) * (this._win[k] - m);
        var cv = m > 0.001 ? Math.sqrt(s2 / this._win.length) / m : 1;
        var target = 100 * (1 - clamp(cv / 0.35, 0, 1)) * (1 - this._penalty);
        this._smooth += (target - this._smooth) * (1 - Math.exp(-dt / 0.5));
      }
    }
    this._penalty = Math.max(0, this._penalty - 0.1 * dt);

    var metrics = this._metrics(dt, now, interrupted);
    metrics.tooLoudSpike = spike;
    metrics.calibrating = calibrating;
    this._m = metrics;
    if (interrupted) for (var i = 0; i < this.interruptSubs.length; i++) { try { this.interruptSubs[i](this._lastDuration, metrics); } catch (e) { /* ignore */ } }
    var subs = this.subs.slice();
    for (var j = 0; j < subs.length; j++) { try { subs[j](metrics); } catch (e) { if (global.console) console.error(e); } }
    this._ensureLoop();
  };

  BreathEngine.prototype._metrics = function (dt, now, interrupted) {
    var manual = this.mode === 'manual';
    var thrLevel = this.getThresholdLevel();
    return {
      mode: this.mode, micOn: this.micOn, ctxState: this.ctx ? this.ctx.state : 'none',
      level: this._level, rawLevel: this._raw, db: this._db,
      threshold: thrLevel, thresholdDb: manual ? null : this.thresholdDb,
      // насколько сигнал выше порога: 0 у порога, 1 — сильный выдох (~+25 дБ)
      strength: this._active ? clamp((this._level - thrLevel) / (manual ? 0.5 : 25 / (DB_MAX - DB_MIN)), 0, 1) : 0,
      aboveThreshold: this._above, active: this._active,
      tooLoudSpike: false, calibrating: false,
      continuousDuration: this._active ? (now - this._startedAt) / 1000 : 0,
      smoothnessScore: Math.round(clamp(this._smooth, 0, 100)),
      lastDuration: this._lastDuration, interrupted: !!interrupted, dt: dt, t: now
    };
  };

  BreathEngine.GRACE_MS = GRACE_MS;
  BreathEngine.dbToLevel = dbToLevel;
  BreathEngine.thrDbFromSensitivity = thrDbFromSensitivity;
  global.BreathEngine = BreathEngine;
  global.AudioEngine = new BreathEngine();
})(typeof window !== 'undefined' ? window : globalThis);
