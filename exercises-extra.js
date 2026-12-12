/* exercises-extra.js — дополнительные клинические упражнения для 4 разделов:
 * Дыхание: Pursed (Выдох 1:2), Stepped (Ступенчатый выдох)
 * Выдох:   Count (Счёт на выдохе, Белякова–Дьякова)
 * Голос:   Sovt (Резонансное мычание SOVT, Тице), Gliss (Плавное скольжение тона)
 * Логопедия: Artic (Артикуляционная гимнастика), Syllables (Слитная фонация / Растянутые слоги)
 */
(function (global) {
  'use strict';

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#2a7b76'; }

  function setupCanvas(cv) {
    if (!cv) return null;
    var r = cv.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(260, Math.round(r.width)), h = Math.max(220, Math.round(r.height));
    if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    var c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { c: c, w: w, h: h };
  }

  function init(api) {
    var setText = api.setText;

    /* ==================== 1. Дыхание: Выдох через сомкнутые губы 1:2 (Pursed-Lip) ==================== */
    var Pursed = (function () {
      var PRESETS = { '3-6': [3, 6], '4-8': [4, 8], '4-6': [4, 6] };
      var key = '3-6', on = false, raf = 0, t0 = 0, cycles = 0;
      var circle = $('pursedCircle'), ph = $('pursedPhase'), cnt = $('pursedCount'), btn = $('pursedStart'), cycEl = $('pursedCycles');
      if (!btn) return { stop: function () {} };

      function draw(ts) {
        if (!on) return;
        var p = PRESETS[key] || PRESETS['3-6'];
        var inh = p[0], exh = p[1], tot = inh + exh;
        var el = (ts - t0) / 1000;
        var cNum = Math.floor(el / tot);
        if (cNum !== cycles) { cycles = cNum; setText(cycEl, 'Циклов: ' + cycles); }
        var pos = el % tot;
        if (pos < inh) {
          var k = pos / inh;
          setText(ph, 'Вдох носом');
          setText(cnt, String(Math.ceil(inh - pos)));
          circle.style.transform = 'scale(' + (0.62 + 0.38 * k).toFixed(3) + ')';
          circle.style.opacity = (0.72 + 0.25 * k).toFixed(2);
        } else {
          var k2 = (pos - inh) / exh;
          setText(ph, 'Выдох через сомкнутые губы');
          setText(cnt, String(Math.ceil(exh - (pos - inh))));
          circle.style.transform = 'scale(' + (1 - 0.38 * k2).toFixed(3) + ')';
          circle.style.opacity = (0.97 - 0.25 * k2).toFixed(2);
        }
        raf = requestAnimationFrame(draw);
      }
      function stop() {
        on = false; cancelAnimationFrame(raf); raf = 0;
        btn.textContent = 'Начать'; btn.classList.remove('is-on');
        setText(ph, 'Готовы?'); setText(cnt, '—');
        circle.style.transform = 'scale(0.62)';
      }
      btn.addEventListener('click', function () {
        if (on) { stop(); return; }
        on = true; t0 = performance.now(); cycles = 0; setText(cycEl, 'Циклов: 0');
        btn.textContent = 'Закончить'; btn.classList.add('is-on');
        raf = requestAnimationFrame(draw);
      });
      var seg = $('pursedSeg');
      if (seg) seg.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        key = b.dataset.v;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('is-on', x === b); });
        if (on) t0 = performance.now();
      });
      return { stop: stop };
    })();

    /* ==================== 2. Дыхание: Ступенчатый выдох (Белякова–Дьякова) ==================== */
    var Stepped = (function () {
      var steps = 3, on = false, raf = 0, t0 = 0, cycles = 0;
      var ph = $('steppedPhase'), cnt = $('steppedCount'), bars = $('steppedBars'), btn = $('steppedStart'), cycEl = $('steppedCycles');
      if (!btn) return { stop: function () {} };

      function renderBars(activeIdx, frac) {
        if (bars.children.length !== steps) {
          bars.innerHTML = '';
          for (var i = 0; i < steps; i++) {
            var d = document.createElement('div'); d.className = 'step-pill';
            d.innerHTML = '<i></i><span>' + (i + 1) + '</span>';
            bars.appendChild(d);
          }
        }
        for (var j = 0; j < steps; j++) {
          var el = bars.children[j], fill = el.firstChild;
          var done = j < activeIdx, cur = j === activeIdx;
          el.className = 'step-pill' + (done ? ' is-done' : cur ? ' is-on' : '');
          fill.style.width = done ? '100%' : cur ? Math.round(clamp(frac, 0, 1) * 100) + '%' : '0%';
        }
      }
      function draw(ts) {
        if (!on) return;
        var inh = 2.0, exh = 1.6, pause = 0.7;
        var tot = inh + steps * (exh + pause);
        var el = (ts - t0) / 1000;
        var cNum = Math.floor(el / tot);
        if (cNum !== cycles) { cycles = cNum; setText(cycEl, 'Циклов: ' + cycles); }
        var pos = el % tot;
        if (pos < inh) {
          setText(ph, 'Спокойный вдох носом');
          setText(cnt, String(Math.ceil(inh - pos)));
          renderBars(-1, 0);
        } else {
          var r = pos - inh, segLen = exh + pause;
          var idx = Math.min(steps - 1, Math.floor(r / segLen));
          var inside = r - idx * segLen;
          if (inside < exh) {
            setText(ph, 'Выдох — ступень ' + (idx + 1) + ' из ' + steps);
            setText(cnt, String(Math.ceil(exh - inside)));
            renderBars(idx, inside / exh);
          } else {
            setText(ph, 'Короткая пауза (без добора)');
            setText(cnt, '·');
            renderBars(idx + 1, 0);
          }
        }
        raf = requestAnimationFrame(draw);
      }
      function stop() {
        on = false; cancelAnimationFrame(raf); raf = 0;
        btn.textContent = 'Начать'; btn.classList.remove('is-on');
        setText(ph, 'Нажмите «Начать»'); setText(cnt, '—'); renderBars(-1, 0);
      }
      btn.addEventListener('click', function () {
        if (on) { stop(); return; }
        on = true; t0 = performance.now(); cycles = 0; setText(cycEl, 'Циклов: 0');
        btn.textContent = 'Закончить'; btn.classList.add('is-on');
        raf = requestAnimationFrame(draw);
      });
      var seg = $('steppedSeg');
      if (seg) seg.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        steps = +b.dataset.v || 3;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('is-on', x === b); });
        renderBars(-1, 0);
        if (on) t0 = performance.now();
      });
      renderBars(-1, 0);
      return { stop: stop };
    })();

    /* ==================== 3. Выдох: Счёт на одном выдохе (Белякова–Дьякова) ==================== */
    var Count = (function () {
      var cv = $('countCv'), cue = $('countCue'), res = $('countRes'), rst = $('countReset');
      if (!cv) return { frame: function () {}, resize: function () {} };
      var goal = 10, prog = 0, best = 0, overMs = 0, done = false;

      function reset() { prog = 0; overMs = 0; done = false; setText(res, 'Счёт: 0 / ' + goal); setText(cue, 'Считайте вслух «1, 2, 3…» на одном ровном выдохе'); }
      if (rst) rst.addEventListener('click', reset);
      var seg = $('countGoalSeg');
      if (seg) seg.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        goal = +b.dataset.v || 10;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('is-on', x === b); });
        reset();
      });

      function frame(m) {
        var g = setupCanvas(cv); if (!g) return;
        var c = g.c, w = g.w, h = g.h, dt = m.dt || 1 / 60;
        var ready = (m.mode === 'manual' || m.micOn) && !m.calibrating;
        var topDb = m.corridorTopDb != null ? m.corridorTopDb : (m.thresholdDb + 16);
        var inCorr = ready && m.active && (m.mode === 'manual' || m.db <= topDb);
        var tooLoud = ready && m.active && m.mode === 'mic' && m.db > topDb;

        if (!done) {
          if (inCorr) {
            prog = Math.min(goal, prog + dt * 1.15); // ~0.87 с на число
            overMs = 0;
            if (prog >= goal) { done = true; best = Math.max(best, goal); setText(cue, 'Отлично! Ровный счёт до ' + goal + ' на одном выдохе'); }
            else setText(cue, 'Ровный выдох — считайте плавно: ' + Math.max(1, Math.ceil(prog)));
          } else if (tooLoud) {
            overMs += dt * 1000;
            setText(cue, 'Слишком громко — смягчите подачу, чтобы шар не качнуло');
          } else if (ready) {
            prog = Math.max(0, prog - dt * 0.45);
            setText(cue, prog > 0.5 ? 'Пауза — продолжите счёт или начните новый вдох' : 'Вдохните и считайте «1, 2, 3…» ровно в зелёном коридоре');
          } else {
            setText(cue, 'Включите микрофон или перейдите в режим «Без микрофона»');
          }
          setText(res, 'Счёт: ' + Math.floor(prog) + ' / ' + goal);
        }

        c.clearRect(0, 0, w, h);
        // Ступени высоты 1..goal
        var padB = 34, padT = 26, usable = h - padB - padT;
        var teal = css('--teal'), sage = css('--sage'), amb = css('--amber'), ink = css('--ink');
        c.font = '600 11px system-ui, sans-serif';
        c.textAlign = 'right';
        for (var i = 1; i <= goal; i++) {
          var y = h - padB - (i / goal) * usable;
          c.strokeStyle = i <= Math.floor(prog) ? sage : 'rgba(128,128,128,0.16)';
          c.lineWidth = i <= Math.floor(prog) ? 1.5 : 1;
          c.beginPath(); c.moveTo(44, y); c.lineTo(w - 24, y); c.stroke();
          c.fillStyle = i <= Math.floor(prog) ? sage : 'rgba(128,128,128,0.65)';
          c.fillText(String(i), 34, y + 4);
        }
        // Воздушный шар
        var ratio = clamp(prog / goal, 0, 1);
        var bx = w * 0.52 + (tooLoud ? Math.sin(performance.now() * 0.03) * 8 : Math.sin(performance.now() * 0.002) * 3);
        var by = h - padB - ratio * usable - 18;
        c.save();
        c.fillStyle = tooLoud ? amb : done ? sage : teal;
        c.beginPath(); c.ellipse(bx, by - 16, 22, 26, 0, 0, Math.PI * 2); c.fill();
        c.strokeStyle = 'rgba(255,255,255,0.45)'; c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(bx - 7, by + 8); c.lineTo(bx - 5, by + 18); c.moveTo(bx + 7, by + 8); c.lineTo(bx + 5, by + 18); c.stroke();
        c.fillStyle = ink; c.globalAlpha = 0.72;
        c.fillRect(bx - 8, by + 18, 16, 9);
        c.restore();
        c.fillStyle = '#fff'; c.font = '700 15px system-ui, sans-serif'; c.textAlign = 'center';
        c.fillText(String(Math.floor(prog)), bx, by - 11);
      }
      reset();
      return { frame: frame, resize: function () {} };
    })();

    /* ==================== 4. Голос: Резонансное мычание (SOVT, Тице) ==================== */
    var Sovt = (function () {
      var cv = $('sovtCv'), cue = $('sovtCue'), res = $('sovtRes'), rst = $('sovtReset');
      if (!cv) return { frame: function () {}, resize: function () {} };
      var sound = 'м-м-м', rings = [], hold = 0, totalHold = 0, spawnAcc = 0;

      function reset() { rings = []; hold = 0; totalHold = 0; setText(res, 'Ровное мычание: 0.0 с'); setText(cue, 'Тяните «' + sound + '» мягко — губы чуть вибрируют, горло свободно'); }
      if (rst) rst.addEventListener('click', reset);
      var seg = $('sovtSeg');
      if (seg) seg.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        sound = b.dataset.v;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('is-on', x === b); });
        reset();
      });

      function frame(m) {
        var g = setupCanvas(cv); if (!g) return;
        var c = g.c, w = g.w, h = g.h, dt = m.dt || 1 / 60;
        var ready = (m.mode === 'manual' || m.micOn) && !m.calibrating;
        var topDb = m.corridorTopDb != null ? m.corridorTopDb : (m.thresholdDb + 16);
        var ok = ready && m.active && (m.mode === 'manual' || m.db <= topDb);
        var loud = ready && m.active && m.mode === 'mic' && m.db > topDb;

        if (ok) {
          hold += dt; totalHold += dt; spawnAcc += dt;
          if (spawnAcc > 0.34) { spawnAcc = 0; rings.push({ r: 26, a: 0.72, col: 'sage' }); }
          setText(cue, 'Отлично — тяните «' + sound + '» мягко, чувствуйте вибрацию в губах');
        } else if (loud) {
          spawnAcc += dt;
          if (spawnAcc > 0.25) { spawnAcc = 0; rings.push({ r: 26, a: 0.75, col: 'amb' }); }
          setText(cue, 'Чуть тише — снимите нажим со связок');
        } else {
          hold = 0;
          setText(cue, ready ? 'Спокойно потяните «' + sound + '» на одном выдохе' : 'Включите микрофон или выберите «Без микрофона»');
        }
        setText(res, 'Ровное мычание: ' + totalHold.toFixed(1) + ' с');

        c.clearRect(0, 0, w, h);
        var cx = w / 2, cy = h / 2, maxR = Math.min(w, h) * 0.46;
        var teal = css('--teal'), sage = css('--sage'), amb = css('--amber');
        for (var i = rings.length - 1; i >= 0; i--) {
          var rg = rings[i];
          rg.r += dt * 78;
          rg.a = Math.max(0, 0.75 * (1 - rg.r / maxR));
          if (rg.r >= maxR) { rings.splice(i, 1); continue; }
          c.strokeStyle = rg.col === 'amb' ? amb : sage;
          c.globalAlpha = rg.a; c.lineWidth = 2.5;
          c.beginPath(); c.arc(cx, cy, rg.r, 0, Math.PI * 2); c.stroke();
        }
        c.globalAlpha = 1;
        var coreR = 30 + (ok ? Math.sin(performance.now() * 0.008) * 3 : 0);
        c.fillStyle = loud ? amb : ok ? sage : teal;
        c.beginPath(); c.arc(cx, cy, coreR, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#fff'; c.font = '700 15px system-ui, sans-serif'; c.textAlign = 'center';
        c.fillText(sound, cx, cy + 5);
      }
      reset();
      return { frame: frame, resize: function () {} };
    })();

    /* ==================== 5. Голос: Плавное скольжение тона (Глиссандо) ==================== */
    var Gliss = (function () {
      var cv = $('glissCv'), cue = $('glissCue'), res = $('glissRes'), rst = $('glissReset');
      if (!cv) return { frame: function () {}, resize: function () {} };
      var shape = 'arc', prog = 0, done = 0;

      function reset() { prog = 0; setText(res, 'Проходов: ' + done); setText(cue, 'Потяните «у-у-у» или «м-м-м» плавно по дуге вверх и вниз'); }
      if (rst) rst.addEventListener('click', function () { done = 0; reset(); });
      var seg = $('glissSeg');
      if (seg) seg.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        shape = b.dataset.v;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('is-on', x === b); });
        reset();
      });

      function yAt(u, h) {
        var top = 38, bot = h - 38;
        if (shape === 'up') return bot - (bot - top) * u;
        if (shape === 'down') return top + (bot - top) * u;
        return bot - (bot - top) * Math.sin(u * Math.PI); // arc
      }
      function frame(m) {
        var g = setupCanvas(cv); if (!g) return;
        var c = g.c, w = g.w, h = g.h, dt = m.dt || 1 / 60;
        var ready = (m.mode === 'manual' || m.micOn) && !m.calibrating;
        if (ready && m.active) {
          prog += dt * 0.24;
          if (prog >= 1) { prog = 0; done++; setText(res, 'Проходов: ' + done); }
          setText(cue, shape === 'up' ? 'Плавно ведите тон снизу вверх («у-у-у»)' : shape === 'down' ? 'Плавно спускайте тон сверху вниз («у-у-у»)' : 'Ведите голос по дуге вверх и мягко вниз');
        } else {
          setText(cue, ready ? 'Начните мягкое «у-у-у» — точка пойдёт по дуге' : 'Включите микрофон или выберите «Без микрофона»');
        }
        c.clearRect(0, 0, w, h);
        var pad = 28, span = w - pad * 2, teal = css('--teal'), sage = css('--sage');
        // Фоновая направляющая дуга
        c.strokeStyle = 'rgba(128,128,128,0.22)'; c.lineWidth = 6; c.lineCap = 'round';
        c.beginPath();
        for (var i = 0; i <= 60; i++) {
          var u = i / 60, x = pad + u * span, y = yAt(u, h);
          if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
        }
        c.stroke();
        // Пройденная часть
        if (prog > 0.01) {
          c.strokeStyle = sage; c.lineWidth = 6;
          c.beginPath();
          var steps = Math.max(2, Math.round(prog * 60));
          for (var j = 0; j <= steps; j++) {
            var u2 = (j / steps) * prog, x2 = pad + u2 * span, y2 = yAt(u2, h);
            if (j === 0) c.moveTo(x2, y2); else c.lineTo(x2, y2);
          }
          c.stroke();
        }
        var px = pad + prog * span, py = yAt(prog, h);
        c.fillStyle = m.active ? sage : teal;
        c.beginPath(); c.arc(px, py, 10, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#fff'; c.lineWidth = 2.5; c.stroke();
      }
      reset();
      return { frame: frame, resize: function () {} };
    })();

    /* ==================== 6. Логопедия: Артикуляционная гимнастика ==================== */
    var Artic = (function () {
      var STEPS = [
        { name: 'Расслабление челюсти', sec: 20, desc: 'Слегка приоткройте рот, позвольте нижней челюсти мягко опуститься под собственным весом. Дышите спокойно.' },
        { name: 'Улыбка — Трубочка', sec: 25, desc: 'Плавно чередуйте широкую спокойную улыбку без напряжения и мягкую «трубочку» губ (по 2 секунды).' },
        { name: 'Качели', sec: 25, desc: 'Приоткройте рот и медленно тяните кончик языка поочерёдно к верхним и нижним зубам.' },
        { name: 'Часики', sec: 25, desc: 'Плавно переводите узкий кончик языка от одного уголка губ к другому, челюсть остаётся неподвижной.' },
        { name: 'Лошадка', sec: 20, desc: 'Мягко пощёлкайте языком, присасывая его к нёбу — спокойно и ритмично, без спешки.' }
      ];
      var idx = 0, on = false, raf = 0, t0 = 0;
      var title = $('articTitle'), desc = $('articDesc'), timerEl = $('articTimer'), bar = $('articBar'), prog = $('articProg'), btn = $('articStart'), nextBtn = $('articNext');
      if (!btn) return { stop: function () {} };

      function renderStep(rem) {
        var st = STEPS[idx];
        setText(title, st.name);
        setText(desc, st.desc);
        setText(prog, 'Упражнение ' + (idx + 1) + ' из ' + STEPS.length);
        setText(timerEl, Math.ceil(rem != null ? rem : st.sec) + ' с');
        bar.style.width = Math.round(clamp(1 - (rem != null ? rem : st.sec) / st.sec, 0, 1) * 100) + '%';
      }
      function tick(ts) {
        if (!on) return;
        var st = STEPS[idx];
        var el = (ts - t0) / 1000;
        var rem = st.sec - el;
        if (rem <= 0) {
          if (idx < STEPS.length - 1) { idx++; t0 = ts; renderStep(STEPS[idx].sec); }
          else { stop(); setText(title, 'Разминка завершена'); setText(desc, 'Мышцы лица и языка готовы к плавной речи.'); bar.style.width = '100%'; return; }
        } else renderStep(rem);
        raf = requestAnimationFrame(tick);
      }
      function stop() {
        on = false; cancelAnimationFrame(raf); raf = 0;
        btn.textContent = 'Начать'; btn.classList.remove('is-on');
      }
      btn.addEventListener('click', function () {
        if (on) { stop(); return; }
        if (idx >= STEPS.length) idx = 0;
        on = true; t0 = performance.now();
        btn.textContent = 'Закончить'; btn.classList.add('is-on');
        raf = requestAnimationFrame(tick);
      });
      if (nextBtn) nextBtn.addEventListener('click', function () {
        idx = (idx + 1) % STEPS.length; t0 = performance.now(); renderStep(STEPS[idx].sec);
      });
      renderStep(STEPS[0].sec);
      return { stop: stop };
    })();

    /* ==================== 7. Логопедия: Слитная фонация / Растянутые слоги ==================== */
    var Syllables = (function () {
      var BANK = {
        vowels: ['а-а — о-о — у-у — э-э', 'и-и — э-э — а-а — о-о', 'у-у — о-о — а-а — ы-ы'],
        syll: ['ма-а — мо-о — му-у — мэ-э', 'ла-а — ло-о — лу-у — лы-ы', 'на-а — но-о — ну-у — нэ-э', 'ва-а — во-о — ву-у — вы-ы'],
        links: ['мягко и плавно идёт голос', 'спокойный вдох и ровный выдох', 'слова текут одной тёплой линией', 'я говорю не спеша и свободно']
      };
      var kind = 'syll', idx = 0, on = false, raf = 0, t0 = 0, msPerToken = 1050;
      var textEl = $('syllText'), cueEl = $('syllCue'), btn = $('syllStart'), nextBtn = $('syllNext');
      if (!btn) return { stop: function () {} };
      var tokens = [];

      function render() {
        var list = BANK[kind] || BANK.syll;
        var line = list[idx % list.length];
        var parts = line.split(/\s+—\s+|\s+/);
        textEl.innerHTML = ''; tokens = [];
        parts.forEach(function (w, i) {
          if (i) textEl.appendChild(document.createTextNode(' '));
          var sp = document.createElement('span'); sp.className = 'w'; sp.textContent = w;
          textEl.appendChild(sp); tokens.push(sp);
        });
      }
      function paint(n) {
        tokens.forEach(function (el, i) {
          el.className = 'w' + (i < n ? ' spoken' : i === n && on ? ' next' : '');
        });
      }
      function tick(ts) {
        if (!on) return;
        var el = ts - t0;
        var n = Math.floor(el / msPerToken);
        if (n >= tokens.length) {
          paint(tokens.length);
          idx = (idx + 1) % (BANK[kind] || BANK.syll).length;
          t0 = ts + 700;
          setTimeout(function () { if (on) { render(); paint(0); } }, 650);
        } else {
          paint(n);
        }
        raf = requestAnimationFrame(tick);
      }
      function stop() {
        on = false; cancelAnimationFrame(raf); raf = 0;
        btn.textContent = 'Начать'; btn.classList.remove('is-on');
        paint(-1); setText(cueEl, 'Нажмите «Начать» — тяните каждый слог мягко, без обрывов');
      }
      btn.addEventListener('click', function () {
        if (on) { stop(); return; }
        on = true; t0 = performance.now();
        btn.textContent = 'Закончить'; btn.classList.add('is-on');
        setText(cueEl, 'Тяните гласные и связывайте слоги одной плавной линией');
        raf = requestAnimationFrame(tick);
      });
      if (nextBtn) nextBtn.addEventListener('click', function () {
        idx = (idx + 1) % (BANK[kind] || BANK.syll).length;
        render(); if (on) t0 = performance.now();
      });
      var seg = $('syllSeg');
      if (seg) seg.addEventListener('click', function (e) {
        var b = e.target.closest('button[data-v]'); if (!b) return;
        kind = b.dataset.v; idx = 0;
        Array.prototype.forEach.call(seg.querySelectorAll('button'), function (x) { x.classList.toggle('is-on', x === b); });
        render(); if (on) t0 = performance.now();
      });
      render();
      return { stop: stop };
    })();

    return {
      Pursed: Pursed, Stepped: Stepped, Count: Count, Sovt: Sovt, Gliss: Gliss, Artic: Artic, Syllables: Syllables,
      stopAll: function () { Pursed.stop(); Stepped.stop(); Artic.stop(); Syllables.stop(); }
    };
  }

  global.ExtraExercises = { init: init };
})(window);
