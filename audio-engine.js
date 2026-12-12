/* audio-engine.js — микрофонный движок «Тренажёра дыхания и плавной речи».
   Всё считается локально в браузере (Web Audio API), звук никуда не отправляется.
   Уровень считается в децибелах (логарифмическая шкала), чтобы тихое дыхание было видно и пересекало порог. */
(function (global) {
  'use strict';

  var DB_MIN = -65, DB_MAX = -10;           // шкала индикатора: -65 дБ .. -10 дБ → 0..100%
  var THR_DB_MIN = -62, THR_DB_MAX = -15;   // диапазон порога (чувствительность 100 → -62 дБ, 0 → -15 дБ)
  var HYST_DB = 4.5;                          // гистерезис: выключение на 3 дБ ниже порога
  var GRACE_MS = 200;                       // «окно прощения» по умолчанию; «Красим забор» ставит 0 (мгновенно)
  // --- фильтр «только дыхание»: отсекаем клавиши, щелчки мыши, хлопки, стук по столу ---
  var CREST_MAX = 4.2;                      // пик/RMS: у щелчков > 5, у шума выдоха ~3–4.5
  var ONSET_MS = 200;                       // выдох должен непрерывно длиться ≥140 мс, щелчок — 20–50 мс
  var ONSET_CV_MAX = 0.6;                   // разброс огибающей за окно начала (быстрая печать — большой)
  var HF_MIN = 0.08, FLAT_MIN = 0.25, HF_FLAT_MIN = 0.03; // доля энергии > 1 кГц / спектральная плоскость (шум воздуха)
  var JUMP_DB = 12;                         // резкий скачок за кадр → импульс
  var CAL_SKIP_MS = 400;                    // отбрасываем щелчок/стук нажатия в начале калибровки
  var SPIKE_DB = -3;                        // только экстремальный уровень / клиппинг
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
    this.ctx = null; this.stream = null; this.source = null; this.hp1 = null; this.hp2 = null; this.analyser = null; this.sink = null;
    this.fbuf = null; this.bbuf = null; this.useFloat = true; this.specF = null; this.specB = null;
    this.graceMs = GRACE_MS; this.breathFilter = true; this.profile = 'breath';
    this._quietMs = 1000; this._atk = null; this._lastOnset = null;
    this._onsetMs = 0; this._onsetLv = []; this._prevRawDb = -100; this._filteredUntil = 0; this._feat = { crest: 0, hf: 0, flat: 0, impulse: false };
    this.micOn = false;
    this.sensitivity = 60;
    this.thresholdDb = thrDbFromSensitivity(60);
    this.noiseDb = null;
    this.breathDb = null;
    this.corridorTopDb = null;
    this._spikeMs = 0;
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
    // Каскадный ФВЧ 24 дБ/окт: срезает вибрацию и касания корпуса ноутбука (20–300 Гц),
    // полностью пропуская воздушную струю выдоха (500–8000 Гц) и голос (> 150 Гц).
    var hpFreq = this.profile === "voice" ? 150 : 320;
    this.hp1 = ctx.createBiquadFilter();
    this.hp1.type = "highpass"; this.hp1.frequency.value = hpFreq; this.hp1.Q.value = 0.707;
    this.hp2 = ctx.createBiquadFilter();
    this.hp2.type = "highpass"; this.hp2.frequency.value = hpFreq; this.hp2.Q.value = 0.707;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 1024;           // окно ~21 мс: щелчок быстро покидает окно
    this.analyser.minDecibels = -120; this.analyser.maxDecibels = -20;
    this.analyser.smoothingTimeConstant = 0;
    this.source.connect(this.hp1);
    this.hp1.connect(this.hp2);
    this.hp2.connect(this.analyser);
    // «тихий» выход в destination: граф гарантированно обрабатывается (Safari/Chrome), звук в динамики не идёт
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.analyser.connect(this.sink);
    this.sink.connect(ctx.destination);
    this.useFloat = typeof this.analyser.getFloatTimeDomainData === 'function';
    this.fbuf = new Float32Array(this.analyser.fftSize);
    this.bbuf = new Uint8Array(this.analyser.fftSize);
    this.useFloatSpec = typeof this.analyser.getFloatFrequencyData === 'function';
    this.specF = new Float32Array(this.analyser.frequencyBinCount);
    this.specB = new Uint8Array(this.analyser.frequencyBinCount);
  };
  BreathEngine.prototype._teardownGraph = function () {
    try { if (this.source) this.source.disconnect(); } catch (e) { /* ignore */ }
    try { if (this.hp1) this.hp1.disconnect(); } catch (e) { /* ignore */ }
    try { if (this.hp2) this.hp2.disconnect(); } catch (e) { /* ignore */ }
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
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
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
  BreathEngine.prototype.setGraceMs = function (ms) { this.graceMs = clamp(+ms || 0, 0, 400); };
  BreathEngine.prototype.setBreathFilter = function (v) { this.breathFilter = !!v; };
  /* 'breath' — только дыхание (отсев клавиш, гула); 'voice' — голос/гласные (отсев лишь коротких щелчков < 60 мс) */
  BreathEngine.prototype.setProfile = function (p) { this.profile = p === 'voice' ? 'voice' : 'breath'; this.breathFilter = this.profile === 'breath'; this._onsetMs = 0; this._onsetLv = []; var f = this.profile === 'voice' ? 150 : 320; if (this.hp1) this.hp1.frequency.value = f; if (this.hp2) this.hp2.frequency.value = f; };
  BreathEngine.prototype.setManualHold = function (v) { this.manualHold = !!v; this._ensureLoop(); };
  BreathEngine.prototype.setSensitivity = function (s) {
    this.sensitivity = clamp(+s || 0, 0, 100);
    this.thresholdDb = thrDbFromSensitivity(this.sensitivity);
    if (this.corridorTopDb != null && this.corridorTopDb < this.thresholdDb + 12) this.corridorTopDb = clamp(this.thresholdDb + 14, -30, -4);
  };
  BreathEngine.prototype.getThresholdLevel = function () { return this.mode === 'manual' ? MANUAL_THRESHOLD : dbToLevel(this.thresholdDb); };
  BreathEngine.prototype.getCorridorTopDb = function () {
    if (this.corridorTopDb != null) return this.corridorTopDb;
    return clamp(this.thresholdDb + 18, -32, -4);
  };
  BreathEngine.prototype.getCorridorTopLevel = function () {
    return this.mode === 'manual' ? 0.92 : dbToLevel(this.getCorridorTopDb());
  };
  BreathEngine.prototype.setCalibration = function (noiseDb, breathDb) {
    if (typeof noiseDb === 'number' && isFinite(noiseDb)) this.noiseDb = noiseDb;
    if (typeof breathDb === 'number' && isFinite(breathDb) && this.noiseDb != null && breathDb > this.noiseDb + 3) {
      this.breathDb = breathDb;
      var span = breathDb - this.noiseDb;
      this.thresholdDb = clamp(this.noiseDb + Math.max(5, span * 0.35), THR_DB_MIN, breathDb - 3);
      this.corridorTopDb = clamp(breathDb + Math.max(9, span * 0.45), this.thresholdDb + 12, -4);
      this.sensitivity = sensitivityFromThrDb(this.thresholdDb);
    } else {
      this.breathDb = null;
      this.corridorTopDb = null;
    }
  };
  BreathEngine.prototype.cancelCalibration = function () {
    if (this.calibration) {
      var c = this.calibration; this.calibration = null;
      if (c.reject) c.reject(new Error('Калибровка отменена.'));
    }
  };

  /* Шаг 1 калибровки — тишина (2 с; первые 400 мс отбрасываются). */
  BreathEngine.prototype.calibrateSilence = function (ms, onProgress) {
    var self = this;
    ms = ms || 2000;
    return new Promise(function (resolve, reject) {
      if (!self.micOn) { reject(new Error('Сначала включите микрофон.')); return; }
      self._resetSignal();
      self.calibration = { kind: 'silence', start: performance.now(), ms: ms, samples: [], onProgress: onProgress, resolve: resolve, reject: reject };
      self._ensureLoop();
    });
  };
  BreathEngine.prototype.calibrate = BreathEngine.prototype.calibrateSilence;

  /* Шаг 2 калибровки — ровный рабочий выдох (3 с): настраивает и порог, и верхнюю границу зелёного коридора. */
  BreathEngine.prototype.calibrateBreath = function (noiseDb, ms, onProgress) {
    var self = this;
    ms = ms || 3000;
    return new Promise(function (resolve, reject) {
      if (!self.micOn) { reject(new Error('Сначала включите микрофон.')); return; }
      self._resetSignal();
      self.calibration = { kind: 'breath', noiseDb: typeof noiseDb === 'number' ? noiseDb : (self.noiseDb != null ? self.noiseDb : -55), start: performance.now(), ms: ms, samples: [], onProgress: onProgress, resolve: resolve, reject: reject };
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
    this._onsetMs = 0; this._onsetLv = [];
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
    var rms = Math.sqrt(sum / n);
    // спектр: доля энергии выше 1 кГц и спектральная плоскость (300 Гц – 8 кГц)
    var hf = 0, flat = 0;
    if (an.frequencyBinCount) {
      var bins = an.frequencyBinCount, sr = (this.ctx && this.ctx.sampleRate) || 48000, hz = sr / 2 / bins;
      var spec = this.specF, j, p;
      if (this.useFloatSpec) an.getFloatFrequencyData(spec);
      else { an.getByteFrequencyData(this.specB); for (j = 0; j < bins; j++) spec[j] = -120 + this.specB[j] / 255 * 100; }
      var b100 = Math.max(1, Math.floor(100 / hz)), b1k = Math.floor(1000 / hz), b300 = Math.floor(300 / hz), b8k = Math.min(bins - 1, Math.floor(8000 / hz));
      var tot = 0, hi = 0, lsum = 0, asum = 0, cnt = 0;
      for (j = b100; j < bins; j++) {
        var dbv = spec[j]; if (!isFinite(dbv)) dbv = -160;
        p = Math.pow(10, dbv / 10);
        tot += p; if (j >= b1k) hi += p;
        if (j >= b300 && j <= b8k) { lsum += Math.log(p + 1e-20); asum += p; cnt++; }
      }
      hf = tot > 0 ? hi / tot : 0;
      flat = cnt && asum > 0 ? Math.exp(lsum / cnt) / (asum / cnt) : 0;
    }
    return { rms: rms, peak: peak, crest: peak / (rms + 1e-6), hf: hf, flat: flat };
  };

  BreathEngine.prototype._frame = function () {
    this._raf = 0;
    var now = performance.now();
    var dt = this._last ? (now - this._last) / 1000 : 1 / 60;
    this._last = now;
    if (dt > 0.25) dt = 1 / 60;
    var manual = this.mode === 'manual';
    var rawDb = DB_MIN - 10, peak = 0, rawLevel = 0, feat = null;

    if (manual) {
      rawLevel = this.manualHold ? MANUAL_LEVEL : 0;
    } else if (this.micOn) {
      if (this.ctx && this.ctx.state === 'suspended') this._resume();
      var r = this._readMic();
      if (r) {
        rawDb = rmsToDb(r.rms); peak = r.peak; rawLevel = dbToLevel(rawDb); feat = r;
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
    var tau = rawLevel > this._level ? 0.035 : 0.055;  // плавная огибающая без микропровалов кадра
    this._level += (rawLevel - this._level) * (1 - Math.exp(-dt / tau));
    if (this._level < 0.0005) this._level = 0;
    this._db = DB_MIN + this._level * (DB_MAX - DB_MIN);

    var cal = this.calibration, calibrating = false;
    if (cal) {
      calibrating = true;
      var el = now - cal.start;
      var skipMs = cal.kind === 'breath' ? 350 : CAL_SKIP_MS;
      if (el > skipMs) cal.samples.push(rawDb);
      var p = clamp(el / cal.ms, 0, 1);
      if (cal.onProgress) { try { cal.onProgress(p, this._level, rawDb); } catch (e) { /* ignore */ } }
      if (p >= 1) {
        this.calibration = null; calibrating = false;
        if (cal.kind === 'breath') {
          var nDb = cal.noiseDb;
          var valid = cal.samples.filter(function (v) { return v > nDb + 3; });
          if (valid.length < 10) {
            cal.resolve({ ok: false, reason: 'no-breath', noiseDb: nDb, samples: valid.length });
          } else {
            var bDb = percentile(valid, 0.6);
            if (bDb < nDb + 4) {
              cal.resolve({ ok: false, reason: 'no-breath', noiseDb: nDb, breathDb: bDb, samples: valid.length });
            } else {
              this.setCalibration(nDb, bDb);
              cal.resolve({ ok: true, noiseDb: nDb, breathDb: bDb, thresholdDb: this.thresholdDb, corridorTopDb: this.corridorTopDb, sensitivity: this.sensitivity, samples: valid.length });
            }
          }
        } else {
          var med = percentile(cal.samples, 0.5);
          var p80 = percentile(cal.samples, 0.8);
          var thr = clamp(Math.max(med + 7, p80 + 3), THR_DB_MIN, -25);
          this.noiseDb = med;
          this.breathDb = null;
          this.corridorTopDb = null;
          this.thresholdDb = thr;
          this.sensitivity = sensitivityFromThrDb(thr);
          cal.resolve({ ok: true, noiseDb: med, p80: p80, thresholdDb: thr, sensitivity: this.sensitivity, samples: cal.samples.length });
        }
      }
    }

    var thrLevel = this.getThresholdLevel();
    var offLevel = manual ? thrLevel * 0.85 : dbToLevel(this.thresholdDb - HYST_DB);
    var interrupted = false;
    // --- детектор атаки звука: мягкий (плавный рост) или твёрдый (скачок > 15 дБ за < 60 мс) ---
    var onsetEvt = null;
    if (!manual && !calibrating && this.micOn) {
      var rawAbove = rawLevel > thrLevel;
      if (!rawAbove) { this._quietMs += dt * 1000; if (this._quietMs > 150) this._atk = null; }
      else {
        if (!this._atk && this._quietMs >= 150) this._atk = { t0: now, base: Math.max(this._prevRawDb, DB_MIN - 6), max: rawDb, done: false };
        this._quietMs = 0;
      }
      var A = this._atk;
      if (A && !A.done) {
        if (now - A.t0 <= 60) A.max = Math.max(A.max, rawDb);
        if (now - A.t0 >= 90) {
          A.done = true;
          if (rawAbove) { var rise = A.max - A.base; onsetEvt = { hard: rise > 15, rise: rise, t: now }; this._lastOnset = onsetEvt; }
        }
      }
    }
    var loud = calibrating ? false : this._level > (this._above || this._active ? offLevel : thrLevel);
    var impulsive = false;
    var isB = this.profile === 'breath';
    if (!manual && feat && loud) {
      var jump = rawDb - this._prevRawDb > (isB ? JUMP_DB : 16);
      var spectralOk = !isB || feat.hf >= HF_MIN || (feat.flat >= FLAT_MIN && feat.hf >= HF_FLAT_MIN);
      impulsive = feat.crest > (isB ? CREST_MAX : 7.5) || jump;
      if (!this._active) {
        // начало выдоха: нужна непрерывная «воздушная» полоса ≥ ONSET_MS без импульсов
        if (!impulsive && spectralOk) { this._onsetMs += dt * 1000; this._onsetLv.push(this._level); if (this._onsetLv.length > 30) this._onsetLv.shift(); }
        else { if (feat.crest > CREST_MAX) this._filteredUntil = now + 900; this._onsetMs = 0; this._onsetLv = []; }
        var cvOk = true;
        if (this._onsetLv.length > 3) {
          var mm = 0, q; for (q = 0; q < this._onsetLv.length; q++) mm += this._onsetLv[q]; mm /= this._onsetLv.length;
          var vv = 0; for (q = 0; q < this._onsetLv.length; q++) vv += (this._onsetLv[q] - mm) * (this._onsetLv[q] - mm);
          cvOk = mm > 0 && Math.sqrt(vv / this._onsetLv.length) / mm < ONSET_CV_MAX;
        }
        loud = this._onsetMs >= (isB ? ONSET_MS : 60) && (cvOk || !isB);
      } else {
        // во время выдоха единичный «пик» не прерывает его; громкость и спектр — да
        // мгновенно: сырой уровень кадра упал ниже порога выключения → выдох прерван в этом же кадре
        loud = loud && this._level > offLevel && (spectralOk || !impulsive);
      }
    } else if (!loud) {
      if (this._onsetMs > 0 && this._onsetMs < (this.profile === 'breath' ? ONSET_MS : 60) && !this._active) this._filteredUntil = now + 900; // короткий всплеск — не выдох
      this._onsetMs = 0; this._onsetLv = [];
    }
    this._prevRawDb = rawDb;
    this._feat = feat ? { crest: feat.crest, hf: feat.hf, flat: feat.flat, impulse: impulsive } : this._feat;
    this._above = loud;
    if (this._above) this._lastAboveAt = now;

    if (!manual && !calibrating && this.micOn && (rawDb > SPIKE_DB || peak > 0.995)) { this._spikeMs += dt * 1000; if (this._spikeMs >= 120) this._spikeUntil = now + SPIKE_HOLD_MS; } else { this._spikeMs = Math.max(0, this._spikeMs - dt * 2000); }
    var spike = now < this._spikeUntil;

    var act = this._above || (this._active && (now - this._lastAboveAt) <= this.graceMs);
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
    metrics.transientFiltered = !act && now < this._filteredUntil;
    metrics.features = this._feat;
    metrics.onset = onsetEvt;
    metrics.profile = this.profile;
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
      threshold: thrLevel, thresholdDb: manual ? null : this.thresholdDb, breathDb: manual ? null : this.breathDb, corridorTopDb: manual ? null : this.getCorridorTopDb(), corridorTopLevel: this.getCorridorTopLevel(),
      // насколько сигнал выше порога: 0 у порога, 1 — сильный выдох (~+25 дБ)
      strength: this._active ? clamp((this._level - thrLevel) / (manual ? 0.5 : 25 / (DB_MAX - DB_MIN)), 0, 1) : 0,
      aboveThreshold: this._above, active: this._active, isBreath: this._active, transientFiltered: false, features: null,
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
