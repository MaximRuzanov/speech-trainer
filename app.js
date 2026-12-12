/* app.js — «Тренажёр дыхания и плавной речи». Без зависимостей и сборки. */
(function () {
  'use strict';
  var engine = window.AudioEngine;
  var NS = 'http://www.w3.org/2000/svg';
  var $ = function (id) { return document.getElementById(id); };
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var lerp = function (a, b, k) { return a + (b - a) * k; };
  var smoothK = function (dt, tau) { return 1 - Math.exp(-dt / tau); };
  var fmtSec = function (s) { return (Math.round(s * 10) / 10).toFixed(1).replace('.', ',') + ' с'; };
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }
  function setCls(el, c) { if (el.className !== c) el.className = c; }
  function svgEl(tag, attrs, parent) {
    var e = document.createElementNS(NS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  /* ---------- хранилище ---------- */
  var LS = { get: function (k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
             set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } } };
  var settings = Object.assign({ mode: 'mic', target: 6, strict: 'mid', sens: 50, preset: '4-2-6', len: 'short', pace: 'slow' }, LS.get('rt.settings', {}));
  if (settings.v !== 2 && settings.v !== 3) { settings.sens = 60; }
  settings.v = 3;
  if (!settings.speech) settings.speech = 'sr';
  if (!settings.story) settings.story = 'short';
  var stats = Object.assign({ paintDone: 0, totalPlanks: 0, bestExhale: 0, bestCandle: 0, smoothSum: 0, smoothT: 0 }, LS.get('rt.stats', {}));
  var saveTimer = 0;
  function saveSoon() { if (saveTimer) return; saveTimer = setTimeout(function () { saveTimer = 0; LS.set('rt.stats', stats); LS.set('rt.settings', settings); }, 400); }
  function saveSettings() { LS.set('rt.settings', settings); }

  /* ---------- тема ---------- */
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    $('themeIcon').textContent = t === 'dark' ? '☀️' : '🌙';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#152022' : '#faf6ef');
  }
  var theme = (function () { try { return localStorage.getItem('rt.theme') || 'light'; } catch (e) { return 'light'; } })();
  applyTheme(theme);
  $('themeBtn').addEventListener('click', function () {
    theme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(theme);
    try { localStorage.setItem('rt.theme', theme); } catch (e) { /* ignore */ }
  });

  /* ---------- сегмент-кнопки ---------- */
  function bindSeg(id, getCur, onPick) {
    var root = $(id), btns = root.querySelectorAll('.seg-btn');
    function sync() { for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('is-on', btns[i].getAttribute('data-v') === String(getCur())); }
    for (var i = 0; i < btns.length; i++) btns[i].addEventListener('click', function (e) { onPick(e.currentTarget.getAttribute('data-v')); sync(); });
    sync();
    return sync;
  }

  /* ---------- вкладки ---------- */
  var tab = 'paint';
  var tabs = document.querySelectorAll('.tab');
  var micWasOn = false;
  function isSpeechTab(n) { return n === 'phrases' || n === 'story'; }
  function showTab(name) {
    var prev = tab;
    tab = name;
    for (var i = 0; i < tabs.length; i++) {
      var on = tabs[i].getAttribute('data-tab') === name;
      tabs[i].classList.toggle('is-active', on);
      tabs[i].setAttribute('aria-selected', on ? 'true' : 'false');
      $('tab-' + tabs[i].getAttribute('data-tab')).hidden = !on;
    }
    $('micPanel').hidden = (name === 'breath' || isSpeechTab(name));
    if (name !== 'breath') Breath.stop();
    if (name !== 'phrases') Phrases.cancel();
    if (name !== 'story') Story.pause();
    // мгновенная реакция на прерывание выдоха в «Красим забор», небольшое окно — для свечи
    engine.setGraceMs(name === 'paint' ? 0 : 80);
    // распознавание речи и дыхательный микрофон не должны конфликтовать (iOS Safari / Chrome)
    if (isSpeechTab(name) && engine.micOn) { micWasOn = true; engine.stopMic(); refreshMicBtn(); }
    if (!isSpeechTab(name) && isSpeechTab(prev)) Speech.stop();
    if ((name === 'paint' || name === 'candle') && micWasOn && settings.mode === 'mic' && !engine.micOn) {
      micWasOn = false;
      engine.start().then(function (r) { refreshMicBtn(); if (!r.ok) showMsg(r.error); });   // клик по вкладке = жест пользователя
    }
  }
  for (var ti = 0; ti < tabs.length; ti++) tabs[ti].addEventListener('click', function (e) { showTab(e.currentTarget.getAttribute('data-tab')); });

  /* ---------- микрофонная панель ---------- */
  var micBtn = $('micBtn'), calBtn = $('calBtn'), sens = $('sens'), sensOut = $('sensOut'), micMsg = $('micMsg');
  var holdBtn = $('holdBtn'), timerBtn = $('timerBtn');
  var meter = $('meter'), meterFill = $('meterFill'), meterThr = $('meterThr'), meterText = $('meterText');
  var holdDown = false, timerUntil = 0, lastMeterNow = -1;

  function showMsg(text, ok) {
    if (!text) { micMsg.hidden = true; return; }
    micMsg.hidden = false; micMsg.textContent = text; micMsg.className = 'mic-msg' + (ok ? ' ok' : '');
  }
  function setMode(mode, silent) {
    settings.mode = mode; saveSettings();
    engine.setMode(mode);
    holdDown = false; timerUntil = 0; refreshTimerBtn();
    $('modeMic').classList.toggle('is-on', mode === 'mic');
    $('modeMic').setAttribute('aria-pressed', mode === 'mic');
    $('modeManual').classList.toggle('is-on', mode === 'manual');
    $('modeManual').setAttribute('aria-pressed', mode === 'manual');
    $('micControls').hidden = mode !== 'mic';
    $('manualControls').hidden = mode !== 'manual';
    refreshMicBtn();
    if (!silent) showMsg(mode === 'manual' ? 'Режим без микрофона: удерживайте кнопку или запустите таймер.' : '', true);
  }
  function refreshMicBtn() {
    micBtn.textContent = engine.micOn ? 'Выключить микрофон' : 'Включить микрофон';
    micBtn.classList.toggle('is-on', engine.micOn);
    calBtn.disabled = !engine.micOn;
  }
  $('modeMic').addEventListener('click', function () { setMode('mic'); });
  $('modeManual').addEventListener('click', function () { setMode('manual'); });

  micBtn.addEventListener('click', async function () {
    if (engine.micOn) { engine.stopMic(); refreshMicBtn(); showMsg('Микрофон выключен.', true); return; }
    micBtn.disabled = true; micBtn.textContent = 'Запрашиваю доступ…';
    var res = await engine.start();      // вызывается прямо из жеста пользователя
    micBtn.disabled = false;
    if (!res.ok) {
      setMode('manual', true);
      showMsg(res.error + ' Я переключил тренажёр в режим «Без микрофона».');
      return;
    }
    refreshMicBtn();
    engine.setSensitivity(sens.value);
    runCalibration(true);
  });
  function runCalibration(auto) {
    if (!engine.micOn) return;
    calBtn.disabled = true;
    showMsg((auto ? 'Микрофон включён. ' : '') + 'Калибровка тишины: помолчите 2 секунды, пока я измеряю фоновый шум…', true);
    engine.calibrate(2000, function (p) { calBtn.textContent = 'Калибровка… ' + Math.round(p * 100) + '%'; }).then(function (r) {
      calBtn.textContent = 'Калибровка тишины'; calBtn.disabled = !engine.micOn;
      sens.value = r.sensitivity; sensOut.textContent = r.sensitivity; settings.sens = r.sensitivity; saveSettings();
      showMsg('Готово: порог настроен автоматически (чувствительность ' + r.sensitivity + '). Теперь плавно выдохните: «ффф», «шшш» или тихим голосом. При необходимости подправьте ползунок.', true);
    }, function (err) {
      calBtn.textContent = 'Калибровка тишины'; calBtn.disabled = !engine.micOn;
      showMsg(err && err.message ? err.message : 'Не удалось выполнить калибровку.');
    });
  }
  calBtn.addEventListener('click', function () { runCalibration(false); });
  engine.onStatus(function (t) { showMsg(t); });
  var micPill = $('micPill'), micPillText = $('micPillText'), micPillBar = $('micPillBar');
  micPill.addEventListener('click', function () {
    if (settings.mode !== 'mic') setMode('mic', true);
    if (tab === 'breath') showTab('paint');
    micBtn.click();
  });
  sens.addEventListener('input', function () {
    sensOut.textContent = sens.value; engine.setSensitivity(sens.value); settings.sens = +sens.value; saveSettings();
  });
  sens.value = settings.sens; sensOut.textContent = settings.sens; engine.setSensitivity(settings.sens);

  function applyManual() { engine.setManualHold(holdDown || timerUntil > 0); holdBtn.classList.toggle('is-down', holdDown || timerUntil > 0); holdBtn.setAttribute('aria-pressed', holdDown || timerUntil > 0); }
  function refreshTimerBtn(left) {
    var running = timerUntil > 0;
    timerBtn.classList.toggle('is-running', running);
    timerBtn.textContent = running ? 'Стоп (осталось ' + Math.ceil(left || settings.target) + ' с)' : 'Таймер выдоха: ' + settings.target + ' с';
  }
  holdBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); try { holdBtn.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } holdDown = true; applyManual(); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) { holdBtn.addEventListener(ev, function () { holdDown = false; applyManual(); }); });
  holdBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  holdBtn.addEventListener('keydown', function (e) { if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); if (!e.repeat) { holdDown = true; applyManual(); } } });
  holdBtn.addEventListener('keyup', function (e) { if (e.code === 'Space' || e.code === 'Enter') { holdDown = false; applyManual(); } });
  window.addEventListener('keydown', function (e) {
    if (e.code !== 'Space' || settings.mode !== 'manual' || tab === 'breath') return;
    var t = e.target, tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'BUTTON' && t !== holdBtn)) return;
    e.preventDefault();
    if (!e.repeat && t !== holdBtn) { holdDown = true; applyManual(); }
  });
  window.addEventListener('keyup', function (e) { if (e.code === 'Space' && holdDown && document.activeElement !== holdBtn) { holdDown = false; applyManual(); } });
  window.addEventListener('blur', function () { holdDown = false; applyManual(); });
  timerBtn.addEventListener('click', function () {
    if (timerUntil > 0) { timerUntil = 0; } else { timerUntil = performance.now() + settings.target * 1000; }
    refreshTimerBtn(settings.target); applyManual();
  });

  function renderMic(m) {
    if (m.mode === 'manual' && timerUntil > 0) {
      var left = (timerUntil - m.t) / 1000;
      if (left <= 0) { timerUntil = 0; applyManual(); refreshTimerBtn(); } else refreshTimerBtn(left);
    }
    var pct = Math.round(m.level * 100);
    meterFill.style.width = (m.level * 100).toFixed(1) + '%';
    meterThr.style.left = (m.threshold * 100).toFixed(1) + '%';
    var cls = 'meter' + (m.tooLoudSpike ? ' spike' : m.active ? ' over' : '');
    setCls(meter, cls);
    if (pct !== lastMeterNow) { lastMeterNow = pct; meter.setAttribute('aria-valuenow', pct); }
    var txt;
    if (m.mode === 'manual') txt = m.active ? 'Выдох идёт' : 'Режим без микрофона';
    else if (!m.micOn) txt = 'Микрофон выключен';
    else if (m.calibrating) txt = 'Калибровка… не шумите';
    else txt = 'Уровень ' + pct + '% (' + Math.round(m.db) + ' дБ) · порог ' + Math.round(m.thresholdDb) + ' дБ' + (m.active ? ' · звук есть ✓' : '');
    setText(meterText, txt);
    var pillCls = 'mic-pill' + (m.mode === 'manual' ? ' manual' : m.micOn ? (m.active ? ' on live' : ' on') : '');
    setCls(micPill, pillCls);
    setText(micPillText, m.mode === 'manual' ? 'Без микрофона' : !m.micOn ? 'Микрофон выкл.' : m.calibrating ? 'Калибровка…' : m.active ? 'Слышу Вас' : 'Микрофон вкл.');
    micPillBar.style.width = (m.mode === 'mic' && m.micOn ? m.level * 100 : 0).toFixed(1) + '%';
  }

  /* ---------- общая логика состояния ввода ---------- */
  function needMic(m) { return m.mode === 'mic' && !m.micOn; }

  /* ==================== 1. Красим забор ==================== */
  var Paint = (function () {
    var N = 8, X0 = 38, W = 80, GAP = 12, YB = 330, YT = 58, H = YB - YT;
    var PHRASES = ['Ф-ф-ф…', 'Ш-ш-ш…', 'С-с-с…', 'Х-х-х… (тёплый выдох)', 'Ф-ф-ф длинно', 'Ш-ш-ш тише', 'С-с-с ровно', 'Плавный выдох'];
    var COLORS = ['#6fa88b', '#3f8a8c', '#c8714f', '#d9a24d', '#8c7bb5', '#5b9bc7', '#d4788f', '#7aa35a'];
    var DARK = ['#4f8268', '#2c6466', '#9c503a', '#a97a2f', '#665890', '#3f7399', '#a85870', '#58793f'];
    var RATES = { soft: 12, mid: 28, hard: 55 };
    var svg = $('fence');
    var planks = [], drops = [], dropsLayer, brush, brushPaint;
    var idx = 0, cur = 0, done = false, needRelease = false;
    var bx = X0 + W / 2, by = YB - 8, bAng = 14;
    var sessionBest = 0;
    var last = { status: '', pct: '', no: '', phrase: '', planks: '', best: '', smooth: '', total: '', bestAll: '' };
    var statusEl = $('paintStatus');

    function px(i) { return X0 + i * (W + GAP); }
    function plankPath(x) { return 'M' + x + ' ' + YB + ' L' + x + ' 92 L' + (x + W / 2) + ' ' + YT + ' L' + (x + W) + ' 92 L' + (x + W) + ' ' + YB + ' Z'; }

    function build() {
      var defs = svgEl('defs', {}, svg);
      var sky = svgEl('linearGradient', { id: 'pSky', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
      svgEl('stop', { offset: '0', 'stop-color': 'var(--sky1)' }, sky); svgEl('stop', { offset: '1', 'stop-color': 'var(--sky2)' }, sky);
      svgEl('rect', { x: 0, y: 0, width: 800, height: 380, fill: 'url(#pSky)' }, svg);
      svgEl('circle', { cx: 690, cy: 56, r: 26, fill: '#f3cf7a', opacity: .85 }, svg);
      svgEl('path', { d: 'M0 300 Q140 250 300 290 T600 280 T800 290 V380 H0Z', fill: 'var(--grass)', opacity: .55 }, svg);
      svgEl('rect', { x: 16, y: 138, width: 768, height: 16, rx: 4, fill: 'var(--rail)' }, svg);
      svgEl('rect', { x: 16, y: 246, width: 768, height: 16, rx: 4, fill: 'var(--rail)' }, svg);
      for (var i = 0; i < N; i++) {
        var x = px(i), g = svgEl('g', {}, svg);
        var clipId = 'pc' + i;
        var cp = svgEl('clipPath', { id: clipId }, defs);
        svgEl('path', { d: plankPath(x) }, cp);
        svgEl('path', { d: plankPath(x), fill: 'var(--plank)', stroke: 'var(--plank-edge)', 'stroke-width': 2, 'stroke-linejoin': 'round' }, g);
        svgEl('path', { d: 'M' + (x + 22) + ' 110 V320 M' + (x + 56) + ' 100 V320', stroke: 'var(--plank-edge)', 'stroke-width': 1.2, opacity: .45, fill: 'none' }, g);
        var pg = svgEl('g', { 'clip-path': 'url(#' + clipId + ')' }, g);
        var rect = svgEl('rect', { x: x, y: YB, width: W, height: 0, fill: COLORS[i] }, pg);
        var hl = svgEl('rect', { x: x, y: YB, width: W, height: 0, fill: '#fff', opacity: .0 }, pg);
        var streaks = [];
        [[16, 6], [38, 7], [58, 5]].forEach(function (s) {
          streaks.push({ el: svgEl('rect', { x: x + s[0], y: YB, width: s[1], height: 0, rx: s[1] / 2, fill: DARK[i], opacity: .55 }, pg), len: 0 });
        });
        svgEl('circle', { cx: x + 14, cy: 146, r: 3, fill: 'var(--plank-edge)' }, g);
        svgEl('circle', { cx: x + 14, cy: 254, r: 3, fill: 'var(--plank-edge)' }, g);
        svgEl('text', { x: x + W / 2, y: YB - 10, 'text-anchor': 'middle', 'font-size': 18, 'font-weight': 800, fill: 'var(--ink)', opacity: .5 }, g).textContent = String(i + 1);
        planks.push({ rect: rect, hl: hl, streaks: streaks, L: 0 });
      }
      svgEl('rect', { x: 0, y: YB, width: 800, height: 50, fill: 'var(--grass)' }, svg);
      for (var t = 0; t < 40; t++) svgEl('path', { d: 'M' + (t * 21 + 6) + ' ' + (YB + 2) + ' l3 -14 l3 14', stroke: 'var(--sage-d)', 'stroke-width': 2, fill: 'none', opacity: .6 }, svg);
      dropsLayer = svgEl('g', {}, svg);
      brush = svgEl('g', {}, svg);
      svgEl('rect', { x: -5, y: -66, width: 10, height: 40, rx: 5, fill: '#b98652', stroke: '#8a6238', 'stroke-width': 1.5 }, brush);
      svgEl('rect', { x: -9, y: -32, width: 18, height: 12, rx: 3, fill: '#aab3b8', stroke: '#79858c', 'stroke-width': 1.5 }, brush);
      brushPaint = svgEl('path', { d: 'M-9 -21 L9 -21 L7 -2 Q0 7 -7 -2 Z', fill: COLORS[0], stroke: 'rgba(0,0,0,.2)', 'stroke-width': 1 }, brush);
    }

    function renderPlank(i, L) {
      var p = planks[i];
      var h = H * L, y = YB - h;
      p.L = L;
      p.rect.setAttribute('y', y.toFixed(1)); p.rect.setAttribute('height', (h + 1).toFixed(1));
      p.hl.setAttribute('y', y.toFixed(1)); p.hl.setAttribute('height', L > 0.01 ? 6 : 0); p.hl.setAttribute('opacity', L > 0.01 && L < 1 ? 0.35 : 0);
    }
    function renderStreaks(i, target, dt) {
      var p = planks[i], top = YB - H * p.L, targets = [30, 48, 22];
      for (var k = 0; k < p.streaks.length; k++) {
        var s = p.streaks[k];
        var tl = target ? Math.min(targets[k], Math.max(0, H * p.L - 4)) : 0;
        s.len = lerp(s.len, tl, smoothK(dt, target ? 0.18 : 0.12));
        if (s.len < 0.3) s.len = 0;
        s.el.setAttribute('y', (top + 1).toFixed(1)); s.el.setAttribute('height', s.len.toFixed(1));
      }
    }
    function clearStreaks(i) { for (var k = 0; k < planks[i].streaks.length; k++) { planks[i].streaks[k].len = 0; planks[i].streaks[k].el.setAttribute('height', 0); } }

    function spawnDrop(i) {
      var x = px(i) + 12 + Math.random() * (W - 24), y = YB - H * planks[i].L + 4;
      var el = svgEl('ellipse', { cx: x, cy: y, rx: 3, ry: 4.5, fill: DARK[i], opacity: .85 }, dropsLayer);
      drops.push({ el: el, x: x, y: y, vy: 20 + Math.random() * 40, plank: i });
    }
    function stepDrops(dt) {
      for (var k = drops.length - 1; k >= 0; k--) {
        var d = drops[k];
        d.vy += 520 * dt; d.y += d.vy * dt;
        d.el.setAttribute('cy', d.y.toFixed(1));
        if (d.y > YB - 6) { dropsLayer.removeChild(d.el); drops.splice(k, 1); }
      }
    }

    function status(kind, text) {
      if (last.status !== kind + text) { last.status = kind + text; statusEl.textContent = text; statusEl.className = 'status ' + kind; }
    }
    function updateInfo() {
      var no = done ? 'готово' : (idx + 1) + ' из ' + N;
      var ph = done ? 'Забор готов!' : PHRASES[idx];
      var pc = Math.round((done ? 1 : cur) * 100) + '%';
      setText($('plankNo'), no); setText($('plankPhrase'), ph); setText($('plankPct'), pc);
      setText($('stPlanks'), (done ? N : idx) + ' / ' + N);
      setText($('stBest'), fmtSec(sessionBest));
      setText($('stBestAll'), stats.bestExhale ? 'рекорд ' + fmtSec(stats.bestExhale) : '');
      setText($('stSmooth'), stats.smoothT > 1 ? Math.round(stats.smoothSum / stats.smoothT) + '%' : '—');
      setText($('stTotal'), String(stats.totalPlanks));
    }

    function frame(m) {
      var dt = m.dt || 1 / 60;
      var kind = 'idle', msg = '';
      var rate = RATES[settings.strict] || 28;
      var receding = false;
      var target = settings.target;

      if (needMic(m)) { msg = 'Нажмите «Включить микрофон»'; }
      else if (m.calibrating) { msg = 'Калибровка тишины… помолчите пару секунд'; }
      else if (done) { kind = 'good'; msg = 'Забор покрашен! Отличная работа 🎉 Нажмите «Покрасить заново».'; }
      else if (needRelease) {
        if (!m.active) needRelease = false;
        msg = 'Доска готова! Вдохните — и красим следующую'; kind = 'good';
      } else if (m.active) {
        var k = 1; // громкий выдох не блокирует покраску — только мягкая подсказка
        cur = Math.min(1, cur + dt / target * k);
        if (m.tooLoudSpike) { kind = 'warn'; msg = 'Слишком резко — выдыхайте мягче'; } else { kind = 'good'; msg = 'Ровный выдох — красим!'; }
        if (m.continuousDuration > sessionBest) sessionBest = m.continuousDuration;
        if (m.continuousDuration > stats.bestExhale) { stats.bestExhale = m.continuousDuration; saveSoon(); }
        if (m.continuousDuration > 0.6) { stats.smoothSum += m.smoothnessScore * dt; stats.smoothT += dt; }
      } else if (cur > 0) {
        receding = true; kind = 'bad';
        msg = 'Дыхание прервалось — краска сползает';
        cur = Math.max(0, cur - rate / 100 * dt);
      } else {
        if (m.transientFiltered) { kind = 'warn'; msg = 'Резкий звук (клавиши) отфильтрован — нужен ровный выдох'; }
        else msg = m.mode === 'manual' ? 'Удерживайте кнопку и выдыхайте: ' + PHRASES[idx] : 'Сделайте плавный выдох: ' + PHRASES[idx];
      }

      if (!done && cur >= 1) {
        renderPlank(idx, 1); clearStreaks(idx);
        idx++; stats.totalPlanks++; stats.paintDone = idx; cur = 0; needRelease = true; saveSoon();
        if (idx >= N) { done = true; needRelease = false; }
      }
      status(kind, msg);

      // рендер
      var i = done ? N - 1 : idx;
      if (!done) renderPlank(idx, cur);
      if (!done) {
        renderStreaks(idx, receding, dt);
        if (receding && Math.random() < dt * 9) spawnDrop(idx);
      }
      stepDrops(dt);

      // кисть
      var tx, ty, ta;
      if (done) { tx = 748; ty = YB - 4; ta = 24; }
      else {
        tx = px(idx) + W / 2;
        ty = cur > 0.005 ? YB - H * cur : YB - 8;
        ta = 14 + (m.active ? Math.sin(m.t / 140) * 5 : 0);
        brushPaint.setAttribute('fill', COLORS[idx]);
      }
      bx = lerp(bx, tx, smoothK(dt, 0.18)); by = lerp(by, ty, smoothK(dt, 0.05)); bAng = lerp(bAng, ta, smoothK(dt, 0.08));
      brush.setAttribute('transform', 'translate(' + bx.toFixed(1) + ' ' + by.toFixed(1) + ') rotate(' + bAng.toFixed(1) + ')');
      updateInfo();
    }

    function reset() {
      for (var i = 0; i < N; i++) { renderPlank(i, 0); clearStreaks(i); }
      drops.forEach(function (d) { dropsLayer.removeChild(d.el); }); drops.length = 0;
      idx = 0; cur = 0; done = false; needRelease = false; sessionBest = 0;
      stats.paintDone = 0; stats.smoothSum = 0; stats.smoothT = 0; saveSoon();
      updateInfo();
    }
    function init() {
      build();
      idx = clamp(stats.paintDone | 0, 0, N);
      if (idx >= N) { done = true; }
      for (var i = 0; i < idx && i < N; i++) renderPlank(i, 1);
      var px0 = px(Math.min(idx, N - 1)) + W / 2; bx = px0;
      updateInfo();
    }
    $('paintReset').addEventListener('click', reset);
    return { init: init, frame: frame, rerenderInfo: updateInfo };
  })();

  bindSeg('targetSeg', function () { return settings.target; }, function (v) { settings.target = +v; saveSettings(); refreshTimerBtn(settings.target); });
  bindSeg('strictSeg', function () { return settings.strict; }, function (v) { settings.strict = v; saveSettings(); });

  /* ==================== 3. Свеча и одуванчик ==================== */
  var Candle = (function () {
    var svg = $('candleSvg'), SEEDS = 18, CX = 160, WICK_Y = 176, DX = 520, DY = 138;
    var flameMove, flame, glow, seedEls = [], fly, flying = [];
    var ang = 0, seedClock = 0, gone = 0, statusEl = $('candleStatus'), lastStatus = '';
    var smokeLayer, smokes = [], out = false, outTimer = 0, strongT = 0, fsize = 1;

    function drawSeed(parent) {
      svgEl('line', { x1: 0, y1: 0, x2: 34, y2: 0, stroke: 'var(--muted)', 'stroke-width': 1.4, 'stroke-linecap': 'round' }, parent);
      [-26, -13, 0, 13, 26].forEach(function (a) {
        var r = a * Math.PI / 180;
        svgEl('line', { x1: 34, y1: 0, x2: 34 + Math.cos(r) * 14, y2: Math.sin(r) * 14, stroke: 'var(--ink)', 'stroke-width': 1, opacity: .55, 'stroke-linecap': 'round' }, parent);
        svgEl('circle', { cx: 34 + Math.cos(r) * 14, cy: Math.sin(r) * 14, r: 1.6, fill: 'var(--card)', stroke: 'var(--muted)', 'stroke-width': .8 }, parent);
      });
    }
    function build() {
      svgEl('rect', { x: 0, y: 292, width: 760, height: 48, fill: 'var(--grass)', opacity: .8 }, svg);
      // свеча
      svgEl('ellipse', { cx: CX, cy: 296, rx: 70, ry: 9, fill: 'var(--rail)' }, svg);
      svgEl('rect', { x: CX - 32, y: 186, width: 64, height: 110, rx: 8, fill: '#f6ead3', stroke: '#d9c6a0', 'stroke-width': 2 }, svg);
      svgEl('path', { d: 'M' + (CX - 32) + ' 190 q10 20 18 4 q8 26 14 2 q8 18 16 -2 q8 14 16 0 v-6 h-64z', fill: '#fff6e2' }, svg);
      svgEl('line', { x1: CX, y1: 186, x2: CX, y2: WICK_Y, stroke: '#4a3a2a', 'stroke-width': 3, 'stroke-linecap': 'round' }, svg);
      glow = svgEl('circle', { cx: CX, cy: WICK_Y - 24, r: 60, fill: '#ffd98a', opacity: .25 }, svg);
      flameMove = svgEl('g', { transform: 'translate(' + CX + ' ' + WICK_Y + ')' }, svg);
      flame = svgEl('g', {}, flameMove);
      svgEl('path', { d: 'M0 -58 C16 -34 18 -10 0 0 C-18 -10 -16 -34 0 -58Z', fill: '#f2a03d' }, flame);
      svgEl('path', { d: 'M0 -40 C9 -24 10 -8 0 -1 C-10 -8 -9 -24 0 -40Z', fill: '#ffe08a' }, flame);
      svgEl('path', { d: 'M0 -22 C4 -14 4 -6 0 -2 C-4 -6 -4 -14 0 -22Z', fill: '#fff8e0' }, flame);
      // одуванчик
      svgEl('path', { d: 'M' + DX + ' 298 C' + (DX - 6) + ' 250 ' + (DX + 8) + ' 200 ' + DX + ' ' + (DY + 10), stroke: 'var(--sage-d)', 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round' }, svg);
      svgEl('path', { d: 'M' + (DX - 2) + ' 280 C' + (DX - 40) + ' 268 ' + (DX - 58) + ' 280 ' + (DX - 66) + ' 296 C' + (DX - 40) + ' 292 ' + (DX - 18) + ' 290 ' + (DX - 2) + ' 280Z', fill: 'var(--sage)' }, svg);
      svgEl('path', { d: 'M' + (DX + 2) + ' 286 C' + (DX + 36) + ' 270 ' + (DX + 56) + ' 280 ' + (DX + 64) + ' 296 C' + (DX + 40) + ' 294 ' + (DX + 18) + ' 294 ' + (DX + 2) + ' 286Z', fill: 'var(--sage)' }, svg);
      var head = svgEl('g', { transform: 'translate(' + DX + ' ' + DY + ')' }, svg);
      for (var i = 0; i < SEEDS; i++) {
        var a = i * 360 / SEEDS;
        var g = svgEl('g', { transform: 'rotate(' + a + ') translate(8 0)' }, head);
        drawSeed(g);
        seedEls.push({ el: g, ang: a, gone: false });
      }
      svgEl('circle', { cx: 0, cy: 0, r: 9, fill: '#b99a6b', stroke: '#8d7248', 'stroke-width': 1.5 }, head);
      fly = svgEl('g', {}, svg);
      smokeLayer = svgEl('g', {}, svg);
    }
    function launch(i) {
      var s = seedEls[i]; if (s.gone) return;
      s.gone = true; s.el.setAttribute('visibility', 'hidden'); gone++;
      var r = s.ang * Math.PI / 180;
      var g = svgEl('g', {}, fly); drawSeed(g);
      flying.push({ el: g, x: DX + Math.cos(r) * 42, y: DY + Math.sin(r) * 42, rot: s.ang, vx: 40 + Math.random() * 80, vy: -(10 + Math.random() * 40), vr: (Math.random() - .5) * 90, life: 0, max: 4 + Math.random() * 2 });
    }
    function stepFly(dt, t) {
      for (var k = flying.length - 1; k >= 0; k--) {
        var f = flying[k];
        f.life += dt; f.x += (f.vx + Math.sin(t / 400 + k) * 14) * dt; f.y += (f.vy + Math.cos(t / 500 + k) * 10) * dt; f.rot += f.vr * dt;
        f.el.setAttribute('transform', 'translate(' + f.x.toFixed(1) + ' ' + f.y.toFixed(1) + ') rotate(' + f.rot.toFixed(1) + ') scale(.7)');
        f.el.setAttribute('opacity', Math.max(0, 1 - f.life / f.max).toFixed(2));
        if (f.life >= f.max) { fly.removeChild(f.el); flying.splice(k, 1); }
      }
    }
    function setStatus(kind, text) { if (lastStatus !== kind + text) { lastStatus = kind + text; statusEl.className = 'status ' + kind; statusEl.textContent = text; } }

    function puff() {
      for (var k = 0; k < 7; k++) {
        var el = svgEl('circle', { cx: CX, cy: WICK_Y - 6, r: 5, fill: '#9aa3a6', opacity: .55 }, smokeLayer);
        smokes.push({ el: el, x: CX + (Math.random() - .5) * 8, y: WICK_Y - 6 - k * 4, vx: (Math.random() - .3) * 26, vy: -(30 + Math.random() * 30), r: 4 + Math.random() * 4, life: 0, max: 1.6 + Math.random() });
      }
    }
    function stepSmoke(dt) {
      for (var k = smokes.length - 1; k >= 0; k--) {
        var s = smokes[k];
        s.life += dt; s.x += s.vx * dt; s.y += s.vy * dt; s.r += 9 * dt;
        s.el.setAttribute('cx', s.x.toFixed(1)); s.el.setAttribute('cy', s.y.toFixed(1)); s.el.setAttribute('r', s.r.toFixed(1));
        s.el.setAttribute('opacity', Math.max(0, .55 * (1 - s.life / s.max)).toFixed(2));
        if (s.life >= s.max) { smokeLayer.removeChild(s.el); smokes.splice(k, 1); }
      }
    }
    function frame(m) {
      var dt = m.dt || 1 / 60, kind = 'idle', msg, target = 0;
      var ready = !needMic(m) && !m.calibrating;
      var st = m.strength || 0, strong = false;
      if (!ready) {
        msg = m.calibrating ? 'Калибровка тишины… помолчите пару секунд' : 'Нажмите «Включить микрофон»';
        target = Math.sin(m.t / 900) * 2;
      } else if (out) {
        kind = 'warn'; msg = 'Слишком сильно — свеча погасла. Сейчас зажжётся снова, выдыхайте мягче';
        if (m.active) outTimer = Math.max(outTimer, 0.6); else outTimer -= dt;
        if (outTimer <= 0) { out = false; }
      } else if (m.active) {
        strong = st > 0.85 || m.tooLoudSpike;
        strongT = strong ? strongT + dt : Math.max(0, strongT - dt * 2);
        target = 6 + 46 * st + (strong ? (Math.random() - .5) * 14 : 0);
        if (strongT > 0.7) { out = true; outTimer = 1.6; strongT = 0; puff(); }
        if (strong) { kind = 'warn'; msg = 'Сильно! Пламя вот-вот погаснет — выдыхайте мягче'; }
        else { kind = 'good'; msg = 'Ровный выдох — пламя наклонилось. Держите!'; }
        seedClock += dt * (0.6 + 1.4 * st);
        var want = Math.min(SEEDS, Math.floor(seedClock / 0.3));
        for (var i = 0; i < want; i++) launch(i);
      } else {
        strongT = 0;
        if (m.transientFiltered) { kind = 'warn'; msg = 'Резкий звук (клавиши) отфильтрован — нужен ровный выдох'; }
        else msg = m.mode === 'manual' ? 'Удерживайте кнопку и выдыхайте на свечу' : 'Подуйте на свечу мягко и ровно';
        target = Math.sin(m.t / 700) * 2.5;
      }
      if (!ready) out = false;
      ang = lerp(ang, out ? 0 : target, smoothK(dt, strong ? 0.04 : 0.12));
      fsize = lerp(fsize, out ? 0 : 1, smoothK(dt, out ? 0.05 : 0.35));
      var sy = (1 - 0.22 * Math.abs(ang) / 52) * fsize, sx = (1 + 0.1 * Math.abs(ang) / 52) * fsize;
      flame.setAttribute('transform', 'rotate(' + ang.toFixed(1) + ') scale(' + Math.max(sx, 0.001).toFixed(3) + ' ' + Math.max(sy, 0.001).toFixed(3) + ')');
      glow.setAttribute('opacity', (Math.max(0, 0.28 - Math.abs(ang) / 220) * fsize).toFixed(2));
      glow.setAttribute('cx', (CX + ang * 0.9).toFixed(1));
      setStatus(kind, msg);
      stepFly(dt, m.t);
      stepSmoke(dt);

      if (ready && m.active) {
        if (m.continuousDuration > stats.bestCandle) { stats.bestCandle = m.continuousDuration; saveSoon(); }
        if (m.continuousDuration > stats.bestExhale) { stats.bestExhale = m.continuousDuration; saveSoon(); }
      }
      setText($('cdNow'), fmtSec(ready && m.active ? m.continuousDuration : 0));
      setText($('cdBest'), fmtSec(stats.bestCandle));
      setText($('cdSeeds'), gone + ' / ' + SEEDS);
    }
    function resetSeeds() {
      seedClock = 0; gone = 0;
      seedEls.forEach(function (s) { s.gone = false; s.el.removeAttribute('visibility'); });
    }
    $('seedReset').addEventListener('click', resetSeeds);
    return { init: build, frame: frame };
  })();

  /* ==================== 2. Диафрагмальное дыхание ==================== */
  var Breath = (function () {
    var running = false, raf = 0, t0 = 0, cycles = 0, lastCycle = 0;
    var circle = $('breathCircle'), phaseEl = $('breathPhase'), countEl = $('breathCount'), btn = $('breathBtn');
    var MIN = 0.55;
    function seq() {
      var p = settings.preset.split('-').map(Number);
      var s = [{ n: 'Вдох', d: p[0], k: 'in' }];
      if (p[1]) s.push({ n: 'Задержка', d: p[1], k: 'hold' });
      s.push({ n: 'Выдох', d: p[2], k: 'out' });
      if (p[3]) s.push({ n: 'Пауза', d: p[3], k: 'rest' });
      return s;
    }
    var ease = function (x) { return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; };
    function draw(scale, k, name, count) {
      circle.style.transform = 'scale(' + scale.toFixed(3) + ')';
      circle.className = 'breath-circle' + (k === 'hold' || k === 'rest' ? ' hold' : k === 'out' ? ' out' : '');
      setText(phaseEl, name); setText(countEl, String(count));
    }
    function tick(ts) {
      if (!running) return;
      var s = seq(), total = s.reduce(function (a, b) { return a + b.d; }, 0);
      var el = (ts - t0) / 1000, cyc = Math.floor(el / total), pos = el - cyc * total;
      if (cyc !== lastCycle) { cycles = cyc; lastCycle = cyc; setText($('breathCycles'), String(cycles)); }
      var acc = 0, ph = s[0], prev = MIN, i;
      for (i = 0; i < s.length; i++) { if (pos < acc + s[i].d) { ph = s[i]; break; } acc += s[i].d; }
      var f = clamp((pos - acc) / ph.d, 0, 1), scale;
      if (ph.k === 'in') scale = lerp(MIN, 1, ease(f));
      else if (ph.k === 'out') scale = lerp(1, MIN, ease(f));
      else if (ph.k === 'hold') scale = 1;
      else scale = MIN;
      draw(scale, ph.k, ph.n, Math.max(1, Math.ceil(ph.d - (pos - acc) - 1e-6)));
      raf = requestAnimationFrame(tick);
    }
    function start() {
      running = true; t0 = performance.now(); cycles = 0; lastCycle = 0; setText($('breathCycles'), '0');
      btn.textContent = 'Стоп'; btn.classList.add('is-on');
      raf = requestAnimationFrame(tick);
    }
    function stop() {
      if (!running && !raf) return;
      running = false; cancelAnimationFrame(raf); raf = 0;
      btn.textContent = 'Начать'; btn.classList.remove('is-on');
      circle.style.transform = 'scale(' + MIN + ')'; circle.className = 'breath-circle';
      setText(phaseEl, cycles ? 'Хорошо! Циклов: ' + cycles : 'Готовы?'); setText(countEl, '—');
    }
    btn.addEventListener('click', function () { running ? stop() : start(); });
    bindSeg('presetSeg', function () { return settings.preset; }, function (v) {
      settings.preset = v; saveSettings();
      if (running) { t0 = performance.now(); cycles = 0; lastCycle = 0; setText($('breathCycles'), '0'); }
    });
    return { stop: stop };
  })();

  /* ==================== Распознавание речи (Web Speech API) ==================== */
  var Speech = (function () {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var rec = null, want = false, owner = null, base = 0, lastLen = 0, restarts = 0;
    function supported() { return !!SR; }
    function start(o) {
      owner = o; want = true; base = 0; lastLen = 0; restarts = 0;
      if (engine.micOn) { micWasOn = true; engine.stopMic(); refreshMicBtn(); }
      if (rec) { try { rec.onend = null; rec.abort(); } catch (x) { /* ignore */ } }
      rec = new SR();
      rec.lang = 'ru-RU'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
      rec.onresult = function (ev) {
        lastLen = ev.results.length;
        var txt = '';
        for (var i = base; i < ev.results.length; i++) txt += ' ' + ev.results[i][0].transcript;
        if (owner && owner.onText) owner.onText(txt.trim());
      };
      rec.onerror = function (ev) {
        var err = ev && ev.error;
        if (err === 'no-speech' || err === 'aborted') return;
        var msg = err === 'not-allowed' || err === 'service-not-allowed'
          ? 'Доступ к микрофону для распознавания речи запрещён. Разрешите микрофон и распознавание речи в настройках браузера (iPhone: Настройки → Safari → Микрофон; также должна быть включена Siri/Диктовка).'
          : err === 'network' ? 'Сервис распознавания речи браузера недоступен (нет связи). Проверьте интернет или включите режим «Автотемп».'
          : err === 'audio-capture' ? 'Микрофон не найден или занят другим приложением.'
          : 'Ошибка распознавания речи: ' + err + '. Попробуйте ещё раз.';
        want = false;
        if (owner && owner.onError) owner.onError(msg);
      };
      rec.onend = function () {
        if (want && restarts < 200) {
          restarts++; base = 0; lastLen = 0;
          if (owner && owner.onRestart) owner.onRestart();
          try { rec.start(); } catch (x) { setTimeout(function () { if (want) { try { rec.start(); } catch (y) { /* ignore */ } } }, 250); }
        } else if (owner && owner.onStop) owner.onStop();
      };
      try { rec.start(); } catch (x) { want = false; if (owner && owner.onError) owner.onError('Не удалось запустить распознавание речи.'); }
    }
    function resetBase() { base = lastLen; }
    function stop() { want = false; if (rec) { try { rec.stop(); } catch (x) { /* ignore */ } } }
    return { supported: supported, start: start, stop: stop, resetBase: resetBase, isOn: function () { return want; } };
  })();

  /* ---------- сопоставление распознанных слов с текстом ---------- */
  var Match = (function () {
    function norm(s) {
      return String(s).toLowerCase().replace(/ё/g, 'е').replace(/[‐-―-]/g, ' ').replace(/[^a-zа-я0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    }
    function lev(a, b) {
      if (Math.abs(a.length - b.length) > 2) return 9;
      var prev = [], cur, i, j;
      for (j = 0; j <= b.length; j++) prev[j] = j;
      for (i = 1; i <= a.length; i++) {
        cur = [i];
        for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
      }
      return prev[b.length];
    }
    function word(a, b) {
      if (a === b) return true;
      var mn = Math.min(a.length, b.length);
      if (mn < 3) return false;
      var cp = 0; while (cp < mn && a[cp] === b[cp]) cp++;
      if (cp >= Math.max(3, mn - 2)) return true;           // окончания/падежи
      if (mn >= 4 && lev(a, b) <= (mn >= 7 ? 2 : 1)) return true;
      return false;
    }
    /* targets — нормализованные слова, heard — распознанные. Возвращает число подряд совпавших и признак завершения. */
    function progress(targets, heard) {
      var p = 0, n = targets.length, lastHit = false;
      for (var k = 0; k < heard.length && p < n; k++) {
        var h = heard[k];
        if (word(h, targets[p])) p++;
        else if (p + 1 < n && word(h, targets[p + 1])) p += 2;                                   // пропущено 1 слово
        else if (p + 2 < n && targets[p].length <= 3 && targets[p + 1].length <= 3 && word(h, targets[p + 2])) p += 3;
        if (word(h, targets[n - 1]) && p >= n - 1) lastHit = true;
      }
      if (!lastHit && heard.length && word(heard[heard.length - 1], targets[n - 1]) && p >= Math.ceil(0.7 * n)) lastHit = true;
      return { p: p, complete: p >= n || (lastHit && p >= Math.ceil(0.7 * n)) };
    }
    return { norm: norm, progress: progress, word: word };
  })();

  /* ==================== 4. Фразы на выдохе ==================== */
  var Phrases = (function () {
    var BANK = {
      short: ['Я дышу спокойно.', 'Мне хватает воздуха.', 'Говорю не спеша.', 'Сначала выдох, потом слово.', 'Голос идёт ровно.', 'Доброе утро.', 'Я начинаю мягко.', 'Всё получается.'],
      medium: ['Я делаю вдох и начинаю говорить на плавном выдохе.', 'Сегодня я говорю спокойно и не тороплюсь.', 'Каждое слово тянется за предыдущим, как ровная нитка.', 'Мой голос звучит мягко, а дыхание остаётся ровным.', 'Я могу сделать паузу, вдохнуть и продолжить.', 'Утром я пью чай и смотрю, как за окном светает.'],
      long: ['Я спокойно делаю вдох, мягко начинаю говорить, и воздуха мне хватает до самого конца этой фразы.', 'Когда я говорю не торопясь, слова получаются чёткими, голос звучит ровно, а дыхание помогает мне.', 'Вечером я люблю гулять по тихой улице, слушать шаги и думать о том, что день прошёл хорошо.', 'Если я чувствую напряжение, то делаю паузу, расслабляю плечи, вдыхаю и продолжаю говорить плавно.']
    };
    var MS = { slow: 360, mid: 280, fast: 215 };
    var idx = 0, state = 'idle', words = [], targets = [], matched = 0, timer = 0, raf = 0, doneCount = 0;
    var textEl = $('phraseText'), cueEl = $('phraseCue'), resEl = $('phraseResult'), startBtn = $('phraseStart'), heardEl = $('phHeard'), noteEl = $('phNote');
    var autoT0 = 0, autoStarts = [], autoTotal = 0;

    function list() { return BANK[settings.len] || BANK.short; }
    function syl(w) { var m = w.toLowerCase().match(/[аеёиоуыэюя]/g); return Math.max(1, m ? m.length : 1); }
    function cue(text, cls) { setCls(cueEl, 'cue' + (cls ? ' ' + cls : '')); setText(cueEl, text); }
    function render() {
      var phrase = list()[idx % list().length];
      textEl.textContent = '';
      words = phrase.split(' ').map(function (w) {
        var sp = document.createElement('span'); sp.className = 'w'; sp.textContent = w;
        textEl.appendChild(sp); textEl.appendChild(document.createTextNode(' '));
        return { el: sp, text: w };
      });
      targets = words.map(function (w) { return Match.norm(w.text).join(''); });
      matched = 0; paint(0);
      var t = 0; autoStarts = [];
      words.forEach(function (w) { autoStarts.push(t); t += syl(w.text) * MS[settings.pace]; if (/[,;:]$/.test(w.text)) t += 450; });
      autoTotal = t;
    }
    function paint(n) { words.forEach(function (w, i) { w.el.className = 'w' + (i < n ? ' spoken' : i === n && state === 'listen' ? ' next' : ''); }); }
    function setCount() { setText($('phDone'), String(doneCount)); }
    function nextPhrase() { idx = (idx + 1) % list().length; render(); }
    function complete() {
      state = 'flash'; Speech.resetBase();
      words.forEach(function (w) { w.el.className = 'w spoken'; });
      cue('✓ Отлично! Следующая фраза…', 'ok'); doneCount++; setCount();
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (state !== 'flash') return;
        nextPhrase(); heardEl.textContent = '';
        state = 'listen'; paint(0); cue('Слушаю — читайте фразу');
      }, 650);
    }
    var listener = {
      onText: function (txt) {
        if (state !== 'listen') return;
        setText(heardEl, 'Распознано: ' + (txt.length > 90 ? '…' + txt.slice(-90) : txt));
        var r = Match.progress(targets, Match.norm(txt));
        if (r.p > matched) { matched = r.p; paint(matched); }
        if (r.complete) complete();
      },
      onRestart: function () { /* новая сессия распознавания — продолжаем ту же фразу */ },
      onError: function (msg) { stopAll(); noteEl.hidden = false; noteEl.textContent = msg; },
      onStop: function () {}
    };
    function stopAll() {
      clearTimeout(timer); cancelAnimationFrame(raf); raf = 0;
      if (Speech.isOn()) Speech.stop();
      state = 'idle'; startBtn.textContent = 'Старт'; startBtn.classList.remove('is-on'); cue('Нажмите «Старт»'); paint(matched);
    }
    // автотемп (без распознавания)
    function autoTick(ts) {
      if (state !== 'auto') return;
      var el = ts - autoT0;
      if (el < 2000) { cue('Вдох… ' + Math.ceil((2000 - el) / 1000), 'inhale'); }
      else {
        var c = el - 2000, i = -1;
        for (var k = 0; k < autoStarts.length; k++) if (c > autoStarts[k]) i = k;
        cue('Выдох — читаем плавно (автотемп)');
        words.forEach(function (w, n) { w.el.className = 'w' + (n < i ? ' spoken' : n === i ? ' next' : ''); });
        if (c >= autoTotal + 300) { doneCount++; setCount(); cue('✓ Готово! Следующая фраза…', 'ok'); nextPhrase(); autoT0 = ts + 700; }
      }
      raf = requestAnimationFrame(autoTick);
    }
    function start() {
      if (state !== 'idle') { stopAll(); return; }
      resEl.textContent = '';
      if (settings.speech === 'sr' && !Speech.supported()) {
        noteEl.hidden = false; noteEl.textContent = 'Ваш браузер не поддерживает распознавание речи (Web Speech API). Используйте Safari на iPhone/Mac или Chrome — или режим «Автотемп».';
        return;
      }
      noteEl.hidden = true;
      startBtn.textContent = 'Стоп'; startBtn.classList.add('is-on');
      render();
      if (settings.speech === 'sr') {
        state = 'listen'; paint(0); heardEl.textContent = '';
        cue('Слушаю — читайте фразу');
        Speech.start(listener);
      } else {
        state = 'auto'; autoT0 = performance.now(); raf = requestAnimationFrame(autoTick);
      }
    }
    startBtn.addEventListener('click', start);
    $('phraseNext').addEventListener('click', function () { var was = state; if (was === 'auto') { autoT0 = performance.now(); } nextPhrase(); heardEl.textContent = ''; if (was === 'listen') { Speech.resetBase(); paint(0); } });
    bindSeg('lenSeg', function () { return settings.len; }, function (v) { settings.len = v; idx = 0; saveSettings(); render(); if (state === 'listen') Speech.resetBase(); });
    bindSeg('paceSeg', function () { return settings.pace; }, function (v) { settings.pace = v; saveSettings(); render(); });
    var syncSpeech = bindSeg('speechSeg', function () { return settings.speech; }, function (v) { stopAll(); settings.speech = v; saveSettings(); refreshNote(); });
    function refreshNote() {
      $('paceField').hidden = settings.speech !== 'auto';
      heardEl.hidden = settings.speech !== 'sr';
      if (settings.speech === 'sr' && !Speech.supported()) { noteEl.hidden = false; noteEl.textContent = 'Ваш браузер не поддерживает распознавание речи. Выберите «Автотемп» или откройте сайт в Safari / Chrome.'; }
      else noteEl.hidden = true;
    }
    if (!Speech.supported() && settings.speech === 'sr') { settings.speech = 'auto'; syncSpeech(); }
    idx = Math.floor(Math.random() * BANK.short.length);
    render(); refreshNote();
    return { cancel: stopAll, _state: function () { return { state: state, idx: idx, matched: matched, done: doneCount }; } };
  })();

  /* ==================== 5. Чтение рассказа на выдохе ==================== */
  var Story = (function () {
    var TEXTS = {
      short: 'Утро было тихим и светлым. Над рекой поднимался лёгкий туман, а в саду пели птицы. Я открыл окно, вдохнул свежий воздух и улыбнулся. День обещал быть спокойным и добрым.',
      medium: 'В маленьком городе у моря жил старый смотритель маяка. Каждый вечер он поднимался по винтовой лестнице, зажигал огонь и долго смотрел на волны. Корабли видели его свет издалека и спокойно возвращались домой. Смотритель любил эту тишину, шум прибоя и запах солёного ветра. Ему казалось, что вместе с маяком светится и его сердце.',
      long: 'Осенью мы с дедушкой ходили в лес за грибами. Мы выходили рано утром, когда трава ещё была покрыта росой, а солнце только поднималось над полем. Дедушка шёл не спеша, внимательно смотрел под ноги и рассказывал мне о деревьях, птицах и следах животных. Он говорил, что в лесу нельзя торопиться: лес любит тех, кто идёт тихо и дышит ровно. Мы находили белые грибы под старыми елями, подберёзовики у края болота и целые семьи лисичек в мягком мху. К обеду корзины становились тяжёлыми, а мы садились на поваленное дерево, пили горячий чай из термоса и слушали, как шумят верхушки сосен. Эти прогулки научили меня главному: спокойствие помогает увидеть то, мимо чего легко пройти.'
    };
    var chunks = [], cur = 0, matched = 0, state = 'idle', wordsRead = 0, readMs = 0, lastTs = 0, timer = 0, raf = 0, autoT0 = 0;
    var view = $('storyView'), cueEl = $('storyCue'), heardEl = $('stHeard'), noteEl = $('stNote'), startBtn = $('storyStart');
    var customEl = $('storyCustom'), customText = LS.get('rt.custom', '') || '';

    function chunkText(text) {
      var tokens = String(text).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
      var clauses = [], curC = [];
      tokens.forEach(function (t) { curC.push(t); if (/[.!?…;:,—–]["»)]*$/.test(t) || t === '—' || t === '–') { clauses.push(curC); curC = []; } });
      if (curC.length) clauses.push(curC);
      var out = [], buf = [];
      function flush() { if (buf.length) { out.push(buf); buf = []; } }
      clauses.forEach(function (c) {
        if (c.length > 9) {
          flush();
          var parts = Math.ceil(c.length / 8), size = Math.ceil(c.length / parts);
          for (var i = 0; i < c.length; i += size) out.push(c.slice(i, i + size));
          return;
        }
        var endsSentence = /[.!?…]["»)]*$/.test(c[c.length - 1]);
        if (buf.length + c.length <= 9) { buf = buf.concat(c); }
        else { flush(); buf = c.slice(); }
        if (buf.length >= 5 || (endsSentence && buf.length >= 3)) flush();
      });
      flush();
      // слишком короткий хвост присоединяем к предыдущему фрагменту
      for (var k = out.length - 1; k > 0; k--) if (out[k].length < 3 && out[k - 1].length + out[k].length <= 10) { out[k - 1] = out[k - 1].concat(out[k]); out.splice(k, 1); }
      return out;
    }
    function currentText() {
      if (settings.story === 'custom') return (customText || '').trim();
      return TEXTS[settings.story] || TEXTS.short;
    }
    function build() {
      var text = currentText();
      view.textContent = '';
      chunks = chunkText(text).map(function (ws, ci) {
        var span = document.createElement('span'); span.className = 'chunk';
        var w = ws.map(function (t) { var s = document.createElement('span'); s.className = 'w'; s.textContent = t; span.appendChild(s); span.appendChild(document.createTextNode(' ')); return { el: s, text: t, n: Match.norm(t).join('') }; });
        w = w.filter(function (x) { return x.n; });
        view.appendChild(span);
        var br = null;
        if (ci < 9999) { br = document.createElement('span'); br.className = 'breath-mark'; br.textContent = '· вдох ·'; view.appendChild(br); }
        return { el: span, words: w, br: br };
      });
      if (chunks.length && chunks[chunks.length - 1].br) { view.removeChild(chunks[chunks.length - 1].br); chunks[chunks.length - 1].br = null; }
      if (!chunks.length) { view.textContent = settings.story === 'custom' ? 'Вставьте свой текст в поле ниже и нажмите «Использовать мой текст».' : ''; }
      cur = 0; matched = 0; wordsRead = 0; readMs = 0;
      renderState();
    }
    function totalWords() { return chunks.reduce(function (s, c) { return s + c.words.length; }, 0); }
    function renderState() {
      chunks.forEach(function (c, i) {
        c.el.className = 'chunk' + (i < cur ? ' read' : i === cur && state !== 'idle' ? ' current' : i === cur ? ' upnext' : '');
        c.words.forEach(function (w, j) { w.el.className = 'w' + (i < cur || (i === cur && j < matched) ? ' spoken' : i === cur && j === matched && state === 'listen' ? ' next' : ''); });
        if (c.br) c.br.className = 'breath-mark' + (i < cur ? ' passed' : '');
      });
      var n = chunks.length, pct = n ? Math.round(Math.min(cur, n) / n * 100) : 0;
      setText($('stChunk'), n ? Math.min(cur + 1, n) + ' из ' + n : '—');
      $('stBar').style.width = pct + '%';
      setText($('stPct'), pct + '%');
      setText($('stWords'), wordsRead + ' / ' + totalWords());
      var min = readMs / 60000;
      setText($('stPace'), min > 0.05 && wordsRead ? Math.round(wordsRead / min) + ' сл/мин' : '—');
    }
    function scrollToCur() { var c = chunks[cur]; if (c && c.el.scrollIntoView) { try { c.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (x) { /* ignore */ } } }
    function tickTime() { var now = performance.now(); if (lastTs && (state === 'listen' || state === 'auto')) readMs += now - lastTs; lastTs = now; }
    function advance(counted) {
      tickTime();
      var c = chunks[cur]; if (!c) return;
      if (counted) wordsRead += c.words.length - (counted === 'partial' ? 0 : 0);
      cur++; matched = 0;
      Speech.resetBase(); heardEl.textContent = '';
      if (cur >= chunks.length) { finish(); return; }
      var prevState = state;
      state = 'inhale'; renderState();
      var br = chunks[cur - 1].br; if (br) br.classList.add('inhale-now');
      setCls(cueEl, 'cue inhale'); setText(cueEl, '· вдох ·');
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (br) br.classList.remove('inhale-now');
        if (state !== 'inhale') return;
        state = prevState === 'auto' ? 'auto' : 'listen'; lastTs = performance.now();
        if (state === 'auto') autoT0 = performance.now();
        setCls(cueEl, 'cue'); setText(cueEl, state === 'auto' ? 'Читайте фрагмент на одном выдохе (автотемп)' : 'Читайте фрагмент на одном выдохе');
        renderState(); scrollToCur();
      }, 700);
    }
    function finish() {
      state = 'idle'; Speech.stop(); cancelAnimationFrame(raf); raf = 0;
      startBtn.textContent = 'Старт'; startBtn.classList.remove('is-on');
      renderState();
      var min = readMs / 60000;
      setCls(cueEl, 'cue ok'); setText(cueEl, '✓ Рассказ прочитан!');
      $('stResult').textContent = 'Прочитано слов: ' + wordsRead + ' за ' + fmtSec(readMs / 1000) + (min > 0.05 && wordsRead ? ', темп ' + Math.round(wordsRead / min) + ' слов/мин.' : '.') + ' Отлично — Вы дочитали до конца!';
    }
    var listener = {
      onText: function (txt) {
        if (state !== 'listen') return;
        tickTime();
        setText(heardEl, 'Распознано: ' + (txt.length > 90 ? '…' + txt.slice(-90) : txt));
        var c = chunks[cur]; if (!c) return;
        var r = Match.progress(c.words.map(function (w) { return w.n; }), Match.norm(txt));
        if (r.p > matched) { matched = Math.min(r.p, c.words.length); renderState(); }
        if (r.complete) { matched = c.words.length; renderState(); advance(true); }
      },
      onError: function (msg) { pause(); noteEl.hidden = false; noteEl.textContent = msg; },
      onRestart: function () {}, onStop: function () {}
    };
    function syl(w) { var m = w.toLowerCase().match(/[аеёиоуыэюя]/g); return Math.max(1, m ? m.length : 1); }
    function autoTick(ts) {
      if (state !== 'auto' && state !== 'inhale') return;
      if (state === 'auto') {
        tickTime();
        var c = chunks[cur], el = ts - autoT0, t = 0, i = 0;
        for (var k = 0; k < c.words.length; k++) { t += syl(c.words[k].text) * 300; if (el > t) i = k + 1; }
        if (i !== matched) { matched = i; renderState(); }
        if (matched >= c.words.length) advance(true);
      }
      raf = requestAnimationFrame(autoTick);
    }
    function start() {
      if (state !== 'idle') { pause(); return; }
      if (!chunks.length) { build(); if (!chunks.length) return; }
      if (cur >= chunks.length) build();
      $('stResult').textContent = '';
      var useSr = settings.speech === 'sr' && Speech.supported();
      if (settings.speech === 'sr' && !Speech.supported()) { noteEl.hidden = false; noteEl.textContent = 'Браузер не поддерживает распознавание речи — включён автотемп. Также можно переходить кнопкой «Следующий фрагмент».'; }
      startBtn.textContent = 'Стоп'; startBtn.classList.add('is-on');
      lastTs = performance.now();
      if (useSr) { state = 'listen'; Speech.start(listener); setCls(cueEl, 'cue'); setText(cueEl, 'Читайте фрагмент на одном выдохе'); }
      else { state = 'auto'; autoT0 = performance.now(); raf = requestAnimationFrame(autoTick); setCls(cueEl, 'cue'); setText(cueEl, 'Читайте фрагмент на одном выдохе (автотемп)'); }
      renderState(); scrollToCur();
    }
    function pause() {
      if (state === 'idle') return;
      tickTime(); clearTimeout(timer); cancelAnimationFrame(raf); raf = 0;
      Speech.stop();
      state = 'idle'; startBtn.textContent = 'Старт'; startBtn.classList.remove('is-on');
      setCls(cueEl, 'cue'); setText(cueEl, 'Пауза. Нажмите «Старт», чтобы продолжить');
      renderState();
    }
    startBtn.addEventListener('click', start);
    $('storyRestart').addEventListener('click', function () { pause(); build(); setCls(cueEl, 'cue'); setText(cueEl, 'Нажмите «Старт»'); $('stResult').textContent = ''; });
    $('storyNextChunk').addEventListener('click', function () { if (cur < chunks.length) { if (state === 'idle') { tickTime(); wordsRead += chunks[cur].words.length; cur++; matched = 0; if (cur >= chunks.length) finish(); else renderState(); } else advance(true); } });
    $('storySkip').addEventListener('click', function () { if (cur < chunks.length) { if (state === 'idle') { cur++; matched = 0; if (cur >= chunks.length) finish(); else renderState(); } else advance(false); } });
    bindSeg('storySeg', function () { return settings.story; }, function (v) {
      pause(); settings.story = v; saveSettings();
      $('customBox').hidden = v !== 'custom';
      build(); setCls(cueEl, 'cue'); setText(cueEl, 'Нажмите «Старт»'); $('stResult').textContent = '';
    });
    $('storyUseCustom').addEventListener('click', function () {
      var t = customEl.value.trim();
      if (t.split(/\s+/).length < 3) { noteEl.hidden = false; noteEl.textContent = 'Вставьте текст хотя бы из нескольких слов.'; return; }
      noteEl.hidden = true;
      customText = t.slice(0, 20000); LS.set('rt.custom', customText); pause(); build();
      setCls(cueEl, 'cue'); setText(cueEl, 'Текст разбит на ' + chunks.length + ' фрагментов. Нажмите «Старт»');
    });
    customEl.value = LS.get('rt.custom', '') || '';
    $('customBox').hidden = settings.story !== 'custom';
    build();
    return { pause: pause, chunkText: chunkText, _state: function () { return { state: state, cur: cur, matched: matched, chunks: chunks.length, wordsRead: wordsRead }; } };
  })();
  window.__trainer = { Phrases: Phrases, Story: Story, Match: Match };

  /* ---------- главный цикл ---------- */
  engine.subscribe(function (m) {
    renderMic(m);
    if (tab === 'paint') Paint.frame(m);
    else if (tab === 'candle') Candle.frame(m);
  });

  engine.setGraceMs(0);
  Paint.init();
  Candle.init();
  setMode(settings.mode === 'manual' ? 'manual' : 'mic', true);
  refreshTimerBtn(settings.target);
  window.addEventListener('pagehide', function () { LS.set('rt.stats', stats); LS.set('rt.settings', settings); });
})();
