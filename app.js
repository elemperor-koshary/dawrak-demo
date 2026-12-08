/* ===== دورك — نسخة تجريبية: منطق صفحة المريض ولوحة الاستقبال ===== */
(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var TOPIC = CFG.topic || 'dawrak-demo';
  var NTFY = 'https://ntfy.sh/' + TOPIC;
  var K_STATE = 'dawrak_state_v1';
  var K_MY = 'dawrak_my_v1';

  var isStaff = document.body.classList.contains('page-staff');
  var state = null;
  var listeners = [];

  /* ---------- helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function now() { return Date.now(); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clockText(ts) {
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtMin(m) {
    if (m <= 0) return 'دلوقتي';
    if (m === 1) return '~دقيقة';
    if (m === 2) return '~دقيقتين';
    if (m < 11) return '~' + m + ' دقايق';
    if (m < 60) return '~' + m + ' دقيقة';
    return '~' + Math.floor(m / 60) + ' ساعة';
  }
  function toast(msg) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 2200);
  }

  function defaultState() {
    var t = now();
    return {
      v: 1,
      current: 12,
      calledAt: t - 3 * 60000,
      paused: false,
      avg: CFG.avgDefault || 6,
      counter: 15,
      served: 8,
      waiting: [{ n: 13, name: '' }, { n: 14, name: '' }, { n: 15, name: '' }],
      updatedAt: t
    };
  }

  function normalize(s) {
    if (!s || typeof s !== 'object' || typeof s.current !== 'number') return null;
    return {
      v: 1,
      current: s.current,
      calledAt: Number(s.calledAt) || now(),
      paused: !!s.paused,
      avg: Number(s.avg) || 6,
      counter: Number(s.counter) || s.current,
      served: Number(s.served) || 0,
      waiting: Array.isArray(s.waiting) ? s.waiting.filter(function (x) { return x && typeof x.n === 'number'; })
        .map(function (x) { return { n: x.n, name: String(x.name || '') }; }) : [],
      updatedAt: Number(s.updatedAt) || now()
    };
  }

  function setState(s, remote) {
    var n = normalize(s);
    if (!n) return;
    if (state && n.updatedAt < state.updatedAt) return; /* تجاهل رسالة قديمة */
    state = n;
    try { localStorage.setItem(K_STATE, JSON.stringify(state)); } catch (e) {}
    render();
    listeners.forEach(function (f) { try { f(state); } catch (e) {} });
  }

  function cachedState() {
    try { return normalize(JSON.parse(localStorage.getItem(K_STATE) || 'null')); } catch (e) { return null; }
  }

  /* ---------- transport: ntfy.sh ---------- */
  var conn = 'connecting';
  function setConn(c) {
    if (conn === c) return;
    conn = c;
    document.documentElement.setAttribute('data-conn', c);
    var el = $('conn');
    if (el) el.textContent = c === 'live' ? 'متصل الآن' : (c === 'poll' ? 'تحديث دوري' : 'بيتصل…');
  }

  function publish(s) {
    return fetch(NTFY, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'Title': 'state' },
      body: JSON.stringify(s)
    }).then(function (r) { if (!r.ok) throw new Error('publish ' + r.status); return true; });
  }

  function fetchLatest() {
    return fetch(NTFY + '/json?poll=1&since=all&sched=0', { cache: 'no-store' })
      .then(function (r) { return r.text(); })
      .then(function (txt) {
        var lines = txt.trim().split('\n');
        for (var i = lines.length - 1; i >= 0; i--) {
          try {
            var d = JSON.parse(lines[i]);
            if (d && d.event === 'message' && d.message) return JSON.parse(d.message);
          } catch (e) {}
        }
        return null;
      });
  }

  var pollTimer = null;
  function startPolling() {
    if (pollTimer) return;
    setConn('poll');
    var tick = function () {
      fetchLatest().then(function (s) { if (s) setState(s, true); })
        .catch(function () { setConn('poll'); });
    };
    tick();
    pollTimer = setInterval(tick, 4000);
  }

  function connectLive() {
    var ws;
    try {
      ws = new WebSocket('wss://ntfy.sh/' + TOPIC + '/ws');
    } catch (e) { startPolling(); return; }
    ws.onopen = function () { setConn('live'); if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
    ws.onmessage = function (ev) {
      try {
        var d = JSON.parse(ev.data);
        if (d && d.event === 'message' && d.message) setState(JSON.parse(d.message), true);
      } catch (e) {}
    };
    ws.onerror = function () { startPolling(); };
    ws.onclose = function () { if (pollTimer) return; startPolling(); setTimeout(connectLive, 6000); };
  }

  /* ---------- derived ---------- */
  function waitInfo(st, my) {
    if (!st || !my) return null;
    var elapsed = (now() - st.calledAt) / 60000;
    var remainCurrent = Math.max(0, st.avg - elapsed);
    if (st.current === my) return { kind: 'now', ahead: 0, minutes: 0, progress: 100 };
    if (my < st.current) return { kind: 'done', ahead: 0, minutes: 0, progress: 100 };
    var idx = -1;
    for (var i = 0; i < st.waiting.length; i++) { if (st.waiting[i].n === my) { idx = i; break; } }
    if (idx < 0) return { kind: 'missing', ahead: st.waiting.length, minutes: 0, progress: 0 };
    var minutes = Math.round(remainCurrent + idx * st.avg);
    var total = idx + 1 + remainCurrent / Math.max(1, st.avg);
    return {
      kind: idx === 0 ? 'next' : 'waiting',
      ahead: idx,
      minutes: minutes,
      progress: Math.max(4, Math.min(96, 100 * (1 - (idx + 1) / Math.max(1, idx + 1 + remainCurrent / Math.max(1, st.avg)))))
    };
  }

  /* ---------- patient page ---------- */
  var myNumber = null;

  function readMyNumber() {
    var p = new URLSearchParams(location.search).get('n');
    var v = parseInt(p, 10);
    if (v > 0) { try { localStorage.setItem(K_MY, String(v)); } catch (e) {} return v; }
    try { v = parseInt(localStorage.getItem(K_MY), 10); } catch (e) {}
    return v > 0 ? v : null;
  }

  function askNumber(show) {
    var ask = $('askCard'), mine = $('mineCard');
    if (!ask || !mine) return;
    ask.hidden = !show;
    mine.hidden = show;
  }

  function renderPatient() {
    if (!state) return;
    $('curNum').textContent = state.current;
    var chip = $('heroChip');
    chip.textContent = state.paused ? 'استراحة قصيرة — الاستقبال هيستأنف' : 'الاستقبال بينادي';
    chip.className = 'hero-chip' + (state.paused ? ' paused' : '');
    $('updated').textContent = 'آخر تحديث ' + clockText(state.updatedAt);

    var card = $('mineCard');
    if (!myNumber) { askNumber(true); return; }
    askNumber(false);
    $('myNum').textContent = myNumber;

    var info = waitInfo(state, myNumber);
    var msg = $('myMsg'), bar = $('barFill'), ahead = $('aheadNum'), wait = $('waitNum');
    card.classList.remove('now');

    if (info.kind === 'now') {
      card.classList.add('now');
      msg.textContent = 'دورك دلوقتي — تفضل بالدخول';
      ahead.textContent = '0'; wait.textContent = 'دلوقتي';
      bar.style.width = '100%';
    } else if (info.kind === 'done') {
      msg.textContent = 'رقمك عدّى — كلم الاستقبال لو لسه مستني';
      ahead.textContent = '—'; wait.textContent = '—';
      bar.style.width = '100%';
    } else if (info.kind === 'missing') {
      msg.textContent = 'الرقم ده مش في الطابور الحالي';
      ahead.textContent = '—'; wait.textContent = '—';
      bar.style.width = '0%';
    } else {
      msg.textContent = info.kind === 'next' ? 'أنت التالي — استعد' : 'دورك جاي، خليك قريب';
      ahead.textContent = String(info.ahead);
      wait.textContent = fmtMin(info.minutes);
      bar.style.width = info.progress + '%';
    }
  }

  function initPatient() {
    myNumber = readMyNumber();
    if (!myNumber) askNumber(true);
    var btn = $('askBtn'), input = $('askInput');
    function submit() {
      var v = parseInt(input.value, 10);
      if (!(v > 0)) { toast('اكتب رقم صحيح'); return; }
      myNumber = v;
      try { localStorage.setItem(K_MY, String(v)); } catch (e) {}
      var u = new URL(location.href); u.searchParams.set('n', v);
      history.replaceState(null, '', u);
      renderPatient();
    }
    if (btn) btn.addEventListener('click', submit);
    if (input) input.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
    var chg = $('changeNum');
    if (chg) chg.addEventListener('click', function () { askNumber(true); if (input) input.focus(); });

    var cached = cachedState();
    if (cached) { state = cached; renderPatient(); }
    fetchLatest().then(function (s) { if (s) setState(s, true); else if (!state) { state = defaultState(); renderPatient(); } })
      .catch(function () { if (!state) { state = defaultState(); renderPatient(); } });
    connectLive();
    setInterval(function () { if (state) renderPatient(); }, 15000);
  }

  /* ---------- staff page ---------- */
  function commit() {
    state.updatedAt = now();
    try { localStorage.setItem(K_STATE, JSON.stringify(state)); } catch (e) {}
    render();
    publish(state).catch(function () { toast('مش قادر أوصل للسيرفر — جرّب تاني'); });
  }

  function renderStaff() {
    if (!state) return;
    $('curNum').textContent = state.current;
    var chip = $('heroChip');
    chip.textContent = state.paused ? 'موقوف مؤقتاً' : 'الاستقبال بينادي';
    chip.className = 'hero-chip' + (state.paused ? ' paused' : '');
    $('btnPause').textContent = state.paused ? 'استئناف' : 'إيقاف مؤقت';
    $('stWait').textContent = state.waiting.length;
    $('stServed').textContent = state.served;
    $('stAvg').textContent = state.avg;
    $('avgVal').textContent = state.avg;
    $('qCount').textContent = state.waiting.length;

    var ul = $('queue');
    ul.innerHTML = '';
    state.waiting.forEach(function (w, i) {
      var li = document.createElement('li');
      var n = document.createElement('span'); n.className = 'n'; n.textContent = w.n;
      var nm = document.createElement('span'); nm.className = 'nm';
      nm.textContent = w.name || 'مريض';
      if (i === 0) { var em = document.createElement('em'); em.textContent = 'التالي'; nm.appendChild(em); }
      var x = document.createElement('button'); x.className = 'x'; x.textContent = '✕'; x.title = 'تخطي';
      x.addEventListener('click', function () { skip(w.n); });
      li.appendChild(n); li.appendChild(nm); li.appendChild(x);
      ul.appendChild(li);
    });
    $('emptyQueue').hidden = state.waiting.length > 0;
    tickElapsed();
  }

  function tickElapsed() {
    if (!state) return;
    var el = $('elapsed');
    if (!el) return;
    var sec = Math.max(0, Math.floor((now() - state.calledAt) / 1000));
    var mm = Math.floor(sec / 60), ss = sec % 60;
    el.textContent = 'بقاله ' + mm + ':' + pad(ss) + (state.paused ? ' (موقوف)' : '');
  }

  function staffNext() {
    if (!state) return;
    if (state.waiting.length === 0) { toast('مفيش حد في الانتظار'); return; }
    var w = state.waiting.slice();
    var nx = w.shift();
    state.current = nx.n;
    state.calledAt = now();
    state.waiting = w;
    state.served = state.served + 1;
    state.paused = false;
    commit();
  }

  function staffAdd() {
    var input = $('addName');
    var name = (input.value || '').trim().slice(0, 40);
    state.counter = state.counter + 1;
    state.waiting = state.waiting.concat([{ n: state.counter, name: name }]);
    input.value = '';
    commit();
    toast('تمت إضافة رقم ' + state.counter);
  }

  function skip(n) {
    state.waiting = state.waiting.filter(function (w) { return w.n !== n; });
    commit();
  }

  function setAvg(delta) {
    state.avg = Math.max(2, Math.min(30, state.avg + delta));
    commit();
  }

  function initStaff() {
    var btnNext = $('btnNext'), btnPause = $('btnPause'), btnAdd = $('btnAdd');
    if (btnNext) btnNext.addEventListener('click', staffNext);
    if (btnPause) btnPause.addEventListener('click', function () {
      state.paused = !state.paused;
      commit();
    });
    if (btnAdd) btnAdd.addEventListener('click', staffAdd);
    var nameInput = $('addName');
    if (nameInput) nameInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') staffAdd(); });
    $('avgMinus').addEventListener('click', function () { setAvg(-1); });
    $('avgPlus').addEventListener('click', function () { setAvg(1); });
    $('btnReset').addEventListener('click', function () {
      if (!confirm('تصفير اليوم؟ الطابور هيفضى والأرقام هتبدأ من جديد.')) return;
      var s = defaultState();
      s.current = 0; s.calledAt = now(); s.counter = 0; s.served = 0; s.waiting = [];
      state = s; commit();
      toast('تم تصفير اليوم');
    });

    var cached = cachedState();
    if (cached) { state = cached; renderStaff(); }
    fetchLatest().then(function (s) {
      if (s) setState(s, true);
      else if (!state) { state = defaultState(); renderStaff(); }
    }).catch(function () { if (!state) { state = defaultState(); renderStaff(); } });

    connectLive();
    setInterval(tickElapsed, 1000);

    /* QR */
    var link = $('patientLink');
    var base = location.href.replace(/staff\.html.*$/, 'index.html');
    if (link) link.href = base;
    var box = $('qrBox');
    if (box && window.qrcode) {
      try {
        var q = window.qrcode(0, 'M');
        q.addData(base);
        q.make();
        box.innerHTML = q.createSvgTag(4, 2, 'QR صفحة المريض');
        var svg = box.querySelector('svg');
        if (svg) { svg.style.width = '170px'; svg.style.height = '170px'; }
      } catch (e) { box.textContent = base; }
    } else if (box) { box.textContent = base; }
  }

  function render() { isStaff ? renderStaff() : renderPatient(); }

  document.addEventListener('DOMContentLoaded', function () {
    var el = $('clinicName');
    if (el && CFG.clinicName) el.textContent = CFG.clinicName;
    isStaff ? initStaff() : initPatient();
  });
})();
