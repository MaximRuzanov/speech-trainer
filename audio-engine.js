/* audio-engine.js — микрофонный движок «Тренажёра дыхания и плавной речи».
   Всё считается локально в браузере (Web Audio API), звук никуда не отправляется. */
(function (global) {
  'use strict';

  var DB_MIN = -72, DB_MAX = -12;          // диапазон нормализации уровня, дБ
  var GRACE_MS = 180;                       // «окно прощения» микро-пауз
  var SPIKE_LEVEL = 0.93;                   // слишком резкий/громкий выдох
  var SPIKE_HOLD_MS = 500;
  var MANUAL_THRESHOLD = 0.3;
  var WINDOW = 45;                          // кадров для оценки ровности

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rmsToLevel(rms) {
    var db = 20 * Math.log10(Math.max(rms, 1e-6));
    return clamp((db - DB_MIN) / (DB_MAX - DB_MIN), 0, 1);
  }
  function thresholdFromSensitivity(s) { return 0.9 - 0.85 * clamp(s, 0, 100) / 100; }
  function sensitivityFromThreshold(t) { return clamp(Math.round((0.9 - t) / 0.85 * 100), 0, 100); }

  function explainError(err) {
    var n = err && err.name;
    if (n === 'UnsupportedError') {
      return 'Браузер не даёт доступ к микрофону (нужен безопасный адрес https://). Используйте режим «Без микрофона».';
    }
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') {
      return 'Доступ к микрофону запрещён. Разрешите его в настройках браузера (iPhone: Настройки → Safari → Микрофон) и нажмите «Включить микрофон» ещё раз — или перейдите в режим «Без микрофона».';
    }
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError') {
      return 'Микрофон не найден. Подключите его или используйте режим «Без микрофона».';
    }
    if (n === 'NotReadableError' || n === 'TrackStartError') {
      return 'Микрофон занят другим приложением. Закройте его и попробуйте снова — или используйте режим «Без микрофона».';
    }
    if (n === 'AbortError') {
      return 'Запуск микрофона был прерван. Попробуйте ещё раз.';
    }
    return 'Не удалось включить микрофон. Попробуйте ещё раз или перейдите в режим «Без микрофона».';
  }

  function BreathEngine() {
    this.mode = 'mic';                 // 'mic' | 'manual'
    this.ctx = null;
    this.stream = null;
    this.source = null;
    this.analyser = null;
    this.buf = null;
    this.micOn = false;
    this.sensitivity = 50;
    this.threshold = thresholdFromSensitivity(50);
    this.manualHold = false;
    this.subs = [];
    this.interruptSubs = [];
    this.calibration = null;

    this._level = 0;
    this._raw = 0;
    this._above = false;
    this._active = false;
    this._lastAboveAt = -1e9;
    this._startedAt = 0;
    this._spikeUntil = 0;
    this._win = [];
    this._smooth = 100;
    this._penalty = 0;
    this._lastDuration = 0;
    this._last = 0;
    this._raf = 0;
    this._m = this._metrics(0, 0, false);

    var self = this;
    this._tick = function (ts) { self._frame(ts); };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && self.ctx && self.ctx.state !== 'running') {
          try { self.ctx.resume(); } catch (e) { /* ignore */ }
        }
      });
    }
  }

  BreathEngine.prototype.explainError = explainError;

  BreathEngine.prototype.isSupported = function () {
    return !!(global.navigator && navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
      (global.AudioContext || global.webkitAudioContext));
  };

  /* Запускать из обработчика клика/тапа (требование iOS Safari). */
  BreathEngine.prototype.start = async function () {
    if (this.micOn) return { ok: true };
    if (!this.isSupported()) {
      return { ok: false, error: explainError({ name: 'UnsupportedError' }), name: 'UnsupportedError' };
    }
    var AC = global.AudioContext || global.webkitAudioContext;
    try {
      if (!this.ctx) this.ctx = new AC();
      // resume() вызываем сразу, пока жив жест пользователя
      var resumed = this.ctx.resume && this.ctx.resume();
      var stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        });
      } catch (e1) {
        var n1 = e1 && e1.name;
        if (n1 === 'NotAllowedError' || n1 === 'SecurityError' || n1 === 'PermissionDeniedError' ||
            n1 === 'NotFoundError' || n1 === 'DevicesNotFoundError') throw e1;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }
      if (resumed && resumed.then) { try { await resumed; } catch (e2) { /* ignore */ } }
      if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e3) { /* ignore */ } }
      this.stream = stream;
      this.source = this.ctx.createMediaStreamSource(stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0;
      this.source.connect(this.analyser);
      this.buf = new Float32Array(this.analyser.fftSize);
      this.micOn = true;
      this.mode = 'mic';
      this._resetSignal();
      this._ensureLoop();
      return { ok: true };
    } catch (err) {
      this._releaseMic();
      return { ok: false, error: explainError(err), name: err && err.name };
    }
  };

  BreathEngine.prototype._releaseMic = function () {
    try { if (this.source) this.source.disconnect(); } catch (e) { /* ignore */ }
    if (this.stream) {
      try { this.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
    }
    this.source = null; this.analyser = null; this.stream = null; this.buf = null;
    this.micOn = false;
  };

  BreathEngine.prototype.stopMic = function () {
    this._releaseMic();
    this.calibration = null;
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
    this.threshold = thresholdFromSensitivity(this.sensitivity);
  };

  BreathEngine.prototype.resetSmoothness = function () { this._smooth = 100; this._penalty = 0; this._win.length = 0; };

  /* Калибровка тишины: 2 секунды замера фонового шума → начальный порог. */
  BreathEngine.prototype.calibrate = function (ms, onProgress) {
    var self = this;
    ms = ms || 2000;
    return new Promise(function (resolve, reject) {
      if (!self.micOn) { reject(new Error('Сначала включите микрофон.')); return; }
      self._resetSignal();
      self.calibration = { start: performance.now(), ms: ms, sum: 0, n: 0, max: 0, onProgress: onProgress, resolve: resolve };
      self._ensureLoop();
    });
  };

  BreathEngine.prototype.subscribe = function (fn) {
    this.subs.push(fn);
    var self = this;
    this._ensureLoop();
    return function () { self.subs = self.subs.filter(function (f) { return f !== fn; }); };
  };

  BreathEngine.prototype.onInterrupt = function (fn) {
    this.interruptSubs.push(fn);
    var self = this;
    return function () { self.interruptSubs = self.interruptSubs.filter(function (f) { return f !== fn; }); };
  };

  BreathEngine.prototype.getMetrics = function () { return this._m; };

  BreathEngine.prototype._ensureLoop = function () {
    if (!this._raf && typeof requestAnimationFrame === 'function') {
      this._last = 0;
      this._raf = requestAnimationFrame(this._tick);
    }
  };

  BreathEngine.prototype._resetSignal = function () {
    this._level = 0; this._raw = 0; this._above = false; this._active = false;
    this._lastAboveAt = -1e9; this._spikeUntil = 0; this._win.length = 0;
  };

  BreathEngine.prototype._readRaw = function () {
    if (this.mode === 'manual') return this.manualHold ? 0.6 : 0;
    if (!this.micOn || !this.analyser) return 0;
    this.analyser.getFloatTimeDomainData(this.buf);
    var b = this.buf, sum = 0, peak = 0, i, v;
    for (i = 0; i < b.length; i++) { v = b[i]; sum += v * v; if (v > peak) peak = v; else if (-v > peak) peak = -v; }
    var lvl = rmsToLevel(Math.sqrt(sum / b.length));
    if (peak > 0.985) lvl = Math.max(lvl, 0.97);   // клиппинг = слишком резко
    return lvl;
  };

  BreathEngine.prototype._frame = function (ts) {
    this._raf = 0;
    var now = performance.now();
    var dt = this._last ? (now - this._last) / 1000 : 1 / 60;
    this._last = now;
    if (dt > 0.25) dt = 1 / 60;                     // возвращение из фоновой вкладки

    var raw = this._readRaw();
    this._raw = raw;
    var manual = this.mode === 'manual';
    var tau = raw > this._level ? 0.04 : 0.12;
    this._level += (raw - this._level) * (1 - Math.exp(-dt / tau));
    if (this._level < 0.001) this._level = 0;

    var cal = this.calibration;
    var calibrating = false;
    if (cal) {
      calibrating = true;
      cal.sum += raw; cal.n++; if (raw > cal.max) cal.max = raw;
      var p = clamp((now - cal.start) / cal.ms, 0, 1);
      if (cal.onProgress) { try { cal.onProgress(p); } catch (e) { /* ignore */ } }
      if (p >= 1) {
        var avg = cal.sum / Math.max(1, cal.n);
        var thr = clamp(Math.max(cal.max + 0.08, avg + 0.12), 0.1, 0.8);
        this.threshold = thr;
        this.sensitivity = sensitivityFromThreshold(thr);
        this.calibration = null;
        calibrating = false;
        cal.resolve({ noise: avg, noiseMax: cal.max, threshold: thr, sensitivity: this.sensitivity });
      }
    }

    var thr2 = manual ? MANUAL_THRESHOLD : this.threshold;
    var interrupted = false;

    if (calibrating) {
      this._above = false;
    } else {
      this._above = this._level > (this._above ? thr2 * 0.85 : thr2);
    }
    if (this._above) this._lastAboveAt = now;

    var spike = false;
    if (!manual && !calibrating && this._level > SPIKE_LEVEL) this._spikeUntil = now + SPIKE_HOLD_MS;
    spike = now < this._spikeUntil;

    var act = this._above || (this._active && (now - this._lastAboveAt) <= GRACE_MS);
    if (act && !this._active) { this._startedAt = now; this._win.length = 0; }
    if (!act && this._active) {
      interrupted = true;
      this._lastDuration = Math.max(0, (this._lastAboveAt - this._startedAt) / 1000);
      this._penalty = Math.min(0.6, this._penalty + 0.2);
    }
    this._active = act;

    // ровность: насколько стабилен уровень за последние ~0.75 с выдоха
    if (manual) { this._smooth = 100; }
    else if (act && now - this._startedAt > 250) {
      this._win.push(this._level);
      if (this._win.length > WINDOW) this._win.shift();
      if (this._win.length >= 15) {
        var m = 0, k;
        for (k = 0; k < this._win.length; k++) m += this._win[k];
        m /= this._win.length;
        var s2 = 0;
        for (k = 0; k < this._win.length; k++) s2 += (this._win[k] - m) * (this._win[k] - m);
        var cv = m > 0.001 ? Math.sqrt(s2 / this._win.length) / m : 1;
        var target = 100 * (1 - clamp(cv / 0.5, 0, 1)) * (1 - this._penalty);
        this._smooth += (target - this._smooth) * (1 - Math.exp(-dt / 0.5));
      }
    }
    this._penalty = Math.max(0, this._penalty - 0.1 * dt);

    var metrics = this._metrics(dt, now, interrupted);
    metrics.tooLoudSpike = spike;
    metrics.calibrating = calibrating;
    metrics.threshold = thr2;
    metrics.aboveThreshold = this._above;
    metrics.active = act;
    this._m = metrics;

    if (interrupted) {
      for (var i = 0; i < this.interruptSubs.length; i++) {
        try { this.interruptSubs[i](this._lastDuration, metrics); } catch (e) { /* ignore */ }
      }
    }
    var subs = this.subs.slice();
    for (var j = 0; j < subs.length; j++) {
      try { subs[j](metrics); } catch (e) { if (global.console) console.error(e); }
    }
    this._ensureLoop();
  };

  BreathEngine.prototype._metrics = function (dt, now, interrupted) {
    return {
      mode: this.mode,
      micOn: this.micOn,
      level: this._level,
      rawLevel: this._raw,
      threshold: this.mode === 'manual' ? MANUAL_THRESHOLD : this.threshold,
      aboveThreshold: this._above,
      active: this._active,
      tooLoudSpike: false,
      calibrating: false,
      continuousDuration: this._active ? (now - this._startedAt) / 1000 : 0,
      smoothnessScore: Math.round(clamp(this._smooth, 0, 100)),
      lastDuration: this._lastDuration,
      interrupted: !!interrupted,
      dt: dt,
      t: now
    };
  };

  BreathEngine.GRACE_MS = GRACE_MS;
  BreathEngine.rmsToLevel = rmsToLevel;
  global.BreathEngine = BreathEngine;
  global.AudioEngine = new BreathEngine();
})(typeof window !== 'undefined' ? window : globalThis);
