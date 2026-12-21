'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('c');
  const ctx = canvas.getContext('2d');

  const THEMES = {
    grass: { ground: '#4f8a3a', ground2: '#5a9442', runoff: '#c9b27c', wall: '#1c1c1c', wallDash: ['#d32f2f', '#f5f5f5'],
      asphalt: '#56595e', line: '#f2f2f2', deco: 'tree' },
    city: { ground: '#26282c', ground2: '#2d3035', runoff: '#75787e', wall: '#a7aab0', wallDash: ['#f9a825', '#212121'],
      asphalt: '#3b3d42', line: '#e6e6e6', deco: 'building' },
    forest: { ground: '#2c5426', ground2: '#335f2c', runoff: '#6d7f3c', wall: '#4e342e', wallDash: ['#4e342e', '#795548'],
      asphalt: '#4a4d52', line: '#ececec', deco: 'pine' },
  };
  const INTERP = 0.07;
  const KMH = 0.3;

  let ws = null, myId = null, joined = false, disconnected = false;
  let CARS = {}, COLORS = [], TRACKS = [], urls = [];
  let state = null, snaps = [], clockOffset = null;
  let race = null;        // { rid, track, laps, info: Map(id -> {name, model, color, human}) }
  let my = null;          // lokalny samochód gracza
  let interpCache = null;
  let specId = null;
  let rotCam = false;
  let uiMenu = false, uiChat = false;
  const keys = {};
  let steerVal = 0;
  let lastSend = 0, acc = 0, lastFrame = performance.now();
  const cam = { x: 0, y: 0, s: 1, a: 0, shake: 0 };
  let parts = [], msgs = [], chatLog = [];
  let wrongWay = 0, stuckT = 0, lastReset = -9;
  const prevWheel = new Map();
  let lobbyKey = '';

  const now = () => performance.now() / 1000;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  function angDiff(a, b) {
    let d = (a - b) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  function fmt(t) {
    if (t === null || t === undefined) return '–';
    const m = Math.floor(t / 60), s = t - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
  }

  // ------------------------------------------------------------ dołączanie
  const nameInput = $('name'), joinBtn = $('joinBtn'), joinErr = $('joinErr');
  nameInput.value = localStorage.getItem('grid2d_name') || '';
  joinBtn.addEventListener('click', join);
  nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') join(); });

  function join() {
    const name = nameInput.value.trim().slice(0, 16) || 'Kierowca';
    localStorage.setItem('grid2d_name', name);
    initAudio();
    joinBtn.disabled = true;
    joinErr.textContent = 'Łączenie...';
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', name }));
    ws.onmessage = e => onMessage(JSON.parse(e.data));
    ws.onclose = () => {
      if (joined) { disconnected = true; joined = false; }
      else {
        joinBtn.disabled = false;
        if (!joinErr.textContent.startsWith('Serwer')) joinErr.textContent = 'Nie udało się połączyć z serwerem.';
      }
    };
  }
  function send(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }

  function onMessage(m) {
    switch (m.t) {
      case 'welcome':
        myId = m.id; CARS = m.cars; COLORS = m.colors; urls = m.urls;
        TRACKS = m.tracks.map(prepTrack);
        joined = true;
        $('join').style.display = 'none';
        buildLobby();
        if (m.race) setRace(m.race, false);
        break;
      case 'race': setRace(m, true); break;
      case 's': onState(m); break;
      case 'hit': onHit(m); break;
      case 'full': joinErr.textContent = 'Serwer jest pełny.'; break;
    }
  }

  // ------------------------------------------------------------ tor
  function prepTrack(t) {
    const P = t.pts, n = P.length / 2;
    const tr = { id: t.id, name: t.name, theme: t.theme, halfW: t.halfW, runoff: t.runoff, wall: t.wall, P, n,
      seg: new Float64Array(n), tx: new Float64Array(n), ty: new Float64Array(n), cum: new Float64Array(n + 1),
      radius: new Float64Array(n) };
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const dx = P[2 * j] - P[2 * i], dy = P[2 * j + 1] - P[2 * i + 1], l = Math.hypot(dx, dy);
      tr.seg[i] = l; tr.tx[i] = dx / l; tr.ty[i] = dy / l; tr.cum[i + 1] = tr.cum[i] + l;
    }
    tr.L = tr.cum[n];
    tr.limit = tr.halfW + tr.runoff;
    for (let i = 0; i < n; i++) {
      const a = (i - 4 + n) % n, c = (i + 4) % n;
      const ax = P[2 * a], ay = P[2 * a + 1], bx = P[2 * i], by = P[2 * i + 1], cx = P[2 * c], cy = P[2 * c + 1];
      const area2 = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
      tr.radius[i] = area2 < 1e-6 ? 1e5 : Math.hypot(bx - ax, by - ay) * Math.hypot(cx - bx, cy - by) * Math.hypot(ax - cx, ay - cy) / (2 * area2);
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < n; i++) { x0 = Math.min(x0, P[2 * i]); y0 = Math.min(y0, P[2 * i + 1]); x1 = Math.max(x1, P[2 * i]); y1 = Math.max(y1, P[2 * i + 1]); }
    tr.bbox = [x0, y0, x1, y1];
    tr.path = new Path2D();
    tr.path.moveTo(P[0], P[1]);
    for (let i = 1; i < n; i++) tr.path.lineTo(P[2 * i], P[2 * i + 1]);
    tr.path.closePath();
    tr.kerbs = new Path2D();
    let inRun = false;
    for (let i = 0; i <= n; i++) {
      const k = i % n;
      const curvy = tr.radius[k] < 650;
      if (curvy && !inRun) { tr.kerbs.moveTo(P[2 * k], P[2 * k + 1]); inRun = true; }
      else if (curvy) tr.kerbs.lineTo(P[2 * k], P[2 * k + 1]);
      else inRun = false;
    }
    tr.deco = null;
    return tr;
  }

  function locate(tr, x, y, hint) {
    const n = tr.n, P = tr.P;
    let bi = 0, bd = Infinity;
    if (hint === null || hint === undefined) {
      for (let i = 0; i < n; i++) { const dx = P[2 * i] - x, dy = P[2 * i + 1] - y, d = dx * dx + dy * dy; if (d < bd) { bd = d; bi = i; } }
    } else {
      for (let k = -24; k <= 24; k++) {
        const i = ((hint + k) % n + n) % n;
        const dx = P[2 * i] - x, dy = P[2 * i + 1] - y, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; bi = i; }
      }
    }
    let best = null;
    for (const j of [(bi - 1 + n) % n, bi]) {
      const ax = P[2 * j], ay = P[2 * j + 1], tx = tr.tx[j], ty = tr.ty[j];
      const t = clamp((x - ax) * tx + (y - ay) * ty, 0, tr.seg[j]);
      const qx = ax + tx * t, qy = ay + ty * t, d2 = (x - qx) ** 2 + (y - qy) ** 2;
      if (!best || d2 < best.d2) {
        const side = tx * (y - ay) - ty * (x - ax);
        best = { d2, s: (tr.cum[j] + t) % tr.L, d: (side >= 0 ? 1 : -1) * Math.sqrt(d2), tx, ty };
      }
    }
    if (hint !== null && hint !== undefined && Math.abs(best.d) > tr.limit * 2.5) return locate(tr, x, y, null);
    best.i = bi;
    return best;
  }

  function pointAt(tr, s, lat = 0) {
    s = ((s % tr.L) + tr.L) % tr.L;
    let lo = 0, hi = tr.n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (tr.cum[mid] <= s) lo = mid; else hi = mid - 1; }
    const j = lo, tx = tr.tx[j], ty = tr.ty[j], t = s - tr.cum[j];
    return { x: tr.P[2 * j] + tx * t - ty * lat, y: tr.P[2 * j + 1] + ty * t + tx * lat, h: Math.atan2(ty, tx), i: j };
  }

  function buildDeco(tr) {
    const th = THEMES[tr.theme];
    const rnd = mulberry(tr.id * 977 + 13);
    const items = [];
    const [x0, y0, x1, y1] = tr.bbox;
    const pad = 700, minD = tr.limit + tr.wall + 40;
    const step = th.deco === 'building' ? 150 : 95;
    for (let y = y0 - pad; y < y1 + pad; y += step) {
      for (let x = x0 - pad; x < x1 + pad; x += step) {
        const px = x + (rnd() - 0.5) * step * 0.8, py = y + (rnd() - 0.5) * step * 0.8;
        if (th.deco !== 'building' && rnd() < 0.35) continue;
        const loc = locate(tr, px, py, null);
        const size = th.deco === 'building' ? 50 + rnd() * 50 : 18 + rnd() * 22;
        if (Math.abs(loc.d) < minD + size) continue;
        items.push({ x: px, y: py, r: size, a: rnd() * Math.PI, v: rnd() });
      }
    }
    tr.deco = items;
  }

  function mulberry(seed) {
    return () => {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  // ------------------------------------------------------------ fizyka (taka sama jak w server.py)
  function addDamage(c, comp, amount, spec) {
    amount *= spec.dur;
    if (amount <= 0) return;
    const i = { e: 0, s: 1, b: 2 }[comp];
    c.dmg[i] = Math.min(100, c.dmg[i] + amount);
    if (comp !== 'b') c.dmg[2] = Math.min(100, c.dmg[2] + amount * 0.6);
  }

  function carStep(c, spec, inp, tr, dt) {
    const [throttle, brake, steer, hb] = inp;
    const loc = locate(tr, c.x, c.y, c.idx);
    c.idx = loc.i;
    const on = Math.abs(loc.d) <= tr.halfW + 4;
    c.onTrack = on;
    const [e, su, b] = c.dmg;
    const eng = e >= 100 ? 0.2 : 1 - 0.55 * e / 100;
    const top = spec.top * (1 - 0.4 * Math.min(e, 100) / 100) * (on ? 1 : spec.offroad);
    const ch = Math.cos(c.h), sh = Math.sin(c.h);
    let speed = Math.hypot(c.vx, c.vy);
    c.slip = 0;
    if (speed > 5) {
      let va = Math.atan2(c.vy, c.vx);
      const sign = (c.vx * ch + c.vy * sh) >= 0 ? 1 : -1;
      const ref = sign > 0 ? c.h : c.h + Math.PI;
      const slip = angDiff(ref, va);
      let grip = spec.grip * (1 - 0.35 * su / 100) * (on ? 1 : 0.6);
      if (hb) grip *= 0.22;
      va += slip * (1 - Math.exp(-grip * dt));
      speed *= 1 - Math.min(0.5, Math.abs(Math.sin(slip))) * 1.6 * dt;
      c.vx = Math.cos(va) * speed; c.vy = Math.sin(va) * speed;
      c.slip = Math.abs(Math.sin(slip)) * speed;
    }
    const vf = c.vx * ch + c.vy * sh;
    let nvf = vf;
    if (throttle > 0) {
      if (nvf < 0) nvf = Math.min(0, nvf + spec.brake * throttle * dt);
      else if (nvf < top) nvf += spec.accel * eng * throttle * Math.max(0, 1 - (nvf / top) ** 2) * dt;
    }
    if (nvf > top) nvf -= (nvf - top) * 2 * dt;
    if (brake > 0) {
      if (nvf > 5) nvf = Math.max(0, nvf - spec.brake * brake * dt);
      else nvf = Math.max(-top * 0.35, nvf - spec.accel * 0.6 * eng * brake * dt);
    }
    const drag = 0.12 + (on ? 0 : 0.9) + 0.25 * b / 100;
    nvf -= nvf * drag * dt;
    if (throttle === 0 && brake === 0) nvf -= Math.sign(nvf) * Math.min(Math.abs(nvf), 50 * dt);
    if (hb) nvf -= Math.sign(nvf) * Math.min(Math.abs(nvf), 380 * dt);
    c.vx += ch * (nvf - vf);
    c.vy += sh * (nvf - vf);
    const speedF = Math.min(1, Math.abs(nvf) / 120);
    const hs = 1 - 0.45 * Math.min(1, Math.abs(nvf) / spec.top);
    const pull = Math.abs(nvf) > 50 ? c.pull * su / 100 * 0.3 : 0;
    let turn = clamp(steer + pull, -1, 1) * spec.steer * speedF * hs * (nvf >= 0 ? 1 : -1);
    if (hb) turn *= 1.35;
    c.h += (turn + c.spin) * dt;
    c.spin *= Math.exp(-3 * dt);
    c.x += c.vx * dt;
    c.y += c.vy * dt;
    return wallCollide(c, spec, tr);
  }

  function wallCollide(c, spec, tr) {
    const loc = locate(tr, c.x, c.y, c.idx);
    c.idx = loc.i;
    const lim = tr.limit - spec.wid * 0.5;
    if (Math.abs(loc.d) <= lim) return 0;
    const sg = loc.d > 0 ? 1 : -1;
    const nx = -loc.ty * sg, ny = loc.tx * sg;
    const pen = Math.abs(loc.d) - lim;
    c.x -= nx * pen; c.y -= ny * pen;
    const vn = c.vx * nx + c.vy * ny;
    if (vn <= 0) return 0;
    c.vx -= 1.35 * vn * nx; c.vy -= 1.35 * vn * ny;
    const f = Math.min(0.5, vn / 600);
    c.vx *= 1 - f; c.vy *= 1 - f;
    const fx = Math.cos(c.h), fy = Math.sin(c.h);
    const along = fx * nx + fy * ny;
    if (vn > 90) {
      const amount = (vn - 90) * 0.04;
      addDamage(c, along > 0.6 ? 'e' : along < -0.6 ? 'b' : 's', amount, spec);
    }
    c.spin += clamp((fx * ny - fy * nx) * vn * 0.004, -3, 3);
    c.wallX = c.x + nx * spec.wid * 0.5; c.wallY = c.y + ny * spec.wid * 0.5;
    return vn;
  }

  // ------------------------------------------------------------ wyścig / stan
  function setRace(m, fresh) {
    const info = new Map(m.grid.map(g => [g.id, g]));
    race = { rid: m.rid, track: TRACKS[m.track], laps: m.laps, info };
    if (!race.track.deco) buildDeco(race.track);
    resetTiles();
    parts = []; prevWheel.clear(); msgs = [];
    specId = null;
    my = null;
    const g = m.grid.find(e => e.human === myId);
    if (g && fresh) {
      my = { id: g.id, x: g.x, y: g.y, h: g.h, vx: 0, vy: 0, spin: 0, dmg: [0, 0, 0], pull: g.pull, idx: null,
        model: g.model, color: g.color, ghostUntil: 0, onTrack: true, slip: 0, flags: 0 };
      cam.x = g.x; cam.y = g.y;
    }
    $('results').style.display = 'none';
  }

  function onHit(m) {
    if (!my || !race || m.rid !== race.rid) return;
    my.x += m.px; my.y += m.py; my.vx += m.vx; my.vy += m.vy; my.spin += m.sp;
    const spec = CARS[my.model];
    if (m.de) addDamage(my, 'e', m.de, spec);
    if (m.ds) addDamage(my, 's', m.ds, spec);
    if (m.db) addDamage(my, 'b', m.db, spec);
    const power = Math.hypot(m.vx, m.vy);
    cam.shake = Math.max(cam.shake, Math.min(14, power / 25));
    if (power > 30) crashSound(Math.min(1, power / 300), 0);
  }

  function onState(m) {
    const t = now();
    const sample = t - m.time;
    if (clockOffset === null || sample < clockOffset) clockOffset = sample;
    else clockOffset += (sample - clockOffset) * 0.01;
    const prevPh = state ? state.ph : null;
    state = m;
    if (m.cars) {
      m.byId = new Map(m.cars.map(c => [c[0], c]));
      snaps.push(m);
      if (snaps.length > 40) snaps.shift();
      m.rkById = new Map(m.rk.map(r => [r[0], r]));
    }
    for (const ev of m.ev) handleEvent(ev);
    const lobby = m.ph === 'lobby';
    $('lobby').style.display = lobby ? 'block' : 'none';
    if (lobby) {
      renderLobby();
      if (prevPh !== 'lobby') { my = null; race = null; snaps = []; $('results').style.display = 'none'; }
    }
    if (m.ph === 'results') $('resNote').textContent = `Powrót do garażu za ${Math.ceil(m.pt)} s`;
    if (m.ph === 'countdown' && prevPh !== 'countdown') countdownBeeps = -1;
  }

  function handleEvent(ev) {
    const t = now();
    switch (ev.k) {
      case 'lap':
        if (my && ev.c === my.id && race) {
          const next = ev.n + 1;
          const rk = state && state.rkById && state.rkById.get(my.id);
          const best = rk && rk[5] && Math.abs(rk[5] - ev.t) < 0.01;
          if (next === race.laps) showMsg('OSTATNIE OKRĄŻENIE!', fmt(ev.t) + (best ? '  ★ najlepsze' : ''), '#ffcc00', 2.5);
          else if (next < race.laps) showMsg(`OKRĄŻENIE ${next}/${race.laps}`, fmt(ev.t) + (best ? '  ★ najlepsze' : ''), '#fff', 2.2);
          tone(880, 0.12, 0.12, 'triangle');
        }
        break;
      case 'finish':
        if (my && ev.c === my.id) {
          showMsg(`META!  Miejsce ${ev.pos}`, `Czas: ${fmt(ev.t)}`, ev.pos === 1 ? '#ffd54f' : '#fff', 5);
          [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 0.12, 'triangle', null, 0, i * 0.13));
        }
        break;
      case 'crash':
        addSparks(ev.x, ev.y, Math.min(30, ev.p / 10));
        if (!my || Math.hypot(ev.x - my.x, ev.y - my.y) > 120) {
          const l = listener();
          const d = Math.hypot(ev.x - l.x, ev.y - l.y);
          if (d < 1500) crashSound(Math.min(1, ev.p / 300) * (1 - d / 1500), clamp((ev.x - l.x) / 700, -0.9, 0.9));
        }
        break;
      case 'wall':
        if (ev.by === myId) break;
        addSparks(ev.x, ev.y, Math.min(20, ev.p / 12));
        break;
      case 'countdown': showMsg('', '', '#fff', 0); break;
      case 'go': tone(1320, 0.5, 0.18, 'square'); break;
      case 'results': showResults(ev.rows); break;
      case 'join': chatLog.push({ t, text: `➕ ${ev.n} dołączył`, c: '#aaa' }); break;
      case 'leave': chatLog.push({ t, text: `➖ ${ev.n} wyszedł`, c: '#aaa' }); break;
      case 'chat': chatLog.push({ t, text: `${ev.n}: ${ev.m}`, c: '#fff' }); tone(1000, 0.05, 0.06); break;
    }
    if (chatLog.length > 8) chatLog.shift();
  }

  function showMsg(text, sub, color, secs) { msgs = [{ text, sub, color, until: now() + secs }]; }

  function showResults(rows) {
    const tbl = $('resTable');
    tbl.innerHTML = '';
    const head = document.createElement('tr');
    for (const h of ['Poz.', 'Kierowca', 'Samochód', 'Czas', 'Najlepsze okr.', 'Uszkodzenia']) {
      const th = document.createElement('th'); th.textContent = h; head.appendChild(th);
    }
    tbl.appendChild(head);
    const winner = rows.length && rows[0][4];
    for (const r of rows) {
      const tr = document.createElement('tr');
      const info = race && [...race.info.values()].find(g => g.name === r[1] && g.model === r[2]);
      if (info && info.human === myId) tr.classList.add('me');
      const time = r[4] === null ? 'nie ukończył' : (r === rows[0] ? fmt(r[4]) : '+' + (r[4] - winner).toFixed(2) + ' s');
      const dmg = Math.round((r[7][0] + r[7][1] + r[7][2]) / 3) + '%';
      const cells = [r[0], (r[6] ? '' : '🤖 ') + r[1], CARS[r[2]] ? CARS[r[2]].name : r[2], time, fmt(r[5]), dmg];
      cells.forEach((v, i) => {
        const td = document.createElement('td');
        td.textContent = v;
        if (i === 1) td.style.color = r[3] === '#212121' ? '#bbb' : r[3];
        tr.appendChild(td);
      });
      tbl.appendChild(tr);
    }
    $('results').style.display = 'flex';
  }

  // ------------------------------------------------------------ lobby
  function drawCarIcon(cv, model, color) {
    const g = cv.getContext('2d');
    g.clearRect(0, 0, cv.width, cv.height);
    g.save();
    g.translate(cv.width / 2, cv.height / 2);
    g.scale(1.9, 1.9);
    drawCarShape(g, model, color, { dmg: [0, 0, 0], brake: false, steer: 0 });
    g.restore();
  }

  function buildLobby() {
    const carsEl = $('cars');
    carsEl.innerHTML = '';
    const maxTop = Math.max(...Object.values(CARS).map(c => c.top));
    const maxAcc = Math.max(...Object.values(CARS).map(c => c.accel));
    for (const [id, c] of Object.entries(CARS)) {
      const d = document.createElement('div');
      d.className = 'car'; d.dataset.id = id;
      const cv = document.createElement('canvas'); cv.width = 130; cv.height = 64; cv.className = 'icon';
      const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = c.name;
      const ds = document.createElement('div'); ds.className = 'ds'; ds.textContent = c.desc;
      d.append(cv, nm, ds);
      const stats = [
        ['Prędkość', c.top / maxTop], ['Przyspieszenie', c.accel / maxAcc],
        ['Prowadzenie', (c.grip / 10) * 0.6 + (c.steer / 2.9) * 0.4], ['Wytrzymałość', 0.55 / c.dur],
        ['Poza torem', c.offroad / 0.85], ['Masa', c.mass / 1.9],
      ];
      for (const [label, v] of stats) {
        const b = document.createElement('div'); b.className = 'bar';
        const s = document.createElement('span'); s.textContent = label;
        const i = document.createElement('i'); const bb = document.createElement('b'); bb.style.width = Math.round(clamp(v, 0.05, 1) * 100) + '%';
        i.appendChild(bb); b.append(s, i); d.appendChild(b);
      }
      d.onclick = () => send({ t: 'car', m: id });
      carsEl.appendChild(d);
    }
    const colEl = $('colors');
    colEl.innerHTML = '';
    for (const col of COLORS) {
      const s = document.createElement('div');
      s.className = 'sw'; s.style.background = col; s.dataset.c = col;
      s.onclick = () => send({ t: 'color', c: col });
      colEl.appendChild(s);
    }
    const trEl = $('tracks');
    trEl.innerHTML = '';
    TRACKS.forEach(tr => {
      const d = document.createElement('div');
      d.className = 'trk'; d.dataset.id = tr.id;
      const cv = document.createElement('canvas'); cv.width = 110; cv.height = 76;
      const g = cv.getContext('2d');
      const [x0, y0, x1, y1] = tr.bbox;
      const sc = Math.min(100 / (x1 - x0), 66 / (y1 - y0));
      g.fillStyle = THEMES[tr.theme].ground; g.fillRect(0, 0, 110, 76);
      g.translate(55 - (x0 + x1) / 2 * sc, 38 - (y0 + y1) / 2 * sc);
      g.scale(sc, sc);
      g.strokeStyle = '#ddd'; g.lineWidth = 9 / sc * 0.5; g.lineJoin = 'round';
      g.stroke(tr.path);
      g.fillStyle = '#ff5a36';
      g.beginPath(); g.arc(tr.P[0], tr.P[1], 4 / sc, 0, Math.PI * 2); g.fill();
      const nm = document.createElement('div'); nm.textContent = tr.name;
      d.append(cv, nm);
      d.onclick = () => send({ t: 'set', track: tr.id });
      trEl.appendChild(d);
    });
    document.querySelectorAll('[data-set]').forEach(b => {
      b.onclick = () => {
        if (!state) return;
        const k = b.dataset.set;
        send({ t: 'set', [k]: state.set[k] + Number(b.dataset.d) });
      };
    });
    document.querySelectorAll('[data-diff]').forEach(b => { b.onclick = () => send({ t: 'set', diff: b.dataset.diff }); });
    $('readyBtn').onclick = () => {
      const me = state && state.lob.find(p => p[0] === myId);
      send({ t: 'ready', v: !(me && me[4]) });
    };
    const ue = $('urls'); ue.innerHTML = '';
    for (const u of urls) { const a = document.createElement('a'); a.href = u; a.textContent = u; a.target = '_blank'; const d = document.createElement('div'); d.appendChild(a); ue.appendChild(d); }
  }

  function renderLobby() {
    const m = state;
    const me = m.lob.find(p => p[0] === myId);
    const key = JSON.stringify([m.lob, m.set]);
    if (key === lobbyKey) return;
    lobbyKey = key;
    if (me) {
      document.querySelectorAll('.car').forEach(d => {
        d.classList.toggle('sel', d.dataset.id === me[2]);
        drawCarIcon(d.querySelector('canvas'), d.dataset.id, me[3]);
      });
      const taken = new Set(m.lob.filter(p => p[0] !== myId).map(p => p[3]));
      document.querySelectorAll('.sw').forEach(s => {
        s.classList.toggle('sel', s.dataset.c === me[3]);
        s.classList.toggle('taken', taken.has(s.dataset.c));
      });
      const rb = $('readyBtn');
      rb.textContent = me[4] ? 'CZEKAM NA INNYCH… (anuluj)' : 'GOTOWY';
      rb.classList.toggle('on', !!me[4]);
    }
    document.querySelectorAll('.trk').forEach(d => d.classList.toggle('sel', Number(d.dataset.id) === m.set.track));
    document.querySelectorAll('[data-diff]').forEach(b => b.classList.toggle('sel', b.dataset.diff === m.set.diff));
    $('lapsVal').textContent = m.set.laps;
    $('aiVal').textContent = m.set.ai;
    const pl = $('plist');
    pl.innerHTML = '';
    for (const p of m.lob) {
      const d = document.createElement('div');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = p[3];
      const n = document.createElement('span'); n.className = 'n'; n.textContent = p[1] + (p[0] === myId ? ' (Ty)' : '') + ' – ' + (CARS[p[2]] ? CARS[p[2]].name : p[2]);
      const r = document.createElement('span'); r.className = p[4] ? 'ok' : 'no'; r.textContent = p[4] ? '✓ gotowy' : 'wybiera…';
      d.append(dot, n, r);
      pl.appendChild(d);
    }
  }

  // ------------------------------------------------------------ sterowanie
  addEventListener('keydown', e => {
    if (!joined) return;
    if (uiChat) {
      if (e.key === 'Enter') { const m = $('chatIn').value.trim(); if (m) send({ t: 'chat', m }); closeChat(); e.preventDefault(); }
      else if (e.key === 'Escape') closeChat();
      return;
    }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
    if (e.code === 'Escape') { toggleMenu(); return; }
    if (e.code === 'Enter') { e.preventDefault(); openChat(); return; }
    keys[e.code] = true;
    if (e.repeat) return;
    if (e.code === 'KeyC') { rotCam = !rotCam; $('rotCam').checked = rotCam; }
    if (e.code === 'KeyR') resetCar();
  });
  addEventListener('keyup', e => { keys[e.code] = false; });
  addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  canvas.addEventListener('mousedown', () => {
    if (actx && actx.state === 'suspended') actx.resume();
    if (!my && interpCache) {
      const ids = [...interpCache.keys()];
      if (ids.length) specId = ids[(ids.indexOf(specId) + 1) % ids.length];
    }
  });
  function openChat() { uiChat = true; for (const k in keys) keys[k] = false; $('chatbox').style.display = 'block'; $('chatIn').value = ''; setTimeout(() => $('chatIn').focus(), 0); }
  function closeChat() { uiChat = false; $('chatbox').style.display = 'none'; $('chatIn').blur(); }
  function toggleMenu() { uiMenu = !uiMenu; $('menu').style.display = uiMenu ? 'flex' : 'none'; }
  $('menuClose').onclick = toggleMenu;
  $('rotCam').onchange = () => { rotCam = $('rotCam').checked; };

  function resetCar() {
    if (!my || !race || !state || state.ph !== 'race') return;
    const t = now();
    if (t - lastReset < 3) return;
    lastReset = t;
    const loc = locate(race.track, my.x, my.y, my.idx);
    const p = pointAt(race.track, loc.s, 0);
    my.x = p.x; my.y = p.y; my.h = p.h; my.idx = p.i;
    my.vx = my.vy = my.spin = 0;
    my.ghostUntil = t + 2.5;
    stuckT = 0;
  }

  function readInput(dt) {
    const up = keys.KeyW || keys.ArrowUp, down = keys.KeyS || keys.ArrowDown;
    const left = keys.KeyA || keys.ArrowLeft, right = keys.KeyD || keys.ArrowRight;
    const target = (right ? 1 : 0) - (left ? 1 : 0);
    const rate = target === 0 ? 7 : (Math.sign(target) !== Math.sign(steerVal) ? 9 : 4.5);
    steerVal += clamp(target - steerVal, -rate * dt, rate * dt);
    if (uiChat || uiMenu) return [0, 0, steerVal, 0];
    return [up ? 1 : 0, down ? 1 : 0, steerVal, keys.Space ? 1 : 0];
  }

  // ------------------------------------------------------------ dźwięk
  let actx = null, master = null, noiseBuf = null, engine = null;
  function initAudio() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      master = actx.createGain(); master.connect(actx.destination);
      noiseBuf = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const o1 = actx.createOscillator(); o1.type = 'sawtooth';
      const o2 = actx.createOscillator(); o2.type = 'square';
      const f = actx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700;
      const g = actx.createGain(); g.gain.value = 0;
      const g2 = actx.createGain(); g2.gain.value = 0.35;
      o1.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(master);
      o1.start(); o2.start();
      const sq = actx.createBufferSource(); sq.buffer = noiseBuf; sq.loop = true;
      const sf = actx.createBiquadFilter(); sf.type = 'bandpass'; sf.frequency.value = 1900; sf.Q.value = 4;
      const sg = actx.createGain(); sg.gain.value = 0;
      sq.connect(sf).connect(sg).connect(master); sq.start();
      engine = { o1, o2, f, g, sg };
      updateVolume();
    } catch (e) { actx = null; }
  }
  function updateVolume() { if (master) master.gain.value = $('sound').checked ? $('vol').value / 100 * 0.8 : 0; }
  $('sound').addEventListener('change', updateVolume);
  $('vol').addEventListener('input', updateVolume);
  function out(pan) {
    if (actx.createStereoPanner) { const p = actx.createStereoPanner(); p.pan.value = pan; p.connect(master); return p; }
    return master;
  }
  function tone(freq, dur, vol, type = 'sine', freqEnd = null, pan = 0, delay = 0) {
    if (!actx || vol < 0.005) return;
    const t = actx.currentTime + delay;
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out(pan)); o.start(t); o.stop(t + dur + 0.05);
  }
  function noise(dur, vol, freq, pan = 0, type = 'lowpass', freqEnd = null) {
    if (!actx || vol < 0.005) return;
    const t = actx.currentTime;
    const src = actx.createBufferSource(); src.buffer = noiseBuf;
    const f = actx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    const g = actx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out(pan)); src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }
  function crashSound(power, pan) {
    noise(0.35 + power * 0.4, 0.25 + power * 0.6, 2500, pan, 'lowpass', 200);
    tone(110, 0.3, 0.3 * power, 'sine', 40, pan);
    if (power > 0.4) noise(0.6, 0.15 * power, 6000, pan, 'highpass');
  }
  function listener() {
    if (my) return { x: my.x, y: my.y };
    return { x: cam.x, y: cam.y };
  }
  function updateEngineSound(inp, dt) {
    if (!engine) return;
    const t = actx.currentTime;
    if (!my || !state || state.ph === 'lobby') {
      engine.g.gain.setTargetAtTime(0, t, 0.1); engine.sg.gain.setTargetAtTime(0, t, 0.1);
      return;
    }
    const spec = CARS[my.model];
    const speed = Math.hypot(my.vx, my.vy);
    const frac = clamp(speed / spec.top, 0, 1.1);
    const gears = [0, 0.2, 0.38, 0.56, 0.74, 0.9, 1.2];
    let g = 1;
    while (g < gears.length - 1 && frac > gears[g]) g++;
    const lo = gears[g - 1], hi = gears[g];
    let rpm = 0.3 + 0.7 * clamp((frac - lo) / (hi - lo), 0, 1);
    if (state.ph === 'countdown') rpm = 0.25 + 0.6 * inp[0];
    const base = spec.mass > 1.3 ? 45 : spec.top > 1000 ? 80 : 60;
    const freq = base + rpm * base * 2.6;
    engine.o1.frequency.setTargetAtTime(freq, t, 0.03);
    engine.o2.frequency.setTargetAtTime(freq * 0.5, t, 0.03);
    engine.f.frequency.setTargetAtTime(400 + rpm * 1400 + inp[0] * 500, t, 0.05);
    const broken = my.dmg[0] >= 100;
    engine.g.gain.setTargetAtTime((0.05 + inp[0] * 0.06) * (broken ? 0.5 + 0.5 * Math.random() : 1), t, 0.05);
    const screech = clamp((my.slip - 110) / 300, 0, 1) * (my.onTrack ? 1 : 0.2);
    engine.sg.gain.setTargetAtTime(screech * 0.14, t, 0.05);
  }

  // ------------------------------------------------------------ efekty
  function addSparks(x, y, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = 100 + Math.random() * 300;
      parts.push({ type: 'spark', x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: 0.2 + Math.random() * 0.3 });
    }
  }
  function addSmoke(x, y, dark, size = 1) {
    parts.push({ type: 'smoke', x, y, vx: (Math.random() - 0.5) * 20, vy: (Math.random() - 0.5) * 20, t: 0,
      life: 1 + Math.random() * 0.8, dark, size });
  }
  function carFx(id, x, y, h, vx, vy, dmg, model, dt, slipOverride, braking, hb) {
    const spec = CARS[model];
    const fx = Math.cos(h), fy = Math.sin(h);
    const speed = Math.hypot(vx, vy);
    let slip = slipOverride;
    if (slip === undefined) {
      const va = Math.atan2(vy, vx);
      slip = speed > 5 ? Math.abs(Math.sin(angDiff(h, va))) * speed : 0;
    }
    const rx = x - fx * spec.len * 0.32, ry = y - fy * spec.len * 0.32;
    const ox = -fy * spec.wid * 0.38, oy = fx * spec.wid * 0.38;
    const wl = [rx + ox, ry + oy], wr = [rx - ox, ry - oy];
    const prev = prevWheel.get(id);
    const marking = slip > 140 || (hb && speed > 120) || (braking && speed > 450);
    if (prev && marking && Math.hypot(wl[0] - prev[0][0], wl[1] - prev[0][1]) < 60) {
      const a = clamp((slip - 100) / 400, 0.12, 0.4);
      addSkid([prev[0][0], prev[0][1], wl[0], wl[1], a]);
      addSkid([prev[1][0], prev[1][1], wr[0], wr[1], a]);
      if (slip > 260 && Math.random() < dt * 20) addSmoke(rx, ry, false, 0.8);
    }
    prevWheel.set(id, [wl, wr]);
    const e = dmg[0];
    if (e > 45 && Math.random() < dt * (e / 100) * 18) {
      addSmoke(x + fx * spec.len * 0.4, y + fy * spec.len * 0.4, e > 80, e > 80 ? 1.3 : 1);
    }
  }

  // ------------------------------------------------------------ rysowanie samochodów
  function rr(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const c = v => clamp(v + amt, 0, 255);
    return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
  }

  function drawCarShape(g, model, color, o) {
    const s = CARS[model];
    const L = s.len, W = s.wid, hl = L / 2, hw = W / 2;
    g.fillStyle = 'rgba(0,0,0,0.35)';
    rr(g, -hl + 2, -hw + 3, L, W, 5); g.fill();
    g.fillStyle = '#111';
    const wl = model === 'formula' ? 9 : 8, ww = model === 'formula' ? 5 : 3.5;
    for (const [wx, side] of [[hl * 0.55, -1], [hl * 0.55, 1], [-hl * 0.55, -1], [-hl * 0.55, 1]]) {
      g.save();
      g.translate(wx, side * (hw - (model === 'formula' ? -1 : 1.5)));
      if (wx > 0) g.rotate(o.steer * 0.45);
      g.fillRect(-wl / 2, -ww / 2, wl, ww);
      g.restore();
    }
    const dark = shade(color, -60), light = shade(color, 45);
    if (model === 'formula') {
      g.fillStyle = '#1a1a1a'; g.fillRect(hl - 6, -hw - 2, 6, W + 4);
      g.fillRect(-hl, -hw - 1, 6, W + 2);
      g.fillStyle = color;
      rr(g, -hl + 4, -5, L - 9, 10, 4); g.fill();
      g.beginPath(); g.moveTo(hl - 4, -3); g.lineTo(hl + 2, 0); g.lineTo(hl - 4, 3); g.fill();
      g.fillStyle = dark; rr(g, -hl + 8, -7.5, 16, 15, 3); g.fill();
      g.fillStyle = '#222'; g.beginPath(); g.ellipse(0, 0, 5, 3.5, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#f5c518'; g.beginPath(); g.arc(-1, 0, 2.2, 0, Math.PI * 2); g.fill();
    } else {
      g.fillStyle = color;
      g.strokeStyle = dark; g.lineWidth = 1.2;
      rr(g, -hl, -hw, L, W, model === 'gt' ? 8 : model === 'truck' ? 3 : 6); g.fill(); g.stroke();
      if (model === 'truck') {
        g.fillStyle = dark; g.fillRect(-hl + 2, -hw + 2, L * 0.48, W - 4);
        g.strokeStyle = shade(color, -90); g.lineWidth = 1;
        for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(-hl + 2 + i * L * 0.12, -hw + 3); g.lineTo(-hl + 2 + i * L * 0.12, hw - 3); g.stroke(); }
        g.fillStyle = '#1c2530'; rr(g, 2, -hw + 3, 9, W - 6, 2); g.fill();
        g.fillStyle = light; rr(g, -4, -hw + 3, 6, W - 6, 2); g.fill();
      } else {
        const cabX = model === 'gt' ? -hl * 0.45 : model === 'muscle' ? -hl * 0.35 : -hl * 0.5;
        const cabL = model === 'gt' ? L * 0.42 : model === 'hatch' ? L * 0.6 : L * 0.5;
        g.fillStyle = '#1c2530'; rr(g, cabX, -hw + 2.5, cabL, W - 5, 4); g.fill();
        g.fillStyle = light; rr(g, cabX + cabL * 0.25, -hw + 3.5, cabL * 0.5, W - 7, 3); g.fill();
        if (model === 'muscle') { g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(-hl, -2.8, L, 2); g.fillRect(-hl, 0.8, L, 2); }
        if (model === 'rally') {
          g.fillStyle = 'rgba(255,255,255,0.8)'; g.fillRect(-hl + 4, -hw, 4, W);
          g.fillStyle = '#111'; g.fillRect(cabX + cabL * 0.4, -2, 5, 4);
        }
        if (model === 'gt') { g.fillStyle = '#111'; g.fillRect(-hl + 1, -hw + 1, 3, W - 2); }
      }
      g.fillStyle = '#fff8d0';
      g.fillRect(hl - 3, -hw + 2, 3, 4); g.fillRect(hl - 3, hw - 6, 3, 4);
      g.fillStyle = o.brake ? '#ff2020' : '#8b0000';
      g.fillRect(-hl, -hw + 2, 2.5, 4); g.fillRect(-hl, hw - 6, 2.5, 4);
      if (o.brake) {
        g.fillStyle = 'rgba(255,30,30,0.3)';
        g.beginPath(); g.arc(-hl - 3, -hw + 4, 6, 0, Math.PI * 2); g.arc(-hl - 3, hw - 4, 6, 0, Math.PI * 2); g.fill();
      }
    }
    const [de, ds, db] = o.dmg;
    if (de > 15) { g.fillStyle = `rgba(20,15,10,${clamp(de / 130, 0, 0.75)})`; rr(g, hl * 0.35, -hw, hl * 0.65, W, 4); g.fill(); }
    if (ds > 15) {
      g.fillStyle = `rgba(20,15,10,${clamp(ds / 150, 0, 0.6)})`;
      g.fillRect(-hl * 0.6, -hw, L * 0.6, 3); g.fillRect(-hl * 0.6, hw - 3, L * 0.6, 3);
    }
    if (db > 25) {
      g.strokeStyle = `rgba(0,0,0,${clamp(db / 140, 0, 0.6)})`; g.lineWidth = 1;
      g.beginPath(); g.moveTo(-hl + 3, -hw + 4); g.lineTo(-hl + 9, -1); g.lineTo(-hl + 5, hw - 4);
      g.moveTo(hl * 0.2, -hw + 1); g.lineTo(hl * 0.35, -3); g.stroke();
    }
    if (de >= 100 && Math.random() < 0.6) {
      g.fillStyle = Math.random() < 0.5 ? '#ff6d00' : '#ffd600';
      g.beginPath(); g.arc(hl * 0.6 + Math.random() * 4, (Math.random() - 0.5) * W * 0.6, 3 + Math.random() * 3, 0, Math.PI * 2); g.fill();
    }
  }

  // ------------------------------------------------------------ interpolacja
  function interp() {
    if (!snaps.length) return null;
    const t = now() - clockOffset - INTERP;
    let a = snaps[0], b = snaps[0];
    const last = snaps[snaps.length - 1];
    if (t >= last.time) a = b = last;
    else if (t > snaps[0].time) {
      for (let i = snaps.length - 2; i >= 0; i--) if (snaps[i].time <= t) { a = snaps[i]; b = snaps[i + 1]; break; }
    }
    while (snaps.length > 3 && snaps[1].time < t - 0.5) snaps.shift();
    const k = b.time > a.time ? clamp((t - a.time) / (b.time - a.time), 0, 1) : 0;
    const outMap = new Map();
    for (const cb of b.cars) {
      const ca = a.byId.get(cb[0]);
      let x = cb[1], y = cb[2], h = cb[3];
      if (ca && Math.hypot(ca[1] - cb[1], ca[2] - cb[2]) < 200) {
        x = lerp(ca[1], cb[1], k); y = lerp(ca[2], cb[2], k); h = ca[3] + angDiff(cb[3], ca[3]) * k;
      }
      outMap.set(cb[0], { id: cb[0], x, y, h, vx: cb[4], vy: cb[5], dmg: [cb[6], cb[7], cb[8]], fl: cb[9] });
    }
    return outMap;
  }

  // ------------------------------------------------------------ kafelki toru
  const TILE = 512;
  let tiles = new Map(), skidStore = new Map(), tileRes = 1.5, tileFrame = 0;

  function resetTiles() {
    tiles = new Map();
    skidStore = new Map();
    tileRes = clamp((window.devicePixelRatio || 1) * 1.2, 1, 2);
  }

  function subPath(tr, x0, y0, x1, y1, margin, filter) {
    const P = tr.P, n = tr.n;
    const inR = i => P[2 * i] > x0 - margin && P[2 * i] < x1 + margin && P[2 * i + 1] > y0 - margin &&
      P[2 * i + 1] < y1 + margin && (!filter || filter(i));
    let start = -1;
    for (let i = 0; i < n; i++) if (!inR(i)) { start = i; break; }
    if (start < 0) return { path: tr.path, any: true };
    const p = new Path2D();
    let run = false, any = false;
    for (let k = 0; k <= n; k++) {
      const i = (start + k) % n;
      if (inR(i)) {
        if (!run) { const pi = (i - 1 + n) % n; p.moveTo(P[2 * pi], P[2 * pi + 1]); run = true; any = true; }
        p.lineTo(P[2 * i], P[2 * i + 1]);
      } else if (run) { p.lineTo(P[2 * i], P[2 * i + 1]); run = false; }
    }
    return { path: p, any };
  }

  function renderTile(tr, tx, ty) {
    const th = THEMES[tr.theme];
    const cv = document.createElement('canvas');
    cv.width = cv.height = Math.ceil(TILE * tileRes);
    const g = cv.getContext('2d');
    g.scale(tileRes, tileRes);
    g.translate(-tx * TILE, -ty * TILE);
    const x0 = tx * TILE, y0 = ty * TILE, x1 = x0 + TILE, y1 = y0 + TILE;
    g.fillStyle = th.ground; g.fillRect(x0, y0, TILE, TILE);
    if (th.deco !== 'building') {
      g.fillStyle = th.ground2;
      for (let sy = Math.floor(y0 / 160) * 160; sy < y1; sy += 160) g.fillRect(x0, sy, TILE, 80);
    }
    const margin = tr.limit + tr.wall + 30;
    const { path, any } = subPath(tr, x0, y0, x1, y1, margin);
    if (any) {
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.strokeStyle = th.wall; g.lineWidth = 2 * (tr.limit + tr.wall); g.stroke(path);
      g.setLineDash([26, 26]); g.strokeStyle = th.wallDash[0]; g.stroke(path); g.setLineDash([]);
      g.strokeStyle = th.runoff; g.lineWidth = 2 * tr.limit; g.stroke(path);
      const kerb = subPath(tr, x0, y0, x1, y1, margin, i => tr.radius[i] < 650);
      if (kerb.any && kerb.path !== tr.path) {
        g.lineCap = 'butt';
        g.strokeStyle = '#d32f2f'; g.lineWidth = 2 * tr.halfW + 18; g.stroke(kerb.path);
        g.setLineDash([22, 22]); g.strokeStyle = '#f5f5f5'; g.stroke(kerb.path); g.setLineDash([]);
        g.lineCap = 'round';
      }
      g.strokeStyle = th.line; g.lineWidth = 2 * tr.halfW; g.stroke(path);
      g.strokeStyle = th.asphalt; g.lineWidth = 2 * tr.halfW - 8; g.stroke(path);
      if (tr.theme === 'city') {
        g.setLineDash([40, 50]); g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 3; g.stroke(path); g.setLineDash([]);
      }
      const h0 = Math.atan2(tr.ty[0], tr.tx[0]);
      g.save(); g.translate(tr.P[0], tr.P[1]); g.rotate(h0);
      const sq = 10, rows = Math.ceil(2 * tr.halfW / sq);
      for (let i = 0; i < rows; i++) for (let j = 0; j < 2; j++) {
        g.fillStyle = (i + j) % 2 ? '#111' : '#fff';
        g.fillRect(-sq + j * sq, -tr.halfW + i * sq, sq, sq);
      }
      g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 2;
      for (let i = 0; i < 12; i++) {
        const p = pointAt(tr, tr.L - (90 + i * 58), (i % 2 === 0 ? -1 : 1) * tr.halfW * 0.42);
        g.save(); g.translate(p.x, p.y); g.rotate(p.h);
        g.beginPath(); g.moveTo(26, -14); g.lineTo(30, -14); g.lineTo(30, 14); g.lineTo(26, 14); g.stroke();
        g.restore();
      }
    }
    for (const d of tr.deco) {
      const m = d.r * 1.3 + 12;
      if (d.x < x0 - m || d.x > x1 + m || d.y < y0 - m || d.y > y1 + m) continue;
      if (th.deco === 'building') {
        g.save(); g.translate(d.x, d.y); g.rotate(Math.round(d.a / (Math.PI / 2)) * Math.PI / 2);
        g.fillStyle = 'rgba(0,0,0,0.4)'; g.fillRect(-d.r + 8, -d.r * 0.7 + 8, d.r * 2, d.r * 1.4);
        const c = 60 + d.v * 50 | 0;
        g.fillStyle = `rgb(${c},${c + 4},${c + 12})`; g.fillRect(-d.r, -d.r * 0.7, d.r * 2, d.r * 1.4);
        g.fillStyle = 'rgba(255,220,120,0.55)';
        for (let i = -2; i <= 2; i++) for (let j = -1; j <= 1; j++) if ((i * 7 + j * 3 + (d.v * 10 | 0)) % 3 === 0) g.fillRect(i * d.r * 0.35 - 4, j * d.r * 0.4 - 3, 8, 6);
        g.restore();
      } else {
        g.fillStyle = 'rgba(0,0,0,0.3)';
        g.beginPath(); g.arc(d.x + 8, d.y + 8, d.r, 0, Math.PI * 2); g.fill();
        const pine = th.deco === 'pine';
        g.fillStyle = pine ? `rgb(${20 + d.v * 20 | 0},${70 + d.v * 30 | 0},${30 + d.v * 15 | 0})` : `rgb(${40 + d.v * 30 | 0},${100 + d.v * 40 | 0},${35 + d.v * 20 | 0})`;
        g.beginPath(); g.arc(d.x, d.y, d.r, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.08)';
        g.beginPath(); g.arc(d.x - d.r * 0.3, d.y - d.r * 0.3, d.r * 0.55, 0, Math.PI * 2); g.fill();
      }
    }
    const tile = { cv, g, used: tileFrame };
    for (const sk of skidStore.get(tx + ',' + ty) || []) drawSkid(g, sk);
    return tile;
  }

  function drawSkid(g, sk) {
    g.strokeStyle = `rgba(20,20,20,${sk[4]})`;
    g.lineWidth = 3.5; g.lineCap = 'round';
    g.beginPath(); g.moveTo(sk[0], sk[1]); g.lineTo(sk[2], sk[3]); g.stroke();
  }

  function addSkid(sk) {
    const tx0 = Math.floor((Math.min(sk[0], sk[2]) - 3) / TILE), tx1 = Math.floor((Math.max(sk[0], sk[2]) + 3) / TILE);
    const ty0 = Math.floor((Math.min(sk[1], sk[3]) - 3) / TILE), ty1 = Math.floor((Math.max(sk[1], sk[3]) + 3) / TILE);
    for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
      const key = tx + ',' + ty;
      let list = skidStore.get(key);
      if (!list) { list = []; skidStore.set(key, list); }
      if (list.length < 3000) list.push(sk);
      const tile = tiles.get(key);
      if (tile) drawSkid(tile.g, sk);
    }
  }

  function drawTiles(tr, R) {
    tileFrame++;
    let built = 0;
    const tx0 = Math.floor((cam.x - R) / TILE), tx1 = Math.floor((cam.x + R) / TILE);
    const ty0 = Math.floor((cam.y - R) / TILE), ty1 = Math.floor((cam.y + R) / TILE);
    for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
      const key = tx + ',' + ty;
      let tile = tiles.get(key);
      if (!tile) {
        if (built >= 3) continue;
        tile = renderTile(tr, tx, ty);
        tiles.set(key, tile);
        built++;
      }
      tile.used = tileFrame;
      ctx.drawImage(tile.cv, tx * TILE, ty * TILE, TILE, TILE);
    }
    if (tiles.size > 60) {
      const old = [...tiles.entries()].filter(([, v]) => v.used < tileFrame).sort((a, b) => a[1].used - b[1].used);
      for (let i = 0; i < old.length && tiles.size > 48; i++) tiles.delete(old[i][0]);
    }
  }

  // ------------------------------------------------------------ pętla
  function physics(dt, inp) {
    if (!my || !race || !state) return;
    const spec = CARS[my.model];
    const ph = state.ph;
    if (ph === 'countdown') { my.vx = my.vy = 0; return; }
    if (ph !== 'race' && ph !== 'results') return;
    acc += dt;
    const step = 1 / 60;
    let maxImpact = 0;
    while (acc >= step) {
      acc -= step;
      const imp = carStep(my, spec, inp, race.track, step);
      if (imp > maxImpact) maxImpact = imp;
    }
    if (maxImpact > 60) {
      addSparks(my.wallX, my.wallY, Math.min(25, maxImpact / 12));
      crashSound(Math.min(1, maxImpact / 400), 0);
      cam.shake = Math.max(cam.shake, Math.min(16, maxImpact / 30));
      if (maxImpact > 90) send({ t: 'fx', x: +my.wallX.toFixed(1), y: +my.wallY.toFixed(1), p: Math.round(maxImpact) });
    }
    const speed = Math.hypot(my.vx, my.vy);
    const loc = locate(race.track, my.x, my.y, my.idx);
    const along = my.vx * loc.tx + my.vy * loc.ty;
    wrongWay = (along < -80 && ph === 'race') ? wrongWay + dt : 0;
    stuckT = (speed < 25 && ph === 'race') ? stuckT + dt : 0;
  }

  function sendState(inp) {
    if (!my || !race || !state || (state.ph !== 'race' && state.ph !== 'results')) return;
    const t = performance.now();
    if (t - lastSend < 15) return;
    lastSend = t;
    const fl = (inp[1] ? 1 : 0) | (now() < my.ghostUntil ? 2 : 0) | (inp[3] ? 8 : 0) | (inp[0] ? 16 : 0);
    send({ t: 'st', rid: race.rid, x: +my.x.toFixed(1), y: +my.y.toFixed(1), h: +my.h.toFixed(4),
      vx: +my.vx.toFixed(1), vy: +my.vy.toFixed(1), dm: my.dmg.map(v => +v.toFixed(1)), fl });
  }

  let countdownBeeps = -1;
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = innerWidth, h = innerHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    return { W: w, H: h, dpr };
  }

  function frame() {
    requestAnimationFrame(frame);
    const tNow = performance.now();
    const dt = Math.min(0.05, (tNow - lastFrame) / 1000);
    lastFrame = tNow;
    const t = tNow / 1000;
    const { W, H, dpr } = resize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, W, H);
    if (!state || !race || state.ph === 'lobby') { updateEngineSound([0, 0, 0, 0], dt); return; }
    const tr = race.track;
    const th = THEMES[tr.theme];
    const inp = readInput(dt);
    physics(dt, inp);
    sendState(inp);
    updateEngineSound(inp, dt);
    const ip = interp() || new Map();
    interpCache = ip;

    if (state.ph === 'countdown') {
      const n = Math.ceil(state.pt - 1);
      if (n !== countdownBeeps && n >= 0 && n <= 3) { countdownBeeps = n; if (n > 0) tone(660, 0.18, 0.15, 'square'); }
    }

    // kamera
    let target = my;
    if (!target) {
      if (specId === null || !ip.has(specId)) {
        const lead = state.rk && state.rk[0];
        specId = lead ? lead[0] : null;
      }
      target = specId !== null ? ip.get(specId) : null;
    }
    const tx = target ? target.x : (tr.bbox[0] + tr.bbox[2]) / 2, ty = target ? target.y : (tr.bbox[1] + tr.bbox[3]) / 2;
    const tvx = target ? target.vx : 0, tvy = target ? target.vy : 0;
    const speed = Math.hypot(tvx, tvy);
    const s = Math.min(W, H) / 820 * (1 - 0.3 * clamp(speed / 1000, 0, 1));
    const k = Math.min(1, dt * 6);
    cam.x += (tx + tvx * 0.3 - cam.x) * Math.min(1, dt * 10);
    cam.y += (ty + tvy * 0.3 - cam.y) * Math.min(1, dt * 10);
    cam.s += (s - cam.s) * k;
    const wantA = rotCam && target ? -target.h - Math.PI / 2 : 0;
    cam.a += angDiff(wantA, cam.a) * Math.min(1, dt * 5);
    cam.shake *= Math.exp(-dt * 8);
    const shx = (Math.random() - 0.5) * cam.shake, shy = (Math.random() - 0.5) * cam.shake;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.translate(W / 2 + shx, H / 2 + (rotCam ? H * 0.18 : 0) + shy);
    ctx.rotate(cam.a);
    ctx.scale(cam.s, cam.s);
    ctx.translate(-cam.x, -cam.y);

    // świat (tor z kafelków w pamięci podręcznej)
    const R = Math.hypot(W, H) / 2 / cam.s + 60;
    ctx.fillStyle = th.ground;
    ctx.fillRect(cam.x - R, cam.y - R, R * 2, R * 2);
    drawTiles(tr, R);

    // samochody
    const myRk = my && state.rkById ? state.rkById.get(my.id) : null;
    for (const c of ip.values()) {
      if (my && c.id === my.id) continue;
      const info = race.info.get(c.id);
      if (!info) continue;
      carFx(c.id, c.x, c.y, c.h, c.vx, c.vy, c.dmg, info.model, dt, undefined, c.fl & 1, c.fl & 8);
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(c.h);
      if (c.fl & 2) ctx.globalAlpha = 0.45;
      drawCarShape(ctx, info.model, info.color, { dmg: c.dmg, brake: c.fl & 1, steer: 0 });
      ctx.restore();
      const rk = state.rkById && state.rkById.get(c.id);
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(-cam.a);
      ctx.font = `600 ${12 / Math.max(0.6, cam.s)}px Segoe UI, sans-serif`;
      ctx.textAlign = 'center';
      const label = (rk ? `P${rk[1]} ` : '') + info.name;
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillText(label, 1, -30 + 1);
      ctx.fillStyle = info.human ? '#fff' : '#ddd'; ctx.fillText(label, 0, -30);
      ctx.restore();
    }
    if (my) {
      carFx(my.id, my.x, my.y, my.h, my.vx, my.vy, my.dmg, my.model, dt, my.slip, inp[1], inp[3]);
      ctx.save(); ctx.translate(my.x, my.y); ctx.rotate(my.h);
      if (now() < my.ghostUntil) ctx.globalAlpha = 0.5 + 0.2 * Math.sin(t * 20);
      drawCarShape(ctx, my.model, my.color, { dmg: my.dmg, brake: inp[1] && Math.hypot(my.vx, my.vy) > 10, steer: inp[2] });
      ctx.restore();
    }

    // cząsteczki
    parts = parts.filter(p => (p.t += dt) < p.life);
    for (const p of parts) {
      p.x += p.vx * dt; p.y += p.vy * dt;
      const life = p.t / p.life;
      if (p.type === 'spark') {
        p.vx *= Math.exp(-4 * dt); p.vy *= Math.exp(-4 * dt);
        ctx.strokeStyle = `rgba(255,${200 - life * 120 | 0},60,${1 - life})`; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03); ctx.stroke();
      } else {
        const r = (8 + life * 26) * p.size;
        ctx.fillStyle = p.dark ? `rgba(30,30,30,${0.5 * (1 - life)})` : `rgba(220,220,220,${0.35 * (1 - life)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      }
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const u = clamp(Math.min(W / 1366, H / 768), 0.5, 1.6);
    ctx.setTransform(dpr * u, 0, 0, dpr * u, 0, 0);
    drawHUD(W / u, H / u, t, ip, myRk, target);
  }

  // ------------------------------------------------------------ HUD
  function textOut(txt, x, y, color, font, align = 'left') {
    ctx.font = font; ctx.textAlign = align;
    ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillText(txt, x + 1.5, y + 1.5);
    ctx.fillStyle = color; ctx.fillText(txt, x, y);
  }
  function box(x, y, w, h, a = 0.55) {
    ctx.fillStyle = `rgba(0,0,0,${a})`;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 8); else ctx.rect(x, y, w, h);
    ctx.fill();
  }

  function drawHUD(W, H, t, ip, myRk, target) {
    const tr = race.track;
    const ph = state.ph;
    const total = state.rk ? state.rk.length : 0;
    // pozycja i czasy
    if (myRk) {
      box(14, 14, 230, 150);
      textOut(String(myRk[1]), 30, 74, '#fff', 'italic 800 56px Segoe UI, sans-serif');
      ctx.font = 'italic 800 56px Segoe UI, sans-serif';
      const pw = ctx.measureText(String(myRk[1])).width;
      textOut('/' + total, 34 + pw, 74, '#aaa', 'italic 700 22px Segoe UI, sans-serif');
      const lap = Math.min(race.laps, myRk[2] + 1);
      textOut(myRk[6] ? 'UKOŃCZONO' : `OKR. ${lap}/${race.laps}`, 140, 50, '#ff8a3d', '700 16px Segoe UI, sans-serif');
      textOut(fmt(myRk[6] || state.rt || 0), 140, 72, '#fff', '600 15px Segoe UI, sans-serif');
      textOut('Okrążenie', 30, 102, '#999', '12px Segoe UI, sans-serif');
      textOut(myRk[6] ? '–' : fmt(myRk[3]), 120, 102, '#fff', '600 13px Segoe UI, sans-serif');
      textOut('Ostatnie', 30, 122, '#999', '12px Segoe UI, sans-serif');
      textOut(fmt(myRk[4]), 120, 122, '#fff', '600 13px Segoe UI, sans-serif');
      textOut('Najlepsze', 30, 142, '#999', '12px Segoe UI, sans-serif');
      textOut(fmt(myRk[5]), 120, 142, '#b388ff', '600 13px Segoe UI, sans-serif');
    } else {
      box(14, 14, 320, 54);
      const sp = target && race.info.get(target.id);
      textOut('Obserwujesz' + (sp ? `: ${sp.name}` : ''), 28, 38, '#fff', '600 15px Segoe UI, sans-serif');
      textOut('Dołączysz w następnym wyścigu • kliknij, by zmienić auto', 28, 58, '#aaa', '12px Segoe UI, sans-serif');
    }

    // minimapa
    const mmW = 220, mmH = 160;
    const [x0, y0, x1, y1] = tr.bbox;
    const sc = Math.min((mmW - 20) / (x1 - x0), (mmH - 20) / (y1 - y0));
    const mx = W - mmW - 14, my0 = 14;
    box(mx, my0, mmW, mmH);
    ctx.save();
    ctx.translate(mx + mmW / 2 - (x0 + x1) / 2 * sc, my0 + mmH / 2 - (y0 + y1) / 2 * sc);
    ctx.scale(sc, sc);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 7 / sc; ctx.lineJoin = 'round'; ctx.stroke(tr.path);
    ctx.fillStyle = '#fff'; ctx.fillRect(tr.P[0] - 3 / sc, tr.P[1] - 8 / sc, 6 / sc, 16 / sc);
    for (const c of ip.values()) {
      if (my && c.id === my.id) continue;
      const info = race.info.get(c.id);
      ctx.fillStyle = info ? info.color : '#888';
      ctx.beginPath(); ctx.arc(c.x, c.y, 5 / sc, 0, Math.PI * 2); ctx.fill();
    }
    if (my) {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2 / sc;
      ctx.beginPath(); ctx.arc(my.x, my.y, 7 / sc, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.restore();

    // klasyfikacja
    if (state.rk) {
      let y = my0 + mmH + 12;
      for (const r of state.rk) {
        const info = race.info.get(r[0]);
        if (!info) continue;
        const mine = my && r[0] === my.id;
        box(W - 234, y, 220, 22, mine ? 0.8 : 0.45);
        textOut(String(r[1]), W - 222, y + 16, mine ? '#ff8a3d' : '#ccc', '700 13px Segoe UI, sans-serif');
        ctx.fillStyle = info.color; ctx.fillRect(W - 200, y + 6, 4, 11);
        textOut(info.name.slice(0, 14), W - 190, y + 16, mine ? '#fff' : '#ddd', '600 13px Segoe UI, sans-serif');
        const gap = r[6] ? '🏁' : r[1] === 1 ? `Okr. ${Math.min(race.laps, r[2] + 1)}` : r[7] !== null ? `+${r[7].toFixed(1)}` : '';
        textOut(gap, W - 22, y + 16, '#aaa', '12px Segoe UI, sans-serif', 'right');
        y += 24;
      }
    }

    // prędkościomierz
    if (my) {
      const spec = CARS[my.model];
      const speed = Math.hypot(my.vx, my.vy);
      const kmh = Math.round(speed * KMH);
      const cx = W - 110, cy = H - 100, r = 80;
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.beginPath(); ctx.arc(cx, cy, r + 10, 0, Math.PI * 2); ctx.fill();
      const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, maxK = Math.ceil(spec.top * KMH / 50) * 50;
      ctx.lineWidth = 6; ctx.strokeStyle = '#333';
      ctx.beginPath(); ctx.arc(cx, cy, r - 6, a0, a1); ctx.stroke();
      const frac = clamp(kmh / maxK, 0, 1);
      ctx.strokeStyle = frac > 0.85 ? '#ff5a36' : '#ff8a3d';
      ctx.beginPath(); ctx.arc(cx, cy, r - 6, a0, a0 + (a1 - a0) * frac); ctx.stroke();
      ctx.fillStyle = '#aaa'; ctx.font = '10px Segoe UI, sans-serif'; ctx.textAlign = 'center';
      for (let v = 0; v <= maxK; v += 50) {
        const a = a0 + (a1 - a0) * v / maxK;
        ctx.fillText(String(v), cx + Math.cos(a) * (r - 22), cy + Math.sin(a) * (r - 22) + 3);
      }
      textOut(String(kmh), cx, cy + 12, '#fff', 'italic 800 34px Segoe UI, sans-serif', 'center');
      textOut('km/h', cx, cy + 30, '#aaa', '12px Segoe UI, sans-serif', 'center');

      // uszkodzenia
      const dx = 14, dy = H - 190;
      box(dx, dy, 200, 176);
      textOut('USZKODZENIA', dx + 14, dy + 22, '#aaa', '700 12px Segoe UI, sans-serif');
      const col = v => v < 25 ? '#4caf50' : v < 55 ? '#fdd835' : v < 85 ? '#fb8c00' : '#e53935';
      const [de, ds, db] = my.dmg;
      const ox = dx + 30, oy = dy + 36;
      ctx.fillStyle = col(de); rr(ctx, ox, oy, 40, 36, 8); ctx.fill();
      ctx.fillStyle = col(ds); ctx.fillRect(ox - 6, oy + 40, 8, 50); ctx.fillRect(ox + 38, oy + 40, 8, 50);
      ctx.fillStyle = col(db); rr(ctx, ox + 4, oy + 40, 32, 50, 4); ctx.fill();
      ctx.fillStyle = col(db); rr(ctx, ox, oy + 94, 40, 30, 8); ctx.fill();
      const lines = [['Silnik', de], ['Zawieszenie', ds], ['Karoseria', db]];
      lines.forEach(([n, v], i) => {
        textOut(n, dx + 92, dy + 56 + i * 40, '#ddd', '600 13px Segoe UI, sans-serif');
        textOut(Math.round(v) + '%', dx + 92, dy + 74 + i * 40, col(v), '700 14px Segoe UI, sans-serif');
      });
      if (de >= 100) textOut('SILNIK ZNISZCZONY!', dx + 100, dy - 10, '#ff5252', '800 14px Segoe UI, sans-serif', 'center');
      else if (ds > 60) textOut('Auto ściąga na bok', dx + 100, dy - 10, '#ffb74d', '700 13px Segoe UI, sans-serif', 'center');
    }

    // czat
    let cy2 = H - 230;
    for (let i = chatLog.length - 1; i >= 0; i--) {
      if (t - chatLog[i].t > 12 && !uiChat) continue;
      textOut(chatLog[i].text, 230, cy2, chatLog[i].c, '600 14px Segoe UI, sans-serif');
      cy2 -= 20;
    }

    // światła startowe
    if (ph === 'countdown') {
      const lit = clamp(Math.floor((4 - state.pt) / 0.75) + 1, 0, 5);
      box(W / 2 - 150, 60, 300, 76, 0.8);
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = i < lit ? '#ff1a1a' : '#330000';
        ctx.beginPath(); ctx.arc(W / 2 - 112 + i * 56, 98, 20, 0, Math.PI * 2); ctx.fill();
      }
      textOut('Przygotuj się…', W / 2, 170, '#fff', '700 20px Segoe UI, sans-serif', 'center');
    } else if (ph === 'race' && state.rt < 1.2) {
      box(W / 2 - 150, 60, 300, 76, 0.8);
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = '#1aff4a';
        ctx.beginPath(); ctx.arc(W / 2 - 112 + i * 56, 98, 20, 0, Math.PI * 2); ctx.fill();
      }
      textOut('START!', W / 2, 180, '#1aff4a', 'italic 900 42px Segoe UI, sans-serif', 'center');
    }

    const msg = msgs[0];
    if (msg && t < msg.until && msg.text) {
      ctx.globalAlpha = clamp((msg.until - t) / 0.4, 0, 1);
      textOut(msg.text, W / 2, H * 0.3, msg.color, 'italic 900 40px Segoe UI, sans-serif', 'center');
      if (msg.sub) textOut(msg.sub, W / 2, H * 0.3 + 32, '#ddd', '600 18px Segoe UI, sans-serif', 'center');
      ctx.globalAlpha = 1;
    }
    if (wrongWay > 1) textOut('⚠ ZŁY KIERUNEK', W / 2, H * 0.42, Math.sin(t * 8) > 0 ? '#ff5252' : '#fff', 'italic 900 34px Segoe UI, sans-serif', 'center');
    if (stuckT > 2.5 || (my && !my.onTrack && Math.hypot(my.vx, my.vy) < 60 && ph === 'race')) {
      textOut('Wciśnij R, aby wrócić na tor', W / 2, H * 0.5, '#ffeb3b', '700 18px Segoe UI, sans-serif', 'center');
    }
    if (my && myRk && myRk[6] && ph === 'race') {
      textOut(`Ukończyłeś na miejscu ${myRk[1]} – czekamy na resztę stawki`, W / 2, H - 30, '#fff', '600 15px Segoe UI, sans-serif', 'center');
    }
    if (disconnected) {
      box(W / 2 - 280, H / 2 - 30, 560, 60, 0.85);
      textOut('⚠ Utracono połączenie z serwerem – odśwież stronę (F5)', W / 2, H / 2 + 6, '#ff7b72', '600 18px Segoe UI, sans-serif', 'center');
    }
  }

  requestAnimationFrame(frame);
})();
