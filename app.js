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
  if ((settings.v | 0) < 8 || settings.speech === 'voice') settings.speech = 'sr';
  settings.v = 8;
  if (settings.speech !== 'sr' && settings.speech !== 'auto') settings.speech = 'sr';
  if (!settings.sailTarget) settings.sailTarget = 8;
  if (!settings.fric) settings.fric = 'С-с-с';
  if (!settings.sound) settings.sound = 'А';
  if (!settings.story) settings.story = 'short';
  var stats = Object.assign({ paintDone: 0, totalPlanks: 0, bestExhale: 0, bestCandle: 0, smoothSum: 0, smoothT: 0 }, LS.get('rt.stats', {}));
  var saveTimer = 0;
  function saveSoon() { if (saveTimer) return; saveTimer = setTimeout(function () { saveTimer = 0; LS.set('rt.stats', stats); LS.set('rt.settings', settings); }, 400); }
  function saveSettings() { LS.set('rt.settings', settings); }

  /* ---------- тема (линейные SVG-иконки) ---------- */
  var SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/>';
  var MOON = '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>';
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    $('themeIcon').innerHTML = t === 'dark' ? SUN : MOON;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#131C1E' : '#FAF7F2');
    if (window.__waveColors) window.__waveColors();
  }
  var theme = (function () { try { return localStorage.getItem('rt.theme') || 'light'; } catch (e) { return 'light'; } })();
  applyTheme(theme);
  $('themeBtn').addEventListener('click', function () {
    theme = theme === 'dark' ? 'light' : 'dark'; applyTheme(theme);
    try { localStorage.setItem('rt.theme', theme); } catch (e) { /* ignore */ }
  });

  /* ---------- тост ---------- */
  var toastEl = $('toast'), toastT = 0;
  function toast(msg, ms) { toastEl.textContent = msg; toastEl.hidden = false; clearTimeout(toastT); toastT = setTimeout(function () { toastEl.hidden = true; }, ms || 4000); }

  /* ---------- сегмент-кнопки ---------- */
  function bindSeg(id, getCur, onPick) {
    var root = $(id), btns = root.querySelectorAll('.seg-btn');
    function sync() { for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('is-on', btns[i].getAttribute('data-v') === String(getCur())); }
    for (var i = 0; i < btns.length; i++) btns[i].addEventListener('click', function (e) { onPick(e.currentTarget.getAttribute('data-v')); sync(); });
    sync();
    return sync;
  }

  /* ---------- навигация: 3 группы + чипы ---------- */
  var ICONS = {
    breath: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/>',
    paint: '<path d="M5 21V7.5L7 5l2 2.5V21M15 21V7.5L17 5l2 2.5V21M3 10.5h18M3 16.5h18"/>',
    candle: '<path d="M9 21v-9.5h6V21M12 11.5V9"/><path d="M12 8.5c-1.8-1.6-.4-4.4 0-5.5.6 1.4 2 3.6 0 5.5z"/>',
    sail: '<path d="M12 3v13M12 4.5c3.8 2.8 5.8 6.4 6 11H12M11 7c-2.6 2-4.2 4.8-4.5 8.5H11"/><path d="M3 19.5c2 1.4 4 1.4 6 0s4-1.4 6 0 4 1.4 6 0"/>',
    wave: '<path d="M2 12c2.5-5 5-5 7.5 0s5 5 7.5 0 3.5-3.5 5-1.5"/><path d="M2 17c2.5-2.6 5-2.6 7.5 0s5 2.6 7.5 0" opacity=".55"/>',
    pursed: '<circle cx="12" cy="12" r="7"/><path d="M8 12h8"/>',
    stepped: '<path d="M4 17h4v-4h4V9h4V5h4"/>',
    count: '<circle cx="12" cy="9" r="5"/><path d="M12 14v6M9 20h6"/>',
    sovt: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7" opacity=".55"/><circle cx="12" cy="12" r="10" opacity=".28"/>',
    gliss: '<path d="M3 17Q12 3 21 17"/>',
    artic: '<circle cx="12" cy="12" r="8"/><path d="M8.5 14.5c1.5 1.5 5.5 1.5 7 0"/>',
    syllables: '<path d="M3 12h4l2-4 3 8 2-4h7"/>',
    phrases: '<path d="M4 5h16v10H9.5L5 19v-4H4z"/><path d="M8 9h8M8 12h5"/>',
    story: '<path d="M3.5 5.5c3-1.2 6-1 8.5 1v13c-2.5-2-5.5-2.2-8.5-1zM20.5 5.5c-3-1.2-6-1-8.5 1v13c2.5-2 5.5-2.2 8.5-1z"/>'
  };
  var GROUPS = {
    breath: [['breath', 'Диафрагма'], ['pursed', 'Выдох 1:2'], ['stepped', 'Ступенчатый выдох']],
    exhale: [['candle', 'Свеча'], ['paint', 'Забор'], ['sail', 'Парусник'], ['count', 'Счёт на выдохе']],
    voice: [['wave', 'Шёлковая волна'], ['sovt', 'Мычание (SOVT)'], ['gliss', 'Глиссандо']],
    speech: [['artic', 'Артикуляция'], ['syllables', 'Слитная фонация'], ['phrases', 'Фразы'], ['story', 'Рассказ']]
  };
  var ALL_TABS = ['breath', 'pursed', 'stepped', 'candle', 'paint', 'sail', 'count', 'wave', 'sovt', 'gliss', 'artic', 'syllables', 'phrases', 'story'];
  var group = 'exhale', tab = 'paint', lastInGroup = { breath: 'breath', exhale: 'paint', voice: 'wave', speech: 'phrases' };
  var chipsEl = $('chips'), groupBtns = $('groupSeg').querySelectorAll('.seg-btn');
  function groupOf(t) { for (var g in GROUPS) { for (var i = 0; i < GROUPS[g].length; i++) if (GROUPS[g][i][0] === t) return g; } return 'exhale'; }
  function renderNav() {
    for (var i = 0; i < groupBtns.length; i++) groupBtns[i].classList.toggle('is-on', groupBtns[i].getAttribute('data-group') === group);
    chipsEl.textContent = '';
    GROUPS[group].forEach(function (x) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'chip' + (x[0] === tab ? ' is-on' : ''); b.setAttribute('data-tab', x[0]);
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', x[0] === tab ? 'true' : 'false');
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + ICONS[x[0]] + '</svg><span>' + x[1] + '</span>';
      b.addEventListener('click', function () { showTab(x[0]); });
      chipsEl.appendChild(b);
    });
  }
  for (var gi = 0; gi < groupBtns.length; gi++) groupBtns[gi].addEventListener('click', function (e) { showTab(lastInGroup[e.currentTarget.getAttribute('data-group')]); });

  var MIC_TABS = { paint: 1, candle: 1, sail: 1, count: 1, wave: 1, sovt: 1, gliss: 1 };
  function isSpeechTab(n) { return n === 'phrases' || n === 'story'; }
  function usesMic(n) { return !!MIC_TABS[n]; }
  var micWasOn = false;
  var liveStrip = $('liveStrip'), micOverlay = $('micOverlay'), parking = $('parking'), corridorEl = $('corridor');
  function placeStrip() {
    var panel = $('tab-' + tab), slot = panel.querySelector('.strip-slot');
    if (slot && usesMic(tab)) { if (liveStrip.parentNode !== slot) slot.appendChild(liveStrip); }
    else if (liveStrip.parentNode !== parking) parking.appendChild(liveStrip);
    updateOverlay();
  }
  function updateOverlay() {
    var sc = $('tab-' + tab).querySelector('.scene');
    var need = usesMic(tab) && settings.mode === 'mic' && !engine.micOn;
    if (need && sc) { if (micOverlay.parentNode !== sc) sc.appendChild(micOverlay); micOverlay.hidden = false; }
    else micOverlay.hidden = true;
  }
  var extra = null;
  var micArmed = false;
  var armBtns = Array.prototype.slice.call(document.querySelectorAll(".js-arm"));
  function setMicArmed(on) {
    micArmed = !!on;
    armBtns.forEach(function (b) {
      b.textContent = micArmed ? "Закончить" : "Начать";
      b.classList.toggle("is-on", micArmed);
    });
  }
  armBtns.forEach(function (b) {
    b.addEventListener("click", function () {
      if (micArmed) { setMicArmed(false); return; }
      if (tab === "paint" && Paint.resetIfDone) Paint.resetIfDone();
      setMicArmed(true);
      if (settings.mode === "mic" && !engine.micOn) startMic(false);
    });
  });

  function showTab(name) {
    var prev = tab;
    tab = name; group = groupOf(name); lastInGroup[group] = name;
    renderNav();
    ALL_TABS.forEach(function (t) { $('tab-' + t).hidden = t !== name; });
    if (name !== 'breath') Breath.stop();
    if (name !== 'phrases') Phrases.cancel();
    if (name !== 'story') Story.pause();
    if (extra) extra.stopAll();
    setMicArmed(false);
    engine.setProfile(name === 'paint' || name === 'candle' || name === 'sail' || name === 'count' ? 'breath' : 'voice');
    engine.setGraceMs(name === 'paint' ? 180 : name === 'sail' ? 140 : name === 'candle' ? 120 : 140);
    corridorEl.hidden = !(name === 'sail' || engine.breathDb != null);
    if (isSpeechTab(prev) && !isSpeechTab(name)) Speech.stop();
    if (isSpeechTab(name) && !usesMic(name) && engine.micOn) { micWasOn = true; engine.stopMic(); refreshMicBtn(); }
    if (usesMic(name) && micWasOn && settings.mode === 'mic' && !engine.micOn) { micWasOn = false; startMic(true); }
    placeStrip();
    if (name === 'wave') Wave.resize();
  }

  /* ---------- микрофон: панель-поповер ---------- */
  var micBtn = $('micBtn'), calBtn = $('calBtn'), sens = $('sens'), sensOut = $('sensOut'), micMsg = $('micMsg');
  var holdBtn = $('holdBtn'), timerBtn = $('timerBtn'), drawer = $('micDrawer'), micPill = $('micPill');
  var meter = $('meter'), meterFill = $('meterFill'), meterThr = $('meterThr'), meterText = $('meterText');
  var micPillText = $('micPillText'), micPillBar = $('micPillBar'), dbOut = $('dbOut'), thrOut = $('thrOut');
  var holdDown = false, timerUntil = 0, lastMeterNow = -1, glow = 0;

  function openDrawer(open) { drawer.hidden = !open; micPill.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  micPill.addEventListener('click', function (e) { e.stopPropagation(); openDrawer(drawer.hidden); });
  document.addEventListener('click', function (e) { if (!drawer.hidden && !drawer.contains(e.target) && !micPill.contains(e.target)) openDrawer(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !drawer.hidden) { openDrawer(false); micPill.focus(); } });

  function showMsg(text, ok) {
    if (!text) { micMsg.hidden = true; return; }
    micMsg.hidden = false; micMsg.textContent = text; micMsg.className = 'note' + (ok ? ' ok' : '');
  }
  var voiceRunGuard = null; // назначается ниже: реакция «Фраз»/«Рассказа» на потерю микрофона
  function setMode(mode, silent) {
    settings.mode = mode; saveSettings();
    engine.setMode(mode);
    holdDown = false; timerUntil = 0; refreshTimerBtn();
    $('modeMic').classList.toggle('is-on', mode === 'mic'); $('modeMic').setAttribute('aria-pressed', mode === 'mic');
    $('modeManual').classList.toggle('is-on', mode === 'manual'); $('modeManual').setAttribute('aria-pressed', mode === 'manual');
    $('micControls').hidden = mode !== 'mic';
    $('manualHint').hidden = mode !== 'manual';
    $('manualControls').hidden = mode !== 'manual';
    refreshMicBtn(); updateOverlay();
    if (!silent) showMsg('', true);
    if (mode === 'manual' && !silent && voiceRunGuard) voiceRunGuard('manual');
  }
  function refreshMicBtn() {
    micBtn.textContent = engine.micOn ? 'Выключить микрофон' : 'Включить микрофон';
    micBtn.classList.toggle('is-on', engine.micOn);
    calBtn.disabled = !engine.micOn;
    updateOverlay();
  }
  $('modeMic').addEventListener('click', function () { setMode('mic'); });
  $('modeManual').addEventListener('click', function () { setMode('manual'); });

  var startPromise = null;
  function startMic(quiet, keepMode) {
    if (engine.micOn) return Promise.resolve(true);
    if (startPromise) return startPromise;
    startPromise = doStartMic(quiet, keepMode).then(
      function (ok) { startPromise = null; return ok; },
      function (err) {
        startPromise = null; micBtn.disabled = false; refreshMicBtn();
        if (typeof console !== "undefined" && console.error) console.error("startMic error:", err);
        toast("Не удалось включить микрофон — попробуйте обновить страницу или выберите «Без микрофона»", 5000);
        return false;
      }
    );
    return startPromise;
  }
  async function doStartMic(quiet, keepMode) {
    if (settings.mode !== 'mic') setMode('mic', true);
    micBtn.disabled = true; micBtn.textContent = 'Запрашиваю доступ…';
    var res = await engine.start();
    micBtn.disabled = false;
    if (!res.ok) {
      refreshMicBtn();
      if (!quiet && !keepMode) { setMode('manual', true); showMsg(res.error + ' Включён режим «Без микрофона».'); openDrawer(true); }
      return false;
    }
    engine.setSensitivity(sens.value);
    refreshMicBtn();
    if (!quiet) runCalibration(true);
    return true;
  }
  micBtn.addEventListener('click', function () {
    if (engine.micOn) { engine.stopMic(); refreshMicBtn(); showMsg('Микрофон выключен.', true); return; }
    startMic(false);
  });
  micOverlay.addEventListener('click', function (e) { e.stopPropagation(); startMic(false); });
  var calOverlay = $('calOverlay'), calStep1 = $('calStep1'), calStep2 = $('calStep2');
  var calRingArc = $('calRingArc'), calNum = $('calNum'), calCheck = $('calCheck');
  var calTitle = $('calTitle'), calSub = $('calSub'), calLiveWrap = $('calLiveWrap'), calLiveBar = $('calLiveBar');
  var calActions = $('calActions'), calRetry = $('calRetry'), calSkip = $('calSkip');
  var CAL_CIRC = 213.6, calNoiseDb = -55, calCloseT = 0;

  function placeCalOverlay(show) {
    if (!calOverlay) return;
    if (show) {
      var sc = $('tab-' + tab).querySelector('.scene');
      if (sc && calOverlay.parentNode !== sc) sc.appendChild(calOverlay);
      calOverlay.hidden = false;
    } else {
      calOverlay.hidden = true;
    }
  }
  function setRing(p, cls, numText, showCheck) {
    calRingArc.setAttribute('stroke-dashoffset', (CAL_CIRC * (1 - clamp(p, 0, 1))).toFixed(1));
    calRingArc.setAttribute('class', 'cal-ring-arc' + (cls ? ' ' + cls : ''));
    calNum.hidden = !!showCheck;
    if (!showCheck) calNum.textContent = numText;
    calCheck.hidden = !showCheck;
  }
  function finishCalOverlay(msg, saveBreath) {
    calStep1.className = 'cal-step is-done'; calStep2.className = 'cal-step is-done';
    calLiveWrap.hidden = true; calActions.hidden = true;
    setRing(1, 'done', '', true);
    calTitle.textContent = 'Готово — коридор настроен';
    calSub.textContent = msg;
    calBtn.textContent = 'Калибровка (5 + 5 с)'; calBtn.disabled = !engine.micOn;
    sens.value = engine.sensitivity; sensOut.textContent = engine.sensitivity;
    settings.sens = engine.sensitivity;
    settings.noiseDb = engine.noiseDb;
    settings.breathDb = saveBreath ? engine.breathDb : null;
    saveSettings();
    corridorEl.hidden = !(tab === 'sail' || engine.breathDb != null);
    showMsg(msg, true);
    clearTimeout(calCloseT);
    calCloseT = setTimeout(function () { placeCalOverlay(false); }, 850);
  }
  function runCalStep2() {
    if (!engine.micOn) { placeCalOverlay(false); return; }
    calStep1.className = 'cal-step is-done'; calStep2.className = 'cal-step is-on';
    calTitle.textContent = 'Спокойно выдохните «ф-ф-ф»';
    calSub.textContent = 'Запоминаем силу Вашего ровного выдоха';
    calLiveWrap.hidden = false; calActions.hidden = true; calLiveBar.style.width = '0%';
    setRing(0, 'step2', '5', false);
    engine.calibrateBreath(calNoiseDb, 5000, function (p, lv) {
      var left = Math.max(1, Math.ceil((1 - p) * 5));
      setRing(p, 'step2', String(left), false);
      calLiveBar.style.width = Math.round(clamp(lv * 100, 0, 100)) + '%';
      calBtn.textContent = 'Шаг 2/2… ' + Math.round(p * 100) + '%';
    }).then(function (r) {
      if (!r.ok) {
        calTitle.textContent = 'Выдох не удалось поймать';
        calSub.textContent = 'Поднесите микрофон чуть ближе и выдохните «ф-ф-ф» ровнее';
        calLiveBar.style.width = '0%';
        calActions.hidden = false;
        calBtn.textContent = 'Калибровка (5 + 5 с)'; calBtn.disabled = !engine.micOn;
        return;
      }
      finishCalOverlay('Порог ' + Math.round(r.thresholdDb) + ' дБ · Ваш выдох ' + Math.round(r.breathDb) + ' дБ', true);
    }, function (err) {
      placeCalOverlay(false);
      calBtn.textContent = 'Калибровка (5 + 5 с)'; calBtn.disabled = !engine.micOn;
      showMsg(err && err.message ? err.message : 'Не удалось выполнить калибровку.');
    });
  }
  function runCalibration(auto) {
    if (!engine.micOn) return;
    if (auto && settings.breathDb != null && settings.noiseDb != null) {
      engine.setCalibration(settings.noiseDb, settings.breathDb);
      sens.value = engine.sensitivity; sensOut.textContent = engine.sensitivity;
      corridorEl.hidden = !(tab === 'sail' || engine.breathDb != null);
      showMsg('Микрофон включён (используется сохранённая калибровка).', true);
      return;
    }
    clearTimeout(calCloseT);
    openDrawer(false);
    calBtn.disabled = true;
    calStep1.className = 'cal-step is-on'; calStep2.className = 'cal-step';
    calTitle.textContent = 'Помолчите 5 секунд';
    calSub.textContent = 'Замеряем фон комнаты';
    calLiveWrap.hidden = true; calActions.hidden = true;
    setRing(0, '', '5', false);
    placeCalOverlay(true);
    showMsg('Калибровка: шаг 1 — тишина (5 с)…', true);
    engine.calibrateSilence(5000, function (p) {
      var left = Math.max(1, Math.ceil((1 - p) * 5));
      setRing(p, '', String(left), false);
      calBtn.textContent = 'Шаг 1/2… ' + Math.round(p * 100) + '%';
    }).then(function (r) {
      calNoiseDb = r.noiseDb;
      runCalStep2();
    }, function (err) {
      placeCalOverlay(false);
      calBtn.textContent = 'Калибровка (5 + 5 с)'; calBtn.disabled = !engine.micOn;
      showMsg(err && err.message ? err.message : 'Не удалось выполнить калибровку.');
    });
  }
  calRetry.addEventListener('click', function () { runCalStep2(); });
  calSkip.addEventListener('click', function () {
    finishCalOverlay('Порог настроен по тишине (' + Math.round(engine.thresholdDb) + ' дБ).', false);
  });
  calBtn.addEventListener('click', function () { runCalibration(false); });
  engine.onStatus(function (t) { showMsg(t); if (!calOverlay || calOverlay.hidden) openDrawer(true); });
  sens.addEventListener('input', function () { sensOut.textContent = sens.value; engine.setSensitivity(sens.value); settings.sens = +sens.value; saveSettings(); });
  if (settings.noiseDb != null && settings.breathDb != null) engine.setCalibration(settings.noiseDb, settings.breathDb);
  else engine.setSensitivity(settings.sens);
  sens.value = engine.sensitivity; sensOut.textContent = engine.sensitivity;

  function applyManual() { var on = holdDown || timerUntil > 0; engine.setManualHold(on); holdBtn.classList.toggle('is-down', on); holdBtn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  function timerSec() { return tab === 'sail' ? settings.sailTarget : settings.target; }
  function refreshTimerBtn(left) {
    var running = timerUntil > 0;
    timerBtn.classList.toggle('is-running', running);
    timerBtn.textContent = running ? 'Стоп · ' + Math.ceil(left || timerSec()) + ' с' : 'Таймер ' + timerSec() + ' с';
  }
  holdBtn.addEventListener('pointerdown', function (e) { e.preventDefault(); try { holdBtn.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } holdDown = true; applyManual(); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) { holdBtn.addEventListener(ev, function () { holdDown = false; applyManual(); }); });
  holdBtn.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  holdBtn.addEventListener('keydown', function (e) { if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); if (!e.repeat) { holdDown = true; applyManual(); } } });
  holdBtn.addEventListener('keyup', function (e) { if (e.code === 'Space' || e.code === 'Enter') { holdDown = false; applyManual(); } });
  window.addEventListener('keydown', function (e) {
    if (e.code !== 'Space' || settings.mode !== 'manual' || !usesMic(tab)) return;
    var t = e.target, tg = t && t.tagName;
    if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT' || (tg === 'BUTTON' && t !== holdBtn) || tg === 'SUMMARY') return;
    e.preventDefault();
    if (!e.repeat && t !== holdBtn) { holdDown = true; applyManual(); }
  });
  window.addEventListener('keyup', function (e) { if (e.code === 'Space' && holdDown && document.activeElement !== holdBtn) { holdDown = false; applyManual(); } });
  window.addEventListener('blur', function () { holdDown = false; applyManual(); });
  timerBtn.addEventListener('click', function () {
    if (timerUntil > 0) timerUntil = 0; else timerUntil = performance.now() + timerSec() * 1000;
    refreshTimerBtn(timerSec()); applyManual();
  });

  var CORRIDOR_DB = 16;
  function renderMic(m) {
    if (m.mode === 'manual' && timerUntil > 0) {
      var left = (timerUntil - m.t) / 1000;
      if (left <= 0) { timerUntil = 0; applyManual(); refreshTimerBtn(); } else refreshTimerBtn(left);
    }
    var pct = Math.round(m.level * 100);
    meterFill.style.width = (m.level * 100).toFixed(1) + '%';
    meterThr.style.left = (m.threshold * 100).toFixed(1) + '%';
    var topDb = m.corridorTopDb != null ? m.corridorTopDb : (m.thresholdDb + CORRIDOR_DB);
    var over = tab === 'sail' && m.active && m.mode === 'mic' && m.db > topDb;
    if (!corridorEl.hidden) {
      var leftPct = m.threshold * 100;
      var rightPct = m.mode === 'manual' ? Math.min(100, leftPct + 40) : Math.max(leftPct + 12, (m.corridorTopLevel || 0.8) * 100);
      corridorEl.style.left = leftPct.toFixed(1) + '%';
      corridorEl.style.width = Math.max(0, Math.min(100, rightPct) - leftPct).toFixed(1) + '%';
    }
    setCls(meter, 'meter' + (m.tooLoudSpike ? ' spike' : over ? ' warn' : m.active ? ' over' : ''));
    if (pct !== lastMeterNow) { lastMeterNow = pct; meter.setAttribute('aria-valuenow', pct); }
    var txt;
    if (m.mode === 'manual') txt = m.active ? 'Выдох идёт' : 'Без микрофона — удерживайте кнопку';
    else if (!m.micOn) txt = 'Микрофон выключен';
    else if (m.calibrating) txt = 'Калибровка… не шумите';
    else txt = Math.round(m.db) + ' дБ · порог ' + Math.round(m.thresholdDb) + ' дБ' + (m.active ? (m.profile === 'voice' ? ' · голос' : ' · выдох') : '');
    setText(meterText, txt);
    setText(dbOut, m.micOn ? Math.round(m.db) + ' дБ' : '— дБ');
    setText(thrOut, Math.round(engine.thresholdDb) + ' дБ');
    setCls(micPill, 'mic-pill' + (m.mode === 'manual' ? ' manual' : m.micOn ? (m.active ? ' on live' : ' on') : ''));
    setText(micPillText, m.mode === 'manual' ? 'Без микрофона' : !m.micOn ? 'Микрофон' : m.calibrating ? 'Калибровка' : m.active ? 'Слышу' : 'Вкл.');
    micPillBar.style.width = (m.mode === 'mic' && m.micOn ? m.level * 100 : 0).toFixed(1) + '%';
    // мягкое свечение сцены в такт ровному выдоху/голосу
    glow = lerp(glow, m.active ? 0.55 + 0.45 * (m.strength || 0) : 0, smoothK(m.dt || 1 / 60, 0.2));
    var sc = $('tab-' + tab).querySelector('.scene');
    if (sc) sc.style.setProperty('--glow', glow.toFixed(3));
  }

  /* ---------- общая логика состояния ввода ---------- */
  function needMic(m) { return m.mode === 'mic' && !m.micOn; }

  /* ==================== 1. Красим забор ==================== */
  var Paint = (function () {
    var N = 8, X0 = 38, W = 80, GAP = 12, YB = 330, YT = 58, H = YB - YT;
    var PHRASES = ['Ф-ф-ф…', 'Ш-ш-ш…', 'С-с-с…', 'Х-х-х… (тёплый выдох)', 'Ф-ф-ф длинно', 'Ш-ш-ш тише', 'С-с-с ровно', 'Плавный выдох'];
    var COLORS = ['#6fa88b', '#3f8a8c', '#c8714f', '#d9a24d', '#8c7bb5', '#5b9bc7', '#d4788f', '#7aa35a'];
    var DARK = ['#4f8268', '#2c6466', '#9c503a', '#a97a2f', '#665890', '#3f7399', '#a85870', '#58793f'];
    var RATES = { soft: 6, mid: 14, hard: 28 };
    var svg = $('fence');
    var planks = [], drops = [], dropsLayer, brush, brushPaint;
    var idx = 0, cur = 0, done = false, needRelease = false, quietT = 0;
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
      if (last.status !== kind + text) { last.status = kind + text; statusEl.textContent = text; statusEl.className = 'scene-status status ' + kind; }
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
      var target = Math.max(2, Number(settings.target) || 6);

      if (!micArmed) {
        quietT = 0;
        msg = done ? 'Забор покрашен! Нажмите «Начать», чтобы покрасить заново' : 'Нажмите «Начать» и сделайте плавный выдох: ' + PHRASES[idx];
      } else if (needMic(m)) { msg = 'Нажмите «Включить микрофон»'; }
      else if (m.calibrating) { msg = 'Калибровка тишины… помолчите 5 секунд'; }
      else if (done) { kind = 'good'; msg = 'Забор покрашен! Отличная работа 🎉 Нажмите «Заново».'; }
      else if (needRelease) {
        if (!m.active) needRelease = false;
        msg = 'Доска готова! Вдохните — и красим следующую'; kind = 'good';
      } else if (m.active) {
        quietT = 0;
        var k = 1; // громкий выдох не блокирует покраску — только мягкая подсказка
        cur = Math.min(1, cur + dt / target * k);
        if (m.tooLoudSpike) { kind = 'warn'; msg = 'Слишком резко — выдыхайте мягче'; } else { kind = 'good'; msg = 'Ровный выдох — красим!'; }
        if (m.continuousDuration > sessionBest) sessionBest = m.continuousDuration;
        if (m.continuousDuration > stats.bestExhale) { stats.bestExhale = m.continuousDuration; saveSoon(); }
        if (m.continuousDuration > 0.6) { stats.smoothSum += m.smoothnessScore * dt; stats.smoothT += dt; }
      } else if (cur > 0) {
        quietT += dt;
        if (quietT > 0.35) {
          receding = true; kind = 'bad';
          msg = 'Дыхание прервалось — краска сползает';
          cur = Math.max(0, cur - rate / 100 * dt);
        } else {
          kind = 'good'; msg = 'Продолжайте плавный выдох…';
        }
      } else {
        quietT = 0;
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
    return { init: init, frame: frame, rerenderInfo: updateInfo, resetIfDone: function () { if (done) reset(); } };
  })();

  bindSeg('targetSeg', function () { return settings.target; }, function (v) { settings.target = +v; saveSettings(); refreshTimerBtn(); });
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
    function setStatus(kind, text) { if (lastStatus !== kind + text) { lastStatus = kind + text; statusEl.className = 'scene-status status ' + kind; statusEl.textContent = text; } }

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
        msg = m.calibrating ? 'Калибровка тишины… помолчите 5 секунд' : 'Нажмите «Включить микрофон»';
        target = Math.sin(m.t / 900) * 2;
      } else if (out) {
        kind = 'warn'; msg = 'Слишком сильно — свеча погасла. Сейчас зажжётся снова, выдыхайте мягче';
        if (m.active) outTimer = Math.max(outTimer, 0.6); else outTimer -= dt;
        if (outTimer <= 0) { out = false; }
      } else if (m.active) {
        strong = (m.mode === 'mic' && m.corridorTopDb != null ? m.db > m.corridorTopDb : st > 0.85) || m.tooLoudSpike;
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
      btn.textContent = 'Закончить'; btn.classList.add('is-on');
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

  /* ==================== Распознавание речи (Web Speech API + локальный Vosk WASM) ==================== */
  var Speech = (function () {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    var preferVosk = false;
    try { preferVosk = sessionStorage.getItem('rt.asr') === 'vosk'; } catch (e) { /* ignore */ }
    var rec = null, want = false, usingVosk = false, owner = null, base = 0, lastLen = 0, restarts = 0;
    function hasVosk() { return !!(window.VoskASR && typeof window.VoskASR.start === 'function'); }
    function supported() { return !!SR || hasVosk(); }
    function startVosk(o) {
      usingVosk = true; preferVosk = true;
      try { sessionStorage.setItem('rt.asr', 'vosk'); } catch (e) { /* ignore */ }
      if (rec) { try { rec.onend = null; rec.abort(); } catch (x) { /* ignore */ } rec = null; }
      window.VoskASR.start({
        noiseDb: engine.noiseDb,
        onText: function (txt) { if (want && owner && owner.onText) owner.onText(txt); },
        onProgress: function (p) { if (want && owner && owner.onProgress) owner.onProgress(p); },
        onReady: function () { if (want && owner && owner.onReady) owner.onReady('vosk'); },
        onError: function (msg, err) { want = false; usingVosk = false; if (owner && owner.onError) owner.onError(msg, err); }
      });
    }
    function start(o) {
      owner = o; want = true; usingVosk = false; base = 0; lastLen = 0; restarts = 0;
      if (engine.micOn) { micWasOn = true; engine.stopMic(); refreshMicBtn(); }
      if ((!SR || preferVosk) && hasVosk()) { startVosk(o); return; }
      if (!SR) { want = false; if (owner && owner.onError) owner.onError('Распознавание речи не поддерживается.', 'not-supported'); return; }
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
        if ((err === 'network' || err === 'service-not-allowed' || err === 'language-not-supported') && hasVosk()) {
          startVosk(owner);
          return;
        }
        var msg = err === 'not-allowed'
          ? 'Доступ к микрофону запрещён — разрешите его в браузере или выберите «Автотемп».'
          : err === 'audio-capture' ? 'Микрофон не найден или занят другим приложением.'
          : 'Ошибка распознавания речи: ' + err + '. Попробуйте ещё раз.';
        want = false;
        if (owner && owner.onError) owner.onError(msg, err);
      };
      rec.onend = function () {
        if (usingVosk) return;
        if (want && restarts < 200) {
          restarts++; base = 0; lastLen = 0;
          if (owner && owner.onRestart) owner.onRestart();
          try { rec.start(); } catch (x) { setTimeout(function () { if (want && !usingVosk) { try { rec.start(); } catch (y) { /* ignore */ } } }, 250); }
        } else if (owner && owner.onStop) owner.onStop();
      };
      try {
        rec.start();
        if (owner && owner.onReady) owner.onReady('native');
      } catch (x) {
        if (hasVosk()) { startVosk(owner); return; }
        want = false;
        if (owner && owner.onError) owner.onError('Не удалось запустить распознавание речи.', 'start-error');
      }
    }
    function resetBase() {
      if (usingVosk && hasVosk()) window.VoskASR.resetBase();
      else base = lastLen;
    }
    function stop() {
      want = false;
      if (usingVosk && hasVosk()) window.VoskASR.stop();
      usingVosk = false;
      if (rec) { try { rec.onend = null; rec.stop(); } catch (x) { /* ignore */ } }
    }
    return { supported: supported, start: start, stop: stop, resetBase: resetBase, isOn: function () { return want; }, isVosk: function () { return usingVosk; } };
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

  /* ---------- общий режим речи: «По голосу» / «Слова» / «Автотемп» ---------- */
  var speechSyncs = [];
  function setSpeechMode(v, fromFallback) {
    Phrases.cancel(); Story.pause();
    settings.speech = v; saveSettings();
    speechSyncs.forEach(function (s) { s(); });
    if (v !== 'voice' && isSpeechTab(tab) && engine.micOn && v === 'sr') { micWasOn = true; engine.stopMic(); refreshMicBtn(); }
    placeStrip(); Phrases.refresh(); Story.refresh();
  }
  var MIC_DENIED_TOAST = 'Доступ к микрофону запрещён — разрешите его в браузере или выберите „Автотемп“';
  var MANUAL_AUTO_TOAST = 'Выбран режим „Без микрофона“ — переключено на „Автотемп“';
  function syncSpeechUI() { speechSyncs.forEach(function (s) { s(); }); placeStrip(); }
  /* Возвращает режим, в который перешли: 'auto' (если выбран «Без микрофона») или 'voice'. */
  function cloudFallback() {
    Speech.stop();
    if (settings.mode === 'manual') {
      settings.speech = 'auto'; saveSettings(); syncSpeechUI();
      toast(MANUAL_AUTO_TOAST, 4000);
      return 'auto';
    }
    settings.speech = 'voice'; saveSettings(); syncSpeechUI();
    toast('Облачное распознавание недоступно — включён локальный режим „По голосу“', 4000);
    if (!engine.micOn) startMic(true, true).then(function (ok) { if (!ok && voiceRunGuard) voiceRunGuard('denied'); });
    return 'voice';
  }
  /* «По голосу» без микрофона: глобально выбран «Без микрофона» → «Автотемп». */
  function manualToAuto() {
    settings.speech = 'auto'; saveSettings(); syncSpeechUI();
    toast(MANUAL_AUTO_TOAST, 4000);
  }
  var CLOUD_ERRORS = { 'network': 1, 'service-not-allowed': 1, 'not-supported': 1, 'language-not-supported': 1 };
  function syl(w) { var m = w.toLowerCase().match(/[аеёиоуыэюя]/g); return Math.max(1, m ? m.length : 1); }
  var MS = { slow: 360, mid: 280, fast: 215 };

  /* ==================== Фразы на выдохе ==================== */
  var Phrases = (function () {
    var BANK = {
      short: ['Я дышу спокойно.', 'Мне хватает воздуха.', 'Говорю не спеша.', 'Сначала выдох, потом слово.', 'Голос идёт ровно.', 'Доброе утро.', 'Я начинаю мягко.', 'Всё получается.'],
      medium: ['Я делаю вдох и начинаю говорить на плавном выдохе.', 'Сегодня я говорю спокойно и не тороплюсь.', 'Каждое слово тянется за предыдущим, как ровная нитка.', 'Мой голос звучит мягко, а дыхание остаётся ровным.', 'Я могу сделать паузу, вдохнуть и продолжить.', 'Утром я пью чай и смотрю, как за окном светает.'],
      long: ['Я спокойно делаю вдох, мягко начинаю говорить, и воздуха мне хватает до самого конца этой фразы.', 'Когда я говорю не торопясь, слова получаются чёткими, голос звучит ровно, а дыхание помогает мне.', 'Вечером я люблю гулять по тихой улице, слушать шаги и думать о том, что день прошёл хорошо.', 'Если я чувствую напряжение, то делаю паузу, расслабляю плечи, вдыхаю и продолжаю говорить плавно.']
    };
    var idx = 0, state = 'idle', resume = 'idle', words = [], targets = [], starts = [], total = 0, matched = 0, clock = 0, timer = 0, raf = 0, autoT0 = 0, doneCount = 0;
    var textEl = $('phraseText'), cueEl = $('phraseCue'), resEl = $('phraseResult'), startBtn = $('phraseStart'), heardEl = $('phHeard'), noteEl = $('phNote');
    var asrLoad = $('phAsrLoad'), asrText = $('phAsrText'), asrBar = $('phAsrBar');
    function showAsrLoad(p) {
      if (!p) { asrLoad.hidden = true; return; }
      asrLoad.hidden = false;
      asrText.textContent = p.phase === 'init' ? 'Подготовка словаря речи…' : 'Загрузка словаря речи: ' + p.loadedMB + ' / ' + p.totalMB + ' МБ';
      asrBar.style.width = p.pct + '%';
    }
    function list() { return BANK[settings.len] || BANK.short; }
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
      var t = 0; starts = [];
      words.forEach(function (w) { starts.push(t); t += syl(w.text) * MS[settings.pace]; if (/[,;:]$/.test(w.text)) t += 450; });
      total = t; matched = 0; clock = 0; paint(0);
    }
    function paint(n) { var live = state === 'listen' || state === 'voice' || state === 'auto'; words.forEach(function (w, i) { w.el.className = 'w' + (i < n ? ' spoken' : i === n && live ? ' next' : ''); }); }
    function byClock() { var i = 0; for (var k = 0; k < starts.length; k++) if (clock > starts[k]) i = k + 1; return i; }
    function nextPhrase() { idx = (idx + 1) % list().length; render(); }
    function liveCue() { return state === 'listen' ? 'Слушаю — читайте фразу' : state === 'voice' ? 'Говорите — слова идут под Ваш голос' : 'Выдох — читаем плавно (автотемп)'; }
    function complete() {
      resume = state; state = 'flash'; Speech.resetBase();
      words.forEach(function (w) { w.el.className = 'w spoken'; });
      cue('Отлично! Следующая фраза…', 'ok'); doneCount++; setText($('phDone'), String(doneCount));
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (state !== 'flash') return;
        nextPhrase(); heardEl.textContent = '';
        state = resume; autoT0 = performance.now(); paint(0); cue(liveCue());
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
      onProgress: function (p) { if (state !== 'listen') return; showAsrLoad(p); cue('Загружаем офлайн-словарь речи…', 'wait'); },
      onReady: function (kind) { if (state !== 'listen') return; showAsrLoad(null); cue(kind === 'vosk' ? 'Слушаю (офлайн) — читайте фразу с экрана' : 'Слушаю — читайте фразу с экрана'); },
      onError: function (msg, err) {
        showAsrLoad(null);
        cancel();
        if (err === 'not-allowed' || err === 'audio-capture') { cue('Микрофон недоступен — разрешите доступ или выберите „Автотемп“', 'wait'); toast(MIC_DENIED_TOAST, 5000); }
        else { noteEl.hidden = false; noteEl.textContent = msg; toast(msg, 5000); }
      },
      onRestart: function () {}, onStop: function () {}
    };
    function cancel() {
      clearTimeout(timer); cancelAnimationFrame(raf); raf = 0;
      showAsrLoad(null);
      if (state === 'listen' || resume === 'listen') Speech.stop();
      if (state !== 'idle') { state = 'idle'; resume = 'idle'; startBtn.textContent = 'Начать'; startBtn.classList.remove('is-on'); cue('Нажмите «Начать»'); paint(0); }
    }
    function autoTick(ts) {
      if (state !== 'auto' && state !== 'flash') return;
      if (state === 'auto') {
        var el = ts - autoT0;
        if (el < 2000) cue('Вдох… ' + Math.ceil((2000 - el) / 1000), 'inhale');
        else {
          clock = el - 2000; cue(liveCue());
          var i = byClock(); if (i !== matched) { matched = i; paint(i); }
          if (clock >= total + 300) complete();
        }
      }
      raf = requestAnimationFrame(autoTick);
    }
    /* «По голосу»: локально и офлайн — слова идут только пока звучит голос */
    function frame(m) {
      if (state !== 'voice') return;
      var dt = m.dt || 1 / 60;
      if (m.mode === 'mic' && !m.micOn) { cue('Включите микрофон', 'wait'); return; }
      if (m.active && !m.calibrating) { clock += dt * 1000; cue(liveCue()); }
      else cue(clock > 0 ? 'Пауза — жду Ваш голос…' : 'Жду Ваш голос…', 'wait');
      var i = byClock(); if (i !== matched) { matched = i; paint(i); }
      if (clock >= total + 150) complete();
    }
    function micFailed() {
      cancel();
      cue('Микрофон недоступен — разрешите доступ или выберите „Автотемп“', 'wait');
      toast(MIC_DENIED_TOAST, 5000);
    }
    function start() {
      if (state !== 'idle') { cancel(); return; }
      resEl.textContent = ''; noteEl.hidden = true;
      var mode = settings.speech;
      if (mode === 'sr' && settings.mode === 'manual') { cue('Для режима „Слова“ нужен микрофон — включите его в меню микрофона или выберите „Автотемп“', 'wait'); toast('Выбран режим „Без микрофона“. Для „Слов“ включите микрофон или выберите „Автотемп“.', 4500); return; }
      startBtn.textContent = 'Закончить'; startBtn.classList.add('is-on');
      render();
      if (mode === 'sr') { state = 'listen'; heardEl.textContent = ''; paint(0); cue(liveCue()); Speech.start(listener); }
      else if (mode === 'voice') {
        state = 'voice'; paint(0); cue(liveCue());
        if (!engine.micOn) startMic(false).then(function (ok) { if (state === 'voice' && (!ok || !engine.micOn)) micFailed(); });
      }
      else { state = 'auto'; autoT0 = performance.now(); raf = requestAnimationFrame(autoTick); }
    }
    /* Глобальный режим стал «Без микрофона» или микрофон не удалось включить во время «По голосу». */
    function onMicLost(reason) {
      if (state !== 'listen' && !(state === 'flash' && resume === 'listen')) return;
      Speech.stop(); showAsrLoad(null);
      if (reason === 'manual') {
        manualToAuto();
        if (state === 'listen') { cancelAnimationFrame(raf); raf = 0; state = 'auto'; autoT0 = performance.now() - 2000 - clock; raf = requestAnimationFrame(autoTick); }
        else resume = 'auto';
      } else micFailed();
    }
    function refresh() { heardEl.hidden = settings.speech !== 'sr'; cue('Нажмите «Начать» и прочитайте фразу вслух'); }
    startBtn.addEventListener('click', start);
    $('phraseNext').addEventListener('click', function () { nextPhrase(); heardEl.textContent = ''; autoT0 = performance.now(); if (state === 'listen') Speech.resetBase(); paint(0); });
    bindSeg('lenSeg', function () { return settings.len; }, function (v) { settings.len = v; idx = 0; saveSettings(); render(); if (state === 'listen') Speech.resetBase(); });
    bindSeg('paceSeg', function () { return settings.pace; }, function (v) { settings.pace = v; saveSettings(); render(); });
    idx = Math.floor(Math.random() * BANK.short.length);
    render(); heardEl.hidden = settings.speech !== 'sr';
    return { cancel: cancel, frame: frame, refresh: refresh, onMicLost: onMicLost, _state: function () { return { state: state, idx: idx, matched: matched, done: doneCount }; } };
  })();

  /* ==================== Чтение рассказа на выдохе ==================== */
  var Story = (function () {
    var TEXTS = {
      short: 'Утро было тихим и светлым. Над рекой поднимался лёгкий туман, а в саду пели птицы. Я открыл окно, вдохнул свежий воздух и улыбнулся. День обещал быть спокойным и добрым.',
      medium: 'В маленьком городе у моря жил старый смотритель маяка. Каждый вечер он поднимался по винтовой лестнице, зажигал огонь и долго смотрел на волны. Корабли видели его свет издалека и спокойно возвращались домой. Смотритель любил эту тишину, шум прибоя и запах солёного ветра. Ему казалось, что вместе с маяком светится и его сердце.',
      long: 'Осенью мы с дедушкой ходили в лес за грибами. Мы выходили рано утром, когда трава ещё была покрыта росой, а солнце только поднималось над полем. Дедушка шёл не спеша, внимательно смотрел под ноги и рассказывал мне о деревьях, птицах и следах животных. Он говорил, что в лесу нельзя торопиться: лес любит тех, кто идёт тихо и дышит ровно. Мы находили белые грибы под старыми елями, подберёзовики у края болота и целые семьи лисичек в мягком мху. К обеду корзины становились тяжёлыми, а мы садились на поваленное дерево, пили горячий чай из термоса и слушали, как шумят верхушки сосен. Эти прогулки научили меня главному: спокойствие помогает увидеть то, мимо чего легко пройти.'
    };
    var chunks = [], cur = 0, matched = 0, state = 'idle', resume = 'idle', wordsRead = 0, readMs = 0, lastTs = 0, timer = 0, raf = 0, autoT0 = 0, clock = 0;
    var view = $('storyView'), cueEl = $('storyCue'), heardEl = $('stHeard'), noteEl = $('stNote'), startBtn = $('storyStart');
    var asrLoad = $('stAsrLoad'), asrText = $('stAsrText'), asrBar = $('stAsrBar');
    function showAsrLoad(p) {
      if (!p) { asrLoad.hidden = true; return; }
      asrLoad.hidden = false;
      asrText.textContent = p.phase === 'init' ? 'Подготовка словаря речи…' : 'Загрузка словаря речи: ' + p.loadedMB + ' / ' + p.totalMB + ' МБ';
      asrBar.style.width = p.pct + '%';
    }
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
    function currentText() { return settings.story === 'custom' ? (customText || '').trim() : (TEXTS[settings.story] || TEXTS.short); }
    function cue(t, cls) { setCls(cueEl, 'cue' + (cls ? ' ' + cls : '')); setText(cueEl, t); }
    function build() {
      view.textContent = '';
      chunks = chunkText(currentText()).map(function (ws) {
        var span = document.createElement('span'); span.className = 'chunk';
        var w = ws.map(function (t) { var s = document.createElement('span'); s.className = 'w'; s.textContent = t; span.appendChild(s); span.appendChild(document.createTextNode(' ')); return { el: s, text: t, n: Match.norm(t).join('') }; }).filter(function (x) { return x.n; });
        view.appendChild(span);
        var br = document.createElement('span'); br.className = 'breath-mark'; br.textContent = '· вдох ·'; view.appendChild(br);
        var st = [], t = 0; w.forEach(function (x) { st.push(t); t += syl(x.text) * MS[settings.pace]; });
        return { el: span, words: w, br: br, starts: st, total: t };
      });
      if (chunks.length) { var lc = chunks[chunks.length - 1]; view.removeChild(lc.br); lc.br = null; }
      else view.textContent = settings.story === 'custom' ? 'Вставьте свой текст ниже и нажмите «Использовать мой текст».' : '';
      cur = 0; matched = 0; wordsRead = 0; readMs = 0; clock = 0;
      renderState();
    }
    function live() { return state === 'listen' || state === 'voice' || state === 'auto'; }
    function totalWords() { return chunks.reduce(function (s, c) { return s + c.words.length; }, 0); }
    function renderState() {
      chunks.forEach(function (c, i) {
        c.el.className = 'chunk' + (i < cur ? ' read' : i === cur && state !== 'idle' ? ' current' : i === cur ? ' upnext' : '');
        c.words.forEach(function (w, j) { w.el.className = 'w' + (i < cur || (i === cur && j < matched) ? ' spoken' : i === cur && j === matched && live() ? ' next' : ''); });
        if (c.br) c.br.className = 'breath-mark' + (i < cur ? ' passed' : '');
      });
      var n = chunks.length, pct = n ? Math.round(Math.min(cur, n) / n * 100) : 0;
      setText($('stChunk'), n ? Math.min(cur + 1, n) + ' / ' + n : '—');
      $('stBar').style.width = pct + '%';
      setText($('stPct'), pct + '%');
      setText($('stWords'), wordsRead + ' / ' + totalWords());
      var min = readMs / 60000;
      setText($('stPace'), min > 0.05 && wordsRead ? Math.round(wordsRead / min) + ' сл/мин' : '—');
    }
    function scrollToCur() { var c = chunks[cur]; if (c && c.el.scrollIntoView) { try { c.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (x) { /* ignore */ } } }
    function tickTime() { var now = performance.now(); if (lastTs && live()) readMs += now - lastTs; lastTs = now; }
    function liveCue() { return state === 'voice' ? 'Читайте фрагмент — слова идут под Ваш голос' : state === 'auto' ? 'Читайте фрагмент на одном выдохе (автотемп)' : 'Читайте фрагмент на одном выдохе'; }
    function advance(counted) {
      tickTime();
      var c = chunks[cur]; if (!c) return;
      if (counted) wordsRead += c.words.length;
      cur++; matched = 0; clock = 0;
      Speech.resetBase(); heardEl.textContent = '';
      if (cur >= chunks.length) { finish(); return; }
      if (!live()) { renderState(); return; }
      resume = state; state = 'inhale'; renderState();
      var br = chunks[cur - 1].br; if (br) br.classList.add('inhale-now');
      cue('· вдох ·', 'inhale');
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (br) br.classList.remove('inhale-now');
        if (state !== 'inhale') return;
        state = resume; lastTs = performance.now(); autoT0 = performance.now(); clock = 0;
        cue(liveCue()); renderState(); scrollToCur();
      }, 700);
    }
    function finish() {
      showAsrLoad(null);
      if (state === 'listen' || resume === 'listen') Speech.stop();
      state = 'idle'; resume = 'idle'; cancelAnimationFrame(raf); raf = 0;
      startBtn.textContent = 'Начать'; startBtn.classList.remove('is-on');
      renderState();
      var min = readMs / 60000;
      cue('Рассказ прочитан!', 'ok');
      $('stResult').textContent = 'Прочитано слов: ' + wordsRead + ' за ' + fmtSec(readMs / 1000) + (min > 0.05 && wordsRead ? ', темп ' + Math.round(wordsRead / min) + ' слов/мин.' : '.');
    }
    function progressTo(i) { var c = chunks[cur]; if (!c) return; i = Math.min(i, c.words.length); if (i !== matched) { matched = i; renderState(); } if (matched >= c.words.length) advance(true); }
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
      onProgress: function (p) { if (state !== 'listen') return; showAsrLoad(p); cue('Загружаем офлайн-словарь речи…', 'wait'); },
      onReady: function (kind) { if (state !== 'listen') return; showAsrLoad(null); cue(kind === 'vosk' ? 'Слушаю (офлайн) — читайте выделенный фрагмент' : 'Слушаю — читайте выделенный фрагмент'); },
      onError: function (msg, err) {
        showAsrLoad(null);
        pause();
        if (err === 'not-allowed' || err === 'audio-capture') { cue('Микрофон недоступен — разрешите доступ или выберите „Автотемп“', 'wait'); toast(MIC_DENIED_TOAST, 5000); }
        else { noteEl.hidden = false; noteEl.textContent = msg; toast(msg, 5000); }
      },
      onRestart: function () {}, onStop: function () {}
    };
    function byClock(c) { var i = 0; for (var k = 0; k < c.starts.length; k++) if (clock > c.starts[k]) i = k + 1; return clock >= c.total + 120 ? c.words.length : Math.min(i, c.words.length - 1); }
    function autoTick(ts) {
      if (state !== 'auto' && state !== 'inhale') return;
      if (state === 'auto') { tickTime(); var c = chunks[cur]; if (c) { clock = ts - autoT0; progressTo(byClock(c)); } }
      raf = requestAnimationFrame(autoTick);
    }
    function frame(m) {
      if (state !== 'voice') return;
      var dt = m.dt || 1 / 60, c = chunks[cur]; if (!c) return;
      if (m.mode === 'mic' && !m.micOn) { cue('Включите микрофон', 'wait'); return; }
      if (m.active && !m.calibrating) { clock += dt * 1000; tickTime(); cue(liveCue()); }
      else { lastTs = performance.now(); cue(clock > 0 ? 'Пауза — жду Ваш голос…' : 'Жду Ваш голос…', 'wait'); }
      progressTo(byClock(c));
    }
    function start() {
      if (state !== 'idle') { pause(); return; }
      if (!chunks.length) { build(); if (!chunks.length) return; }
      if (cur >= chunks.length) build();
      $('stResult').textContent = ''; noteEl.hidden = true;
      var mode = settings.speech;
      if (mode === 'sr' && settings.mode === 'manual') { cue('Для режима „Слова“ нужен микрофон — включите его в меню микрофона или выберите „Автотемп“', 'wait'); toast('Выбран режим „Без микрофона“. Для „Слов“ включите микрофон или выберите „Автотемп“.', 4500); return; }
      startBtn.textContent = 'Закончить'; startBtn.classList.add('is-on');
      lastTs = performance.now(); clock = 0;
      if (mode === 'sr') { state = 'listen'; Speech.start(listener); }
      else if (mode === 'voice') {
        state = 'voice';
        if (!engine.micOn) startMic(false).then(function (ok) { if (state === 'voice' && (!ok || !engine.micOn)) micFailed(); });
      }
      else { state = 'auto'; autoT0 = performance.now(); raf = requestAnimationFrame(autoTick); }
      cue(liveCue()); renderState(); scrollToCur();
    }
    function pause() {
      if (state === 'idle') return;
      tickTime(); clearTimeout(timer); cancelAnimationFrame(raf); raf = 0;
      if (state === 'listen' || resume === 'listen') Speech.stop();
      state = 'idle'; resume = 'idle'; startBtn.textContent = 'Начать'; startBtn.classList.remove('is-on');
      cue('Пауза. Нажмите «Начать», чтобы продолжить'); renderState();
    }
    function micFailed() {
      pause();
      cue('Микрофон недоступен — разрешите доступ или выберите „Автотемп“', 'wait');
      toast(MIC_DENIED_TOAST, 5000);
    }
    function onMicLost(reason) {
      var voicing = state === 'listen' || (state === 'inhale' && resume === 'listen');
      if (voicing) { Speech.stop(); showAsrLoad(null); }
      if (!voicing) return;
      if (reason === 'manual') {
        manualToAuto();
        if (state === 'listen') { state = 'auto'; autoT0 = performance.now() - clock; cancelAnimationFrame(raf); raf = requestAnimationFrame(autoTick); cue(liveCue()); }
        else resume = 'auto';
      } else micFailed();
    }
    function refresh() { heardEl.hidden = settings.speech !== 'sr'; }
    startBtn.addEventListener('click', start);
    $('storyRestart').addEventListener('click', function () { pause(); build(); cue('Нажмите «Начать»'); $('stResult').textContent = ''; });
    $('storyNextChunk').addEventListener('click', function () { if (cur < chunks.length) advance(true); });
    $('storySkip').addEventListener('click', function () { if (cur < chunks.length) advance(false); });
    bindSeg('storySeg', function () { return settings.story; }, function (v) {
      pause(); settings.story = v; saveSettings(); $('customBox').hidden = v !== 'custom';
      build(); cue('Нажмите «Начать»'); $('stResult').textContent = '';
    });
    $('storyUseCustom').addEventListener('click', function () {
      var t = customEl.value.trim();
      if (t.split(/\s+/).length < 3) { noteEl.hidden = false; noteEl.textContent = 'Вставьте текст хотя бы из нескольких слов.'; return; }
      noteEl.hidden = true; customText = t.slice(0, 20000); LS.set('rt.custom', customText); pause(); build();
      cue('Текст разбит на ' + chunks.length + ' фрагментов. Нажмите «Начать»');
    });
    customEl.value = customText;
    $('customBox').hidden = settings.story !== 'custom';
    build(); refresh();
    return { pause: pause, frame: frame, refresh: refresh, onMicLost: onMicLost, chunkText: chunkText, _state: function () { return { state: state, cur: cur, matched: matched, chunks: chunks.length, wordsRead: wordsRead }; } };
  })();
  voiceRunGuard = function (reason) { Phrases.onMicLost(reason); Story.onMicLost(reason); };
  speechSyncs.push(bindSeg('speechSeg', function () { return settings.speech; }, function (v) { setSpeechMode(v); }));
  speechSyncs.push(bindSeg('storyModeSeg', function () { return settings.speech; }, function (v) { setSpeechMode(v); }));

  /* ==================== Парусник: экономичный дозированный выдох ==================== */
  var Sail = (function () {
    var svg = $('sailSvg'), X0 = 80, X1 = 610, WY = 248, statusEl = $('sailStatus'), lastS = '';
    var boat, sail, wake, goldWave, waves = [], lampGlow;
    var prog = 0, v = 0, heel = 0, fill = 0, gold = 0, actT = 0, corrT = 0, seg = 0, done = false, doneT = 0;
    function wavePath(y, amp, per) { var d = 'M-240 ' + y; for (var x = -240; x < 1040; x += per) d += ' q' + per / 4 + ' ' + (-amp) + ' ' + per / 2 + ' 0 t' + per / 2 + ' 0'; return d + ' V360 H-240Z'; }
    function build() {
      svgEl('circle', { cx: 150, cy: 70, r: 26, fill: 'var(--gold)', opacity: .22 }, svg);
      svgEl('path', { d: 'M640 236 Q690 196 740 206 Q780 212 800 200 V260 H640Z', fill: 'var(--sage)', opacity: .55 }, svg);
      lampGlow = svgEl('circle', { cx: 712, cy: 118, r: 26, fill: 'var(--gold)', opacity: .25 }, svg);
      svgEl('path', { d: 'M702 212 L706 128 H718 L722 212Z', fill: 'var(--surface-solid)', stroke: 'var(--ink)', 'stroke-width': 1.75, 'stroke-linejoin': 'round' }, svg);
      svgEl('path', { d: 'M704.5 160 H719.5 M703.5 185 H720.5', stroke: 'var(--terra)', 'stroke-width': 6, opacity: .8 }, svg);
      svgEl('rect', { x: 703, y: 112, width: 18, height: 16, rx: 3, fill: 'var(--gold)', stroke: 'var(--ink)', 'stroke-width': 1.75 }, svg);
      svgEl('path', { d: 'M700 112 L712 100 L724 112', fill: 'none', stroke: 'var(--ink)', 'stroke-width': 1.75, 'stroke-linejoin': 'round' }, svg);
      waves.push({ el: svgEl('path', { d: wavePath(WY + 2, 6, 80), fill: 'var(--water1)', opacity: .9 }, svg), sp: 18, per: 80 });
      wake = svgEl('path', { d: '', fill: 'none', stroke: 'var(--surface-solid)', 'stroke-width': 3, 'stroke-linecap': 'round', opacity: .9 }, svg);
      boat = svgEl('g', {}, svg);
      goldWave = svgEl('path', { d: '', fill: 'var(--gold)', opacity: 0 }, boat);
      svgEl('line', { x1: 0, y1: 0, x2: 0, y2: -112, stroke: 'var(--ink)', 'stroke-width': 2.5, 'stroke-linecap': 'round' }, boat);
      sail = svgEl('path', { d: '', fill: 'var(--teal)', stroke: 'var(--teal-d)', 'stroke-width': 1.5, 'stroke-linejoin': 'round' }, boat);
      svgEl('path', { d: 'M-12 -104 L-34 -14 L-3 -14Z', fill: 'var(--surface-solid)', stroke: 'var(--ink)', 'stroke-width': 1.5, 'stroke-linejoin': 'round', opacity: .9 }, boat);
      svgEl('path', { d: 'M-52 0 H54 L40 18 H-40Z', fill: 'var(--terra)', stroke: 'var(--terra-d)', 'stroke-width': 1.75, 'stroke-linejoin': 'round' }, boat);
      waves.push({ el: svgEl('path', { d: wavePath(WY + 14, 7, 110), fill: 'var(--water2)' }, svg), sp: 30, per: 110 });
      waves.push({ el: svgEl('path', { d: wavePath(WY + 40, 5, 140), fill: 'var(--water1)', opacity: .8 }, svg), sp: 12, per: 140 });
      render(0);
    }
    function render(t) {
      var x = X0 + (X1 - X0) * prog, y = WY + Math.sin(t / 650) * 3;
      boat.setAttribute('transform', 'translate(' + x.toFixed(1) + ' ' + y.toFixed(1) + ') rotate(' + heel.toFixed(1) + ')');
      var belly = 6 + 34 * fill, op = 0.25 + 0.75 * fill;
      sail.setAttribute('d', 'M3 -108 Q' + (22 + belly).toFixed(1) + ' -66 ' + (58 + belly * 0.4).toFixed(1) + ' -14 L3 -14Z');
      sail.setAttribute('fill-opacity', op.toFixed(2));
      var L = 10 + v * 2600;
      wake.setAttribute('d', 'M' + (x - 50).toFixed(1) + ' ' + (WY + 10) + ' q' + (-L / 2).toFixed(1) + ' 7 ' + (-L).toFixed(1) + ' 3');
      wake.setAttribute('opacity', Math.min(0.9, v * 60).toFixed(2));
      goldWave.setAttribute('d', 'M40 10 q14 ' + (-26 * gold).toFixed(1) + ' 34 0 Z');
      goldWave.setAttribute('opacity', (0.85 * gold).toFixed(2));
      waves.forEach(function (w) { w.el.setAttribute('transform', 'translate(' + (-((t / 1000 * w.sp) % w.per)).toFixed(1) + ' 0)'); });
      lampGlow.setAttribute('opacity', (0.2 + 0.15 * Math.sin(t / 500) + (done ? 0.4 : 0)).toFixed(2));
    }
    function status(kind, text) { if (lastS !== kind + text) { lastS = kind + text; statusEl.className = 'scene-status status ' + kind; statusEl.textContent = text; } }
    function frame(m) {
      var dt = m.dt || 1 / 60, T = settings.sailTarget;
      var ready = !needMic(m) && !m.calibrating;
      var inCorr = ready && m.active && (m.mode === 'manual' || m.db <= (m.corridorTopDb != null ? m.corridorTopDb : m.thresholdDb + CORRIDOR_DB));
      var over = ready && m.active && !inCorr;
      var vT = done ? 0 : inCorr ? 1 / T : over ? 0.35 / T : 0;
      v = lerp(v, vT, smoothK(dt, vT > v ? 0.3 : 0.7));
      if (!done) prog = Math.min(1, prog + v * dt);
      fill = lerp(fill, inCorr ? 1 : over ? 0.85 : 0, smoothK(dt, 0.1));
      heel = lerp(heel, over ? 13 + Math.sin(m.t / 90) * 3 : inCorr ? 4 : 0, smoothK(dt, 0.15));
      gold = lerp(gold, over ? 1 : 0, smoothK(dt, 0.12));
      if (ready && m.active) { actT += dt; if (inCorr) { corrT += dt; seg += dt; if (seg > (stats.sailBest || 0)) { stats.sailBest = seg; saveSoon(); } } else seg = 0; }
      else seg = 0;
      if (!ready) status('idle', m.calibrating ? 'Калибровка… помолчите' : 'Включите микрофон');
      else if (done) status('good', 'Маяк! Рейс завершён');
      else if (inCorr) status('good', 'Ровный ветер — идём к маяку!');
      else if (over) status('warn', 'Слишком сильный порыв — выдыхайте мягче');
      else if (prog > 0.001 && v > 0.004) status('bad', 'Ветер стих — сделайте спокойный вдох');
      else if (m.transientFiltered) status('warn', 'Резкий звук (клавиши) отфильтрован — нужен ровный выдох');
      else status('idle', m.mode === 'manual' ? 'Удерживайте кнопку и выдыхайте' : 'Тяните «' + settings.fric + '» ровно и негромко');
      if (!done && prog >= 1) {
        done = true; doneT = 1.6; stats.sailTrips = (stats.sailTrips || 0) + 1; saveSoon();
        var F = ['С-с-с', 'Ш-ш-ш', 'Ф-ф-ф']; settings.fric = F[(F.indexOf(settings.fric) + 1) % 3]; saveSettings(); syncFric();
      }
      if (done) { doneT -= dt; if (doneT <= 0) { done = false; prog = 0; v = 0; } }
      render(m.t);
      setText($('sailTrips'), String(stats.sailTrips || 0));
      setText($('sailCorr'), actT > 0.3 ? Math.round(corrT / actT * 100) + '%' : '—');
      setText($('sailBest'), fmtSec(stats.sailBest || 0));
      setText($('sailDist'), Math.round(prog * 100) + '%');
    }
    var syncFric = bindSeg('fricSeg', function () { return settings.fric; }, function (v2) { settings.fric = v2; saveSettings(); });
    bindSeg('sailTargetSeg', function () { return settings.sailTarget; }, function (v2) { settings.sailTarget = +v2; saveSettings(); refreshTimerBtn(); });
    $('sailReset').addEventListener('click', function () { prog = 0; v = 0; done = false; actT = 0; corrT = 0; seg = 0; });
    return { init: build, frame: frame, _state: function () { return { prog: prog, v: v, fill: fill, heel: heel, gold: gold, done: done }; } };
  })();

  /* ==================== Шёлковая волна: мягкая голосоподача ==================== */
  var Wave = (function () {
    var cv = $('waveCanvas'), ctx = null, W = 0, H = 0, dpr = 1, N = 220, hist = [], marks = [], statusEl = $('waveStatus'), lastS = '';
    var soft = 0, hard = 0, curBest = 0, smSum = 0, smT = 0, flashUntil = 0, hintUntil = 0, wasActive = false, hadHard = false, col = { teal: '#3B8686', terra: '#C86D4B', axis: 'rgba(42,58,58,.12)' };
    for (var i = 0; i < N; i++) hist.push(0);
    function colors() {
      try { var cs = getComputedStyle(document.documentElement); col.teal = cs.getPropertyValue('--teal').trim() || col.teal; col.terra = cs.getPropertyValue('--terra').trim() || col.terra; col.axis = cs.getPropertyValue('--line').trim() || col.axis; } catch (e) { /* ignore */ }
    }
    window.__waveColors = colors;
    function init() {
      try { ctx = cv.getContext && cv.getContext('2d'); } catch (e) { ctx = null; }
      colors(); resize();
      window.addEventListener('resize', resize);
    }
    function resize() {
      if (!ctx) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = cv.clientWidth || 600; H = cv.clientHeight || 300;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function status(kind, text) { if (lastS !== kind + text) { lastS = kind + text; statusEl.className = 'scene-status status ' + kind; statusEl.textContent = text; } }
    function draw(t, flash) {
      if (!ctx || !W) return;
      ctx.clearRect(0, 0, W, H);
      var mid = H * 0.55;
      ctx.strokeStyle = col.axis; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(W, mid); ctx.stroke();
      for (var k = 2; k >= 0; k--) {
        ctx.beginPath();
        for (var x = 0; x <= W; x += 4) {
          var a = hist[Math.min(N - 1, Math.floor(x / W * N))] * H * 0.34 * (1 - k * 0.22);
          var y = mid + Math.sin(x * 0.03 - t * 0.004 * (1 + k * 0.35) + k * 1.3) * a;
          if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = k === 0 && flash ? col.terra : col.teal;
        ctx.globalAlpha = [0.85, 0.4, 0.22][k]; ctx.lineWidth = [3, 2, 1.5][k];
        ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = k === 0 ? 12 : 0;
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      marks.forEach(function (mk) {
        var x2 = mk.age / N * W; ctx.globalAlpha = Math.max(0, 1 - mk.age / N);
        ctx.strokeStyle = col.terra; ctx.lineWidth = 2.5; ctx.beginPath();
        ctx.moveTo(x2, mid - H * 0.36); ctx.lineTo(x2 + 5, mid); ctx.lineTo(x2 - 4, mid + H * 0.3); ctx.stroke();
      });
      ctx.globalAlpha = 1;
    }
    function frame(m) {
      var ready = !needMic(m) && !m.calibrating, dt = m.dt || 1 / 60;
      var amp = ready ? (m.active ? Math.max(0.12, m.level) : m.level * 0.25) : 0;
      hist.unshift(amp); hist.length = N;
      marks.forEach(function (mk) { mk.age++; }); marks = marks.filter(function (mk) { return mk.age < N; });
      if (ready && m.onset) {
        if (m.onset.hard) { hard++; hadHard = true; marks.push({ age: 0 }); flashUntil = m.t + 600; hintUntil = m.t + 1600; }
        else soft++;
      }
      if (ready && m.mode === 'manual' && m.active && !wasActive) soft++;
      if (m.active && !wasActive) hadHard = !!(m.onset && m.onset.hard) || (m.t < flashUntil);
      wasActive = m.active;
      if (ready && m.active) {
        if (!hadHard && m.continuousDuration > curBest) curBest = m.continuousDuration;
        smSum += m.smoothnessScore * dt; smT += dt;
      }
      if (!ready) status('idle', m.calibrating ? 'Калибровка… помолчите' : 'Включите микрофон');
      else if (m.t < hintUntil) status('bad', 'Начните мягче — звук из выдоха');
      else if (m.active) status('good', 'Мягкий старт — ровная волна');
      else status('idle', 'Мягко начните «' + (settings.sound === 'Свободно' ? 'любой гласный' : settings.sound) + '» — из выдоха');
      draw(m.t, m.t < flashUntil);
      setText($('waveSoft'), String(soft));
      setText($('waveBest'), fmtSec(curBest));
      setText($('waveSmooth'), soft + hard ? Math.round(soft / (soft + hard) * 100) + '%' : '—');
    }
    var syncSound = bindSeg('soundSeg', function () { return settings.sound; }, function (v2) { settings.sound = v2; saveSettings(); cueSound(); });
    function cueSound() { var s = settings.sound; setText($('waveCue'), s === 'Свободно' ? 'А · О · У · М' : s === 'М' ? 'М-м-м' : s + '-' + s.toLowerCase() + '-' + s.toLowerCase()); }
    cueSound();
    $('waveReset').addEventListener('click', function () { soft = 0; hard = 0; curBest = 0; smSum = 0; smT = 0; marks = []; });
    return { init: init, frame: frame, resize: resize, _state: function () { return { soft: soft, hard: hard, marks: marks.length }; } };
  })();

  extra = window.ExtraExercises ? window.ExtraExercises.init({ setText: setText }) : null;

  /* ---------- главный цикл ---------- */
  engine.subscribe(function (m) {
    renderMic(m);
    var em = micArmed ? m : Object.assign({}, m, {
      active: false, level: 0, raw: 0, db: -65,
      stability: 0, interrupted: false, spike: false, onset: null
    });
    if (tab === 'paint') Paint.frame(em);
    else if (tab === 'candle') Candle.frame(em);
    else if (tab === 'sail') Sail.frame(em);
    else if (tab === 'count' && extra) extra.Count.frame(em);
    else if (tab === 'wave') Wave.frame(em);
    else if (tab === 'sovt' && extra) extra.Sovt.frame(em);
    else if (tab === 'gliss' && extra) extra.Gliss.frame(em);
    else if (tab === 'phrases') Phrases.frame(m);
    else if (tab === 'story') Story.frame(m);
  });

  Paint.init();
  Candle.init();
  Sail.init();
  Wave.init();
  setMode(settings.mode === 'manual' ? 'manual' : 'mic', true);
  showTab('paint');
  refreshTimerBtn();
  window.__trainer = { Phrases: Phrases, Story: Story, Match: Match, Sail: Sail, Wave: Wave, showTab: showTab, setMicArmed: setMicArmed, toast: toast };
  window.addEventListener('pagehide', function () { LS.set('rt.stats', stats); LS.set('rt.settings', settings); });
})();
