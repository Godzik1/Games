'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const canvas = $('c');
  const ctx = canvas.getContext('2d');
  const fog = document.createElement('canvas');
  const fctx = fog.getContext('2d');

  const TEAM_COL = ['#e0a542', '#4f8fe6'];
  const TEAM_DARK = ['#7a5420', '#1d4685'];
  const TEAM_HEAD = ['#4a3420', '#1a2f52'];
  const TEAM_NAME = ['Terroryści', 'Antyterroryści'];
  const W_LEN = { knife: 12, glock: 14, usp: 17, p250: 14, deagle: 16, nova: 22, mp5: 19, ak47: 25, m4a1: 25, ssg08: 28, awp: 31,
    he: 7, flash: 7, smoke: 7, molotov: 8, c4: 9 };
  const NADE_COL = { he: '#3d6b35', flash: '#e8e8e8', smoke: '#8d8d8d', molotov: '#b33a1f' };
  const NADE_SHORT = { he: 'HE', flash: 'Flash', smoke: 'Dym', molotov: 'Mołotow' };
  const PISTOL_TEAM = { glock: 'T', usp: 'CT' };
  const BUY_COLS = [
    ['Pistolety', ['glock', 'usp', 'p250', 'deagle']],
    ['Strzelby / PM', ['nova', 'mp5']],
    ['Karabiny', ['ak47', 'm4a1', 'ssg08', 'awp']],
    ['Sprzęt', ['vest', 'kit']],
    ['Granaty', ['he', 'flash', 'smoke', 'molotov']],
  ];
  const REASONS = {
    'T:elim': 'Wszyscy antyterroryści zginęli', 'CT:elim': 'Wszyscy terroryści zginęli',
    'T:bomb': 'Cel zniszczony – bomba wybuchła', 'CT:defuse': 'Bomba rozbrojona',
    'CT:time': 'Skończył się czas – cel obroniony',
  };
  const INTERP = 0.06;

  let ws = null, myId = null, joined = false, disconnected = false;
  let MAP = null, SOLIDS = null, TILE = 32, MW = 0, MH = 0;
  let WEAP = {}, NADES = {}, NADE_ORDER = [], EQUIP = {}, C = {};
  let R = 12;
  let mapCanvas = null, radarCanvas = null;
  let snaps = [], clockOffset = null, last = null, me = null;
  let roster = new Map();
  const L = { x: 0, y: 0, vx: 0, vy: 0, a: 0, sp: -1 };
  const keys = {};
  const mouse = { x: innerWidth / 2, y: innerHeight / 2, down: false };
  let fireSeq = 0, lastSend = 0;
  let uiBuy = false, uiMenu = false, uiChat = false, uiBoard = false;
  let specId = null;
  const cam = { x: 0, y: 0, s: 1, ox: 0, oy: 0, shake: 0 };
  let tracers = [], parts = [], decals = [], feed = [], chatLog = [], centerMsg = null;
  let hitMark = 0, dmgInd = [];
  let flashEnd = 0, flashDur = 1;
  let lastBeep = 0, prevMoney = null, moneyFlash = 0, moneyDelta = 0;
  const footTrack = new Map();
  let lastFrame = performance.now();
  let interpCache = null;

  const now = () => performance.now() / 1000;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function angDiff(a, b) {
    let d = (a - b) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  const lerpAngle = (a, b, t) => a + angDiff(b, a) * t;
  const myTeam = () => (me && me.team === 'T') ? 0 : (me && me.team === 'CT') ? 1 : -1;
  const pname = id => (roster.get(id) || { name: '???' }).name;
  const pteam = id => (roster.get(id) || { team: -1 }).team;
  const wname = w => (WEAP[w] && WEAP[w].name) || NADE_SHORT[w] || (w === 'c4' ? 'Bomba' : w);

  // ------------------------------------------------------------ dołączanie
  const nameInput = $('name'), joinBtn = $('joinBtn'), joinErr = $('joinErr');
  nameInput.value = localStorage.getItem('cs2d_name') || '';
  joinBtn.addEventListener('click', join);
  nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') join(); });

  function join() {
    const name = nameInput.value.trim().slice(0, 16) || 'Gracz';
    localStorage.setItem('cs2d_name', name);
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
    if (m.t === 'welcome') {
      myId = m.id; MAP = m.map; TILE = MAP.tile; WEAP = m.weapons; NADES = m.nades; NADE_ORDER = m.nadeOrder;
      EQUIP = m.equip; C = m.c; R = C.R;
      buildMap();
      renderUrls(m.urls);
      joined = true;
      $('join').style.display = 'none';
    } else if (m.t === 's') {
      onState(m);
    } else if (m.t === 'full') {
      joinErr.textContent = 'Serwer jest pełny.';
    }
  }

  function renderUrls(urls) {
    const el = $('urls');
    el.innerHTML = '';
    for (const u of urls || []) {
      const d = document.createElement('div');
      const a = document.createElement('a');
      a.href = u; a.textContent = u; a.target = '_blank';
      d.appendChild(a); el.appendChild(d);
    }
  }

  // ------------------------------------------------------------ mapa i kolizje
  function solidT(tx, ty) { return tx < 0 || ty < 0 || tx >= MW || ty >= MH || SOLIDS[ty * MW + tx] === 1; }
  function tileChar(x, y) {
    const tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
    return (tx < 0 || ty < 0 || tx >= MW || ty >= MH) ? '#' : MAP.rows[ty][tx];
  }

  function rayDist(x, y, dx, dy, maxd) {
    let tx = Math.floor(x / TILE), ty = Math.floor(y / TILE);
    if (solidT(tx, ty)) return 0;
    let sx, tmx, ddx, sy, tmy, ddy;
    if (dx > 0) { sx = 1; tmx = ((tx + 1) * TILE - x) / dx; ddx = TILE / dx; }
    else if (dx < 0) { sx = -1; tmx = (tx * TILE - x) / dx; ddx = -TILE / dx; }
    else { sx = 0; tmx = Infinity; ddx = Infinity; }
    if (dy > 0) { sy = 1; tmy = ((ty + 1) * TILE - y) / dy; ddy = TILE / dy; }
    else if (dy < 0) { sy = -1; tmy = (ty * TILE - y) / dy; ddy = -TILE / dy; }
    else { sy = 0; tmy = Infinity; ddy = Infinity; }
    for (;;) {
      let t;
      if (tmx < tmy) { t = tmx; tx += sx; tmx += ddx; } else { t = tmy; ty += sy; tmy += ddy; }
      if (t >= maxd) return maxd;
      if (solidT(tx, ty)) return t;
    }
  }

  function pushOut(x, y, r) {
    for (let it = 0; it < 3; it++) {
      let moved = false;
      for (let ty = Math.floor((y - r) / TILE); ty <= Math.floor((y + r) / TILE); ty++) {
        for (let tx = Math.floor((x - r) / TILE); tx <= Math.floor((x + r) / TILE); tx++) {
          if (!solidT(tx, ty)) continue;
          const x0 = tx * TILE, y0 = ty * TILE, x1 = x0 + TILE, y1 = y0 + TILE;
          const cx = clamp(x, x0, x1), cy = clamp(y, y0, y1);
          const dx = x - cx, dy = y - cy, d2 = dx * dx + dy * dy;
          if (d2 >= r * r) continue;
          if (d2 > 1e-9) {
            const d = Math.sqrt(d2), k = (r - d) / d;
            x += dx * k; y += dy * k;
          } else {
            const opts = [[x - x0 + r, -1, 0], [x1 - x + r, 1, 0], [y - y0 + r, 0, -1], [y1 - y + r, 0, 1]];
            opts.sort((a, b) => a[0] - b[0]);
            x += opts[0][1] * opts[0][0]; y += opts[0][2] * opts[0][0];
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
    return [x, y];
  }

  function moveCircle(x, y, dx, dy, r) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 6));
    for (let i = 0; i < n; i++) [x, y] = pushOut(x + dx / n, y + dy / n, r);
    return [x, y];
  }

  function mulberry(seed) {
    return () => {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function buildMap() {
    MW = MAP.w; MH = MAP.h;
    SOLIDS = new Uint8Array(MW * MH);
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const ch = MAP.rows[y][x];
      SOLIDS[y * MW + x] = (ch === '#' || ch === 'x') ? 1 : 0;
    }
    mapCanvas = document.createElement('canvas');
    mapCanvas.width = MW * TILE; mapCanvas.height = MH * TILE;
    const g = mapCanvas.getContext('2d');
    const rnd = mulberry(1234);
    const FLOOR = { '.': [201, 181, 140], T: [207, 175, 128], C: [178, 180, 166], a: [200, 168, 130], b: [200, 168, 130] };
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const ch = MAP.rows[y][x];
      if (SOLIDS[y * MW + x]) continue;
      const c = FLOOR[ch] || FLOOR['.'];
      const v = (rnd() - 0.5) * 14;
      g.fillStyle = `rgb(${c[0] + v | 0},${c[1] + v | 0},${c[2] + v | 0})`;
      g.fillRect(x * TILE, y * TILE, TILE, TILE);
      for (let i = 0; i < 3; i++) {
        g.fillStyle = `rgba(90,70,40,${0.05 + rnd() * 0.07})`;
        g.fillRect(x * TILE + rnd() * TILE, y * TILE + rnd() * TILE, 2 + rnd() * 3, 2 + rnd() * 3);
      }
      g.strokeStyle = 'rgba(0,0,0,0.05)';
      g.strokeRect(x * TILE + 0.5, y * TILE + 0.5, TILE - 1, TILE - 1);
    }
    for (const site of ['a', 'b']) {
      let sx = 0, sy = 0, n = 0, x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
        if (MAP.rows[y][x] === site) { sx += x; sy += y; n++; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      }
      if (!n) continue;
      g.save();
      g.setLineDash([10, 8]);
      g.strokeStyle = 'rgba(170,40,30,0.55)';
      g.lineWidth = 3;
      g.strokeRect(x0 * TILE + 4, y0 * TILE + 4, (x1 - x0 + 1) * TILE - 8, (y1 - y0 + 1) * TILE - 8);
      g.restore();
      g.fillStyle = 'rgba(170,40,30,0.28)';
      g.font = 'bold 150px Segoe UI, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(site.toUpperCase(), (sx / n + 0.5) * TILE, (sy / n + 0.5) * TILE);
    }
    g.fillStyle = 'rgba(0,0,0,0.22)';
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      if (SOLIDS[y * MW + x]) g.fillRect(x * TILE + 7, y * TILE + 7, TILE, TILE);
    }
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      if (!SOLIDS[y * MW + x]) continue;
      const px = x * TILE, py = y * TILE;
      if (MAP.rows[y][x] === 'x') {
        g.fillStyle = '#9c6b35'; g.fillRect(px + 1, py + 1, TILE - 2, TILE - 2);
        g.strokeStyle = '#6a451e'; g.lineWidth = 3; g.strokeRect(px + 3, py + 3, TILE - 6, TILE - 6);
        g.lineWidth = 2;
        g.beginPath(); g.moveTo(px + 4, py + 4); g.lineTo(px + TILE - 4, py + TILE - 4);
        g.moveTo(px + TILE - 4, py + 4); g.lineTo(px + 4, py + TILE - 4); g.stroke();
        g.fillStyle = 'rgba(255,230,180,0.18)'; g.fillRect(px + 1, py + 1, TILE - 2, 3);
        continue;
      }
      const inner = [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => solidT(x + dx, y + dy) && MAP.rows[y + dy] && MAP.rows[y + dy][x + dx] !== 'x');
      g.fillStyle = inner ? '#3d352d' : '#6a5c4c';
      g.fillRect(px, py, TILE, TILE);
      if (!inner) {
        g.fillStyle = '#8f7e68';
        if (!solidT(x, y - 1)) g.fillRect(px, py, TILE, 4);
        if (!solidT(x - 1, y)) g.fillRect(px, py, 4, TILE);
        g.fillStyle = '#4b4136';
        if (!solidT(x, y + 1)) g.fillRect(px, py + TILE - 4, TILE, 4);
        if (!solidT(x + 1, y)) g.fillRect(px + TILE - 4, py, 4, TILE);
      }
    }
    radarCanvas = document.createElement('canvas');
    radarCanvas.width = MW * 4; radarCanvas.height = MH * 4;
    const r = radarCanvas.getContext('2d');
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const ch = MAP.rows[y][x];
      if (SOLIDS[y * MW + x]) continue;
      r.fillStyle = (ch === 'a' || ch === 'b') ? 'rgba(200,90,80,0.75)' : ch === 'T' ? 'rgba(220,180,110,0.7)' :
        ch === 'C' ? 'rgba(130,160,210,0.7)' : 'rgba(200,190,160,0.6)';
      r.fillRect(x * 4, y * 4, 4, 4);
    }
  }

  // ------------------------------------------------------------ stan z serwera
  function onState(m) {
    const t = now();
    const sample = t - m.time;
    if (clockOffset === null || sample < clockOffset) clockOffset = sample;
    else clockOffset += (sample - clockOffset) * 0.01;
    m.plById = new Map(m.pl.map(p => [p[0], p]));
    m.ndById = new Map(m.nd.map(n => [n[0], n]));
    snaps.push(m);
    if (snaps.length > 40) snaps.shift();
    const prevPh = last ? last.ph : null;
    last = m;
    me = m.me;
    roster = new Map(m.ro.map(r => [r[0], { id: r[0], name: r[1], team: r[2], k: r[3], d: r[4], bot: r[5], money: r[6] }]));
    if (me.fl) { flashEnd = t + me.fl[0]; flashDur = me.fl[1]; } else if (flashEnd > t + 0.05) flashEnd = t;
    if (prevMoney !== null && me.$ !== prevMoney) { moneyDelta = me.$ - prevMoney; moneyFlash = t + 1.5; }
    prevMoney = me.$;
    if (me.sp !== L.sp && me.al) {
      L.x = me.x; L.y = me.y; L.vx = L.vy = 0; L.sp = me.sp;
    }
    if (prevPh !== m.ph && m.ph === 'freeze') specId = null;
    for (const ev of m.ev) handleEvent(ev);
    if (uiBuy) { if (!me.buy) closeBuy(); else renderBuy(); }
    if (uiBoard) renderBoard();
    $('botsVal').textContent = m.bt;
  }

  function interp() {
    if (!snaps.length) return null;
    const t = now() - clockOffset - INTERP;
    let a = snaps[0], b = snaps[0];
    const lastS = snaps[snaps.length - 1];
    if (t >= lastS.time) a = b = lastS;
    else if (t > snaps[0].time) {
      for (let i = snaps.length - 2; i >= 0; i--) {
        if (snaps[i].time <= t) { a = snaps[i]; b = snaps[i + 1]; break; }
      }
    }
    while (snaps.length > 3 && snaps[1].time < t - 0.5) snaps.shift();
    const k = b.time > a.time ? clamp((t - a.time) / (b.time - a.time), 0, 1) : 0;
    const pl = new Map();
    for (const pb of b.pl) {
      const pa = a.plById.get(pb[0]);
      let x = pb[1], y = pb[2], an = pb[3];
      if (pa && pa[5] === pb[5] && Math.abs(pa[1] - pb[1]) + Math.abs(pa[2] - pb[2]) < 120) {
        x = lerp(pa[1], pb[1], k); y = lerp(pa[2], pb[2], k); an = lerpAngle(pa[3], pb[3], k);
      }
      pl.set(pb[0], { id: pb[0], x, y, a: an, team: pb[4], alive: pb[5], hp: pb[6], w: pb[7], fl: pb[8] });
    }
    const nd = b.nd.map(nb => {
      const na = a.ndById.get(nb[0]);
      return na ? { x: lerp(na[1], nb[1], k), y: lerp(na[2], nb[2], k), kind: nb[3] } : { x: nb[1], y: nb[2], kind: nb[3] };
    });
    return { pl, nd };
  }

  // ------------------------------------------------------------ widoczność
  function smokeBlocks(x0, y0, x1, y1) {
    if (!last) return false;
    for (const s of last.sm) {
      const r = s[3] * 0.85;
      if (r < 5) continue;
      const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy;
      const t = l2 < 1e-9 ? 0 : clamp(((s[1] - x0) * dx + (s[2] - y0) * dy) / l2, 0, 1);
      if (Math.hypot(x0 + dx * t - s[1], y0 + dy * t - s[2]) < r) return true;
    }
    return false;
  }

  function canSee(v, x, y) {
    const dx = x - v.x, dy = y - v.y, d = Math.hypot(dx, dy);
    if (d > C.view) return false;
    if (d < 1) return true;
    if (d > C.near + R && Math.abs(angDiff(Math.atan2(dy, dx), v.a)) > C.fov / 2 + Math.atan2(R, d)) return false;
    const ux = dx / d, uy = dy / d;
    for (const o of [0, R * 0.8, -R * 0.8]) {
      const tx = x - uy * o, ty = y + ux * o;
      const dd = Math.hypot(tx - v.x, ty - v.y);
      if (rayDist(v.x, v.y, (tx - v.x) / dd, (ty - v.y) / dd, dd) >= dd - 0.5 && !smokeBlocks(v.x, v.y, tx, ty)) return true;
    }
    return false;
  }

  function visPoly(v) {
    const pts = [];
    const half = C.fov / 2, N1 = 280, N2 = 70;
    for (let i = 0; i <= N1; i++) {
      const an = v.a - half + C.fov * i / N1, c = Math.cos(an), s = Math.sin(an);
      const d = rayDist(v.x, v.y, c, s, C.view);
      pts.push(v.x + c * d, v.y + s * d);
    }
    for (let i = 1; i < N2; i++) {
      const an = v.a + half + (Math.PI * 2 - C.fov) * i / N2, c = Math.cos(an), s = Math.sin(an);
      const d = rayDist(v.x, v.y, c, s, C.near);
      pts.push(v.x + c * d, v.y + s * d);
    }
    return pts;
  }

  // ------------------------------------------------------------ dźwięk
  let actx = null, master = null, noiseBuf = null;
  function initAudio() {
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      master = actx.createGain();
      master.connect(actx.destination);
      noiseBuf = actx.createBuffer(1, actx.sampleRate * 2, actx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      updateVolume();
    } catch (e) { actx = null; }
  }
  function updateVolume() {
    if (master) master.gain.value = $('sound').checked ? $('vol').value / 100 * 0.8 : 0;
  }
  $('sound').addEventListener('change', updateVolume);
  $('vol').addEventListener('input', updateVolume);

  function listener() {
    const v = viewer();
    return v || { x: cam.x, y: cam.y };
  }
  function spatial(x, y, maxd = 1800) {
    if (x === undefined) return { vol: 1, pan: 0 };
    const l = listener();
    const d = Math.hypot(x - l.x, y - l.y);
    const vol = Math.pow(Math.max(0, 1 - d / maxd), 1.6);
    return { vol, pan: clamp((x - l.x) / 700, -0.9, 0.9) };
  }
  function out(pan) {
    if (actx.createStereoPanner) {
      const p = actx.createStereoPanner();
      p.pan.value = pan;
      p.connect(master);
      return p;
    }
    return master;
  }
  function noise(dur, vol, freq, pan = 0, type = 'lowpass', freqEnd = null, q = 0.7) {
    if (!actx || vol < 0.01) return;
    const t = actx.currentTime;
    const src = actx.createBufferSource();
    src.buffer = noiseBuf;
    const f = actx.createBiquadFilter();
    f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    const g = actx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out(pan));
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }
  function tone(freq, dur, vol, type = 'sine', freqEnd = null, pan = 0, delay = 0) {
    if (!actx || vol < 0.01) return;
    const t = actx.currentTime + delay;
    const o = actx.createOscillator();
    const g = actx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out(pan));
    o.start(t); o.stop(t + dur + 0.05);
  }
  const GUN_SND = { glock: [2600, 0.09, 0.45], usp: [1500, 0.06, 0.22], p250: [2100, 0.1, 0.55], deagle: [1300, 0.2, 0.9], nova: [900, 0.28, 1.0],
    mp5: [2300, 0.07, 0.45], ak47: [1250, 0.14, 0.8], m4a1: [1700, 0.11, 0.6], ssg08: [1100, 0.28, 0.9], awp: [750, 0.38, 1.15] };
  function sndGun(w, x, y) {
    const c = GUN_SND[w] || [2000, 0.1, 0.5];
    const { vol, pan } = spatial(x, y, 2200);
    noise(c[1], c[2] * vol * 0.5, c[0], pan, 'lowpass', 300);
    tone(140, c[1] * 1.2, c[2] * vol * 0.35, 'sine', 40, pan);
  }
  function sndBoom(x, y, big) {
    const { vol, pan } = spatial(x, y, 2600);
    noise(big ? 2.2 : 1.1, vol * (big ? 1.0 : 0.75), 1400, pan, 'lowpass', 60);
    tone(90, big ? 1.4 : 0.7, vol * 0.6, 'sine', 25, pan);
  }
  function sndAt(x, y, fn, maxd) { const { vol, pan } = spatial(x, y, maxd); fn(vol, pan); }

  // ------------------------------------------------------------ zdarzenia
  function addFeedLine(parts) { chatLog.push({ parts, t: now() }); if (chatLog.length > 8) chatLog.shift(); }
  function showCenter(text, sub, color, secs) { centerMsg = { text, sub, color, until: now() + secs }; }
  function addParts(x, y, n, color, speed, life, size, drag = 3) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random() * 0.7);
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: life * (0.5 + Math.random() * 0.5),
        t: 0, size: size * (0.6 + Math.random() * 0.8), color, drag });
    }
    if (parts.length > 900) parts.splice(0, parts.length - 900);
  }
  function addDecal(d) { decals.push(d); if (decals.length > 250) decals.shift(); }
  function playerPos(id) {
    if (id === myId && me && me.al) return { x: L.x, y: L.y };
    const p = interpCache && interpCache.pl.get(id);
    return p ? { x: p.x, y: p.y } : null;
  }

  function handleEvent(ev) {
    const t = now();
    switch (ev.k) {
      case 'shot': {
        const l = ev.l;
        for (let i = 0; i < l.length; i += 4) tracers.push({ x0: l[i], y0: l[i + 1], x1: l[i + 2], y1: l[i + 3], t });
        parts.push({ x: l[0], y: l[1], vx: 0, vy: 0, life: 0.05, t: 0, size: 9, color: '#ffe08a', drag: 0 });
        for (let i = 0; i < l.length; i += 4) {
          if (Math.random() < 0.6) addParts(l[i + 2], l[i + 3], 3, '#ffd27a', 80, 0.18, 2);
        }
        sndGun(ev.w, l[0], l[1]);
        if (ev.p === myId) cam.shake = Math.max(cam.shake, ev.w === 'awp' ? 6 : ev.w === 'ssg08' || ev.w === 'nova' || ev.w === 'deagle' ? 4 : 1.5);
        break;
      }
      case 'knife': {
        const p = playerPos(ev.p);
        if (p) sndAt(p.x, p.y, (v, pan) => noise(0.12, v * 0.25, 3000, pan, 'bandpass', 800, 1.5), 900);
        break;
      }
      case 'hit':
        addParts(ev.x, ev.y, 8, '#a01010', 120, 0.35, 3, 5);
        addDecal({ type: 'blood', x: ev.x + (Math.random() - 0.5) * 14, y: ev.y + (Math.random() - 0.5) * 14, r: 5 + Math.random() * 7 });
        if (ev.a === myId) { hitMark = t + 0.18; tone(1800, 0.05, 0.12, 'square'); }
        if (ev.v === myId) {
          const ap = ev.a ? playerPos(ev.a) : null;
          if (ap) dmgInd.push({ a: Math.atan2(ap.y - L.y, ap.x - L.x), t });
          noise(0.12, 0.35, 500, 0, 'lowpass');
          cam.shake = Math.max(cam.shake, 4);
        }
        break;
      case 'kill': {
        feed.push({ a: ev.a, v: ev.v, w: ev.w, t, at: pteam(ev.a), vt: pteam(ev.v) });
        if (feed.length > 6) feed.shift();
        addDecal({ type: 'blood', x: ev.x, y: ev.y, r: 16 });
        if (ev.a === myId && ev.v !== myId) { tone(880, 0.12, 0.15, 'triangle'); tone(1320, 0.18, 0.12, 'triangle', null, 0, 0.08); }
        if (ev.v === myId) { tone(300, 0.5, 0.2, 'sawtooth', 80); specId = null; }
        break;
      }
      case 'boom': {
        const big = ev.g === 'c4';
        addParts(ev.x, ev.y, big ? 120 : 45, '#ff9a2e', big ? 500 : 260, big ? 1.2 : 0.6, big ? 8 : 5, 2.5);
        addParts(ev.x, ev.y, big ? 60 : 25, '#555', big ? 300 : 150, big ? 2 : 1.1, big ? 12 : 7, 2);
        parts.push({ x: ev.x, y: ev.y, vx: 0, vy: 0, life: big ? 0.6 : 0.3, t: 0, size: big ? 260 : 120, color: 'ring', drag: 0 });
        addDecal({ type: 'scorch', x: ev.x, y: ev.y, r: big ? 140 : 55 });
        sndBoom(ev.x, ev.y, big);
        const l = listener();
        const d = Math.hypot(ev.x - l.x, ev.y - l.y);
        cam.shake = Math.max(cam.shake, (big ? 30 : 14) * Math.max(0, 1 - d / (big ? 1400 : 600)));
        break;
      }
      case 'flash':
        parts.push({ x: ev.x, y: ev.y, vx: 0, vy: 0, life: 0.25, t: 0, size: 160, color: 'flash', drag: 0 });
        sndAt(ev.x, ev.y, (v, pan) => { noise(0.4, v * 0.8, 5000, pan, 'highpass', 1500); tone(2200, 0.3, v * 0.2, 'square', 900, pan); }, 2200);
        setTimeout(() => {
          if (me && me.fl && me.fl[1] > 1.2) tone(3500, Math.min(4, me.fl[1]), 0.08, 'sine');
        }, 120);
        break;
      case 'smoke':
        sndAt(ev.x, ev.y, (v, pan) => noise(2.5, v * 0.35, 2500, pan, 'bandpass', 500, 0.8), 1600);
        break;
      case 'fire':
        sndAt(ev.x, ev.y, (v, pan) => { noise(0.25, v * 0.6, 3000, pan, 'highpass'); noise(1.6, v * 0.4, 600, pan, 'lowpass', 200); }, 1600);
        break;
      case 'fizzle':
        sndAt(ev.x, ev.y, (v, pan) => noise(0.8, v * 0.3, 4000, pan, 'highpass'), 1400);
        break;
      case 'throw': {
        const p = playerPos(ev.p);
        if (p) sndAt(p.x, p.y, (v, pan) => noise(0.18, v * 0.2, 1200, pan, 'bandpass', 400, 1), 900);
        break;
      }
      case 'reload': {
        const p = playerPos(ev.p);
        if (p) sndAt(p.x, p.y, (v, pan) => { tone(900, 0.04, v * 0.15, 'square', null, pan); tone(600, 0.05, v * 0.15, 'square', null, pan, 0.35); }, 700);
        break;
      }
      case 'dry': if (ev.p === myId) tone(1200, 0.03, 0.12, 'square'); break;
      case 'scope': if (ev.p === myId) noise(0.08, 0.15, 2500, 0, 'bandpass'); break;
      case 'buy': if (ev.p === myId) { tone(1500, 0.06, 0.1, 'triangle'); tone(2000, 0.08, 0.1, 'triangle', null, 0, 0.06); } break;
      case 'pick': if (ev.p === myId) tone(700, 0.08, 0.12, 'triangle', 1100); break;
      case 'planting': {
        const p = playerPos(ev.p);
        if (p) sndAt(p.x, p.y, (v, pan) => { for (let i = 0; i < 6; i++) tone(1100 + i * 90, 0.05, v * 0.12, 'square', null, pan, i * 0.12); }, 900);
        break;
      }
      case 'planted':
        showCenter(`Bomba podłożona na ${ev.s}!`, 'Antyterroryści: rozbrójcie ją (E)', '#ff5252', 3);
        tone(800, 0.15, 0.2, 'square'); tone(800, 0.15, 0.2, 'square', null, 0, 0.25);
        lastBeep = t;
        break;
      case 'defusing': {
        const p = playerPos(ev.p);
        if (p) sndAt(p.x, p.y, (v, pan) => noise(0.3, v * 0.25, 1500, pan, 'bandpass'), 1100);
        break;
      }
      case 'defused': showCenter('Bomba rozbrojona!', '', '#4f8fe6', 3); tone(600, 0.3, 0.15, 'triangle', 1200); break;
      case 'round':
        decals = []; tracers = []; parts = [];
        showCenter(`Runda ${ev.n}`, 'Czas na zakupy – B', '#fff', 2.5);
        tone(660, 0.12, 0.12, 'triangle');
        break;
      case 'go': showCenter('Do boju!', '', '#8fd18f', 1.2); tone(880, 0.1, 0.12, 'square'); tone(1175, 0.15, 0.12, 'square', null, 0, 0.12); break;
      case 'rend': {
        const wt = ev.w === 'T' ? 0 : 1;
        showCenter(`${TEAM_NAME[wt]} wygrywają!`, REASONS[`${ev.w}:${ev.r}`] || '', TEAM_COL[wt], 4.5);
        const win = myTeam() === wt;
        [win ? 523 : 392, win ? 659 : 330, win ? 784 : 262].forEach((f, i) => tone(f, 0.22, 0.12, 'triangle', null, 0, i * 0.15));
        break;
      }
      case 'over': {
        const txt = ev.w ? `${TEAM_NAME[ev.w === 'T' ? 0 : 1]} wygrywają mecz!` : 'Remis!';
        setTimeout(() => showCenter('KONIEC MECZU', txt, '#f0b429', 9), 2500);
        break;
      }
      case 'half': showCenter('Zmiana stron!', 'Połowa meczu – drużyny zamieniają się stronami', '#f0b429', 4); break;
      case 'warmup': showCenter('Rozgrzewka', 'Czekamy na graczy w obu drużynach', '#ccc', 3); break;
      case 'match': showCenter('Mecz się zaczyna!', `Do ${C.win} wygranych rund`, '#f0b429', 3); break;
      case 'join': addFeedLine([['➕ ' + ev.n + ' dołączył', '#aaa']]); break;
      case 'leave': addFeedLine([['➖ ' + ev.n + ' wyszedł', '#aaa']]); break;
      case 'team': addFeedLine([[ev.n, '#ddd'], [' przechodzi do: ', '#aaa'], [TEAM_NAME[ev.tm === 'T' ? 0 : 1], TEAM_COL[ev.tm === 'T' ? 0 : 1]]]); break;
      case 'sys': addFeedLine([[ev.m, '#f0b429']]); break;
      case 'chat': {
        const tc = ev.tm === 'T' ? TEAM_COL[0] : ev.tm === 'CT' ? TEAM_COL[1] : '#ccc';
        addFeedLine([[ev.n + ': ', tc], [ev.m, '#fff']]);
        tone(1000, 0.05, 0.06, 'sine');
        break;
      }
    }
  }

  // ------------------------------------------------------------ sterowanie
  const anyUi = () => uiBuy || uiMenu || uiChat;
  const SLOT_KEYS = { Digit1: 'p', Digit2: 's', Digit3: 'k', Digit4: 'g', Digit5: 'c4' };

  addEventListener('keydown', e => {
    if (!joined) return;
    if (uiChat) {
      if (e.key === 'Enter') {
        const m = $('chatIn').value.trim();
        if (m) send({ t: 'chat', m });
        closeChat();
        e.preventDefault();
      } else if (e.key === 'Escape') closeChat();
      return;
    }
    if (e.code === 'Tab') { e.preventDefault(); if (!uiBoard) { uiBoard = true; renderBoard(); $('board').style.display = 'flex'; } return; }
    if (e.code === 'Escape') { e.preventDefault(); if (uiBuy) closeBuy(); else toggleMenu(); return; }
    if (e.code === 'Enter' || e.code === 'KeyT') { e.preventDefault(); openChat(); return; }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    keys[e.code] = true;
    if (e.repeat) return;
    if (e.code === 'KeyB') toggleBuy();
    else if (e.code === 'KeyR') send({ t: 'reload' });
    else if (e.code === 'KeyG') send({ t: 'drop' });
    else if (e.code === 'KeyQ') send({ t: 'last' });
    else if (SLOT_KEYS[e.code]) send({ t: 'slot', s: SLOT_KEYS[e.code] });
  });
  addEventListener('keyup', e => {
    keys[e.code] = false;
    if (e.code === 'Tab') { uiBoard = false; $('board').style.display = 'none'; }
  });
  addEventListener('blur', () => {
    for (const k in keys) keys[k] = false;
    mouse.down = false;
    uiBoard = false; $('board').style.display = 'none';
  });
  addEventListener('mousemove', e => { mouse.x = e.clientX; mouse.y = e.clientY; });
  canvas.addEventListener('mousedown', e => {
    if (!joined) return;
    if (actx && actx.state === 'suspended') actx.resume();
    if (e.button === 0) {
      if (!me || !me.al) { cycleSpec(); return; }
      mouse.down = true;
      fireSeq++;
      sendInput(true);
    } else if (e.button === 2) {
      send({ t: 'alt' });
    }
  });
  addEventListener('mouseup', e => { if (e.button === 0) { mouse.down = false; sendInput(true); } });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => {
    if (!me || !me.al) return;
    const order = ['p', 's', 'k', 'g', 'c4'].filter(s => s === 'k' || (s === 'p' && me.pw) || (s === 's' && me.sw) ||
      (s === 'g' && me.gr.some(n => n > 0)) || (s === 'c4' && me.c4));
    const i = order.indexOf(me.sl);
    const n = order[(i + (e.deltaY > 0 ? 1 : -1) + order.length) % order.length];
    if (n && n !== me.sl) send({ t: 'slot', s: n });
  }, { passive: true });

  function openChat() {
    uiChat = true;
    for (const k in keys) keys[k] = false;
    $('chatbox').style.display = 'block';
    $('chatIn').value = '';
    setTimeout(() => $('chatIn').focus(), 0);
  }
  function closeChat() {
    uiChat = false;
    $('chatbox').style.display = 'none';
    $('chatIn').blur();
  }

  function toggleMenu() {
    uiMenu = !uiMenu;
    $('menu').style.display = uiMenu ? 'flex' : 'none';
    mouse.down = false;
  }
  $('menuClose').onclick = toggleMenu;
  $('toT').onclick = () => { send({ t: 'team', team: 'T' }); toggleMenu(); };
  $('toCT').onclick = () => { send({ t: 'team', team: 'CT' }); toggleMenu(); };
  $('botsMinus').onclick = () => last && send({ t: 'bots', n: Math.max(0, last.bt - 1) });
  $('botsPlus').onclick = () => last && send({ t: 'bots', n: Math.min(5, last.bt + 1) });
  $('restart').onclick = () => {
    if (!confirm('Zrestartować mecz? Wynik, pieniądze i statystyki wszystkich graczy zostaną wyzerowane.')) return;
    send({ t: 'restart' });
    toggleMenu();
  };

  // ------------------------------------------------------------ sklep
  function itemInfo(id) {
    if (WEAP[id]) return { name: WEAP[id].name, price: WEAP[id].price, team: WEAP[id].team || PISTOL_TEAM[id] };
    if (NADES[id]) return { name: NADES[id].name, price: NADES[id].price };
    if (EQUIP[id]) return { name: EQUIP[id].name, price: EQUIP[id].price, team: EQUIP[id].team };
    return null;
  }
  function owned(id) {
    if (!me) return false;
    if (me.pw && me.pw[0] === id) return true;
    if (me.sw && me.sw[0] === id) return true;
    if (id === 'vest') return me.ar >= 100;
    if (id === 'kit') return !!me.kit;
    const ni = NADE_ORDER.indexOf(id);
    if (ni >= 0) return me.gr[ni] >= NADES[id].max || me.gr.reduce((a, b) => a + b, 0) >= 4;
    return false;
  }
  let buyKey = '';
  function toggleBuy() { if (uiBuy) closeBuy(); else if (me && me.buy) openBuy(); else showCenter('Nie możesz teraz kupować', 'Kupujesz tylko na swoim spawnie na początku rundy', '#ccc', 1.5); }
  function openBuy() { uiBuy = true; mouse.down = false; buyKey = ''; renderBuy(); $('buy').style.display = 'flex'; }
  function closeBuy() { uiBuy = false; $('buy').style.display = 'none'; }
  function renderBuy() {
    const key = JSON.stringify([me.$, me.team, me.pw, me.sw, me.gr, me.ar, me.kit, last && last.ph]);
    if (key === buyKey) return;
    buyKey = key;
    $('buyMoney').textContent = last && last.ph === 'warmup' ? '$ ∞ (rozgrzewka)' : `$ ${me.$}`;
    const cols = $('buyCols');
    cols.innerHTML = '';
    for (const [title, items] of BUY_COLS) {
      const col = document.createElement('div');
      col.className = 'col';
      const h = document.createElement('h3');
      h.textContent = title;
      col.appendChild(h);
      for (const id of items) {
        const info = itemInfo(id);
        if (!info || (info.team && info.team !== me.team)) continue;
        const b = document.createElement('button');
        b.className = 'item';
        const own = owned(id);
        if (own) b.classList.add('owned');
        const free = last && last.ph === 'warmup';
        b.disabled = own || (!free && info.price > me.$);
        const n = document.createElement('span'); n.textContent = info.name;
        const p = document.createElement('span'); p.className = 'pr'; p.textContent = '$' + info.price;
        b.append(n, p);
        b.onclick = () => send({ t: 'buy', i: id });
        col.appendChild(b);
      }
      cols.appendChild(col);
    }
  }

  // ------------------------------------------------------------ tabela wyników
  function renderBoard() {
    if (!last) return;
    const body = $('boardBody');
    body.innerHTML = '';
    const h = document.createElement('h2');
    h.textContent = `Wynik:  T ${last.sc[0]} : ${last.sc[1]} CT   –   runda ${Math.max(1, last.rn)}` + (last.ph === 'warmup' ? ' (rozgrzewka)' : '');
    body.appendChild(h);
    const wrap = document.createElement('div');
    wrap.className = 'teams';
    const alive = new Map(last.pl.map(p => [p[0], p[5]]));
    for (const t of [0, 1]) {
      const tbl = document.createElement('table');
      const head = document.createElement('tr');
      for (const [txt, cls] of [[TEAM_NAME[t], t ? 'tct' : 'tt'], ['Zab.', 'num'], ['Śm.', 'num'], ['$', 'num']]) {
        const th = document.createElement('th'); th.textContent = txt; th.className = cls; head.appendChild(th);
      }
      tbl.appendChild(head);
      const list = [...roster.values()].filter(r => r.team === t).sort((a, b) => b.k - a.k || a.d - b.d);
      for (const r of list) {
        const tr = document.createElement('tr');
        if (r.id === myId) tr.classList.add('me');
        if (!alive.get(r.id)) tr.classList.add('dead');
        const money = (t === myTeam()) ? '$' + r.money : '';
        for (const [txt, cls] of [[r.name + (r.bot ? ' 🤖' : ''), ''], [r.k, 'num'], [r.d, 'num'], [money, 'num']]) {
          const td = document.createElement('td'); td.textContent = txt; td.className = cls; tr.appendChild(td);
        }
        tbl.appendChild(tr);
      }
      wrap.appendChild(tbl);
    }
    body.appendChild(wrap);
  }

  // ------------------------------------------------------------ ruch lokalny
  function canPlantLocal() { return me && me.c4 && last && last.ph === 'live' && 'ab'.includes(tileChar(L.x, L.y)); }
  function canDefuseLocal() {
    return me && me.team === 'CT' && last && last.bm && last.bm[0] === 3 && Math.hypot(L.x - last.bm[1], L.y - last.bm[2]) < 40;
  }

  function updateLocal(dt) {
    if (!me || !me.al || !SOLIDS) return;
    let mx = 0, my = 0;
    if (!uiChat) {
      if (keys.KeyW) my -= 1;
      if (keys.KeyS) my += 1;
      if (keys.KeyA) mx -= 1;
      if (keys.KeyD) mx += 1;
    }
    const frozen = last.ph === 'freeze' || me.act || (keys.KeyE && (canPlantLocal() || canDefuseLocal()));
    const len = Math.hypot(mx, my);
    if (len) { mx /= len; my /= len; }
    const spd = me.spd * (keys.ShiftLeft || keys.ShiftRight ? C.walk : 1);
    if (frozen) { L.vx = L.vy = 0; return; }
    const k = 1 - Math.exp(-dt * 14);
    L.vx += (mx * spd - L.vx) * k;
    L.vy += (my * spd - L.vy) * k;
    const sp = Math.hypot(L.vx, L.vy);
    if (sp > spd) { L.vx *= spd / sp; L.vy *= spd / sp; }
    [L.x, L.y] = moveCircle(L.x, L.y, L.vx * dt, L.vy * dt, R);
  }

  function sendInput(force) {
    const t = performance.now();
    if (!force && t - lastSend < 15) return;
    lastSend = t;
    const msg = { t: 'in', a: +L.a.toFixed(3), f: mouse.down && !anyUi() ? 1 : 0, fs: fireSeq,
      u: keys.KeyE && !uiChat ? 1 : 0, sp: L.sp };
    if (me && me.al) { msg.x = +L.x.toFixed(1); msg.y = +L.y.toFixed(1); }
    send(msg);
  }

  // ------------------------------------------------------------ obserwowanie
  function aliveMates(ip) {
    return [...ip.pl.values()].filter(p => p.alive && p.team === myTeam() && p.id !== myId).sort((a, b) => a.id - b.id);
  }
  function cycleSpec() {
    if (!interpCache) return;
    const mates = aliveMates(interpCache);
    if (!mates.length) { specId = null; return; }
    const i = mates.findIndex(p => p.id === specId);
    specId = mates[(i + 1) % mates.length].id;
  }
  function viewer() {
    if (me && me.al) return { x: L.x, y: L.y, a: L.a, id: myId };
    if (!interpCache) return null;
    let p = specId !== null ? interpCache.pl.get(specId) : null;
    if (!p || !p.alive || p.team !== myTeam()) {
      const mates = aliveMates(interpCache);
      p = mates[0] || null;
      specId = p ? p.id : null;
    }
    return p ? { x: p.x, y: p.y, a: p.a, id: p.id } : null;
  }

  // ------------------------------------------------------------ rysowanie świata
  function drawGun(w, len) {
    if (w === 'knife') {
      ctx.fillStyle = '#c9c9c9'; ctx.fillRect(8, 3, 12, 2.5);
      ctx.fillStyle = '#333'; ctx.fillRect(4, 2.5, 5, 3.5);
      return;
    }
    if (NADE_COL[w]) {
      ctx.fillStyle = NADE_COL[w];
      ctx.beginPath(); ctx.arc(12, 5, 3.6, 0, Math.PI * 2); ctx.fill();
      return;
    }
    if (w === 'c4') {
      ctx.fillStyle = '#5a4a2a'; ctx.fillRect(7, -4, 10, 8);
      ctx.fillStyle = '#c00'; ctx.fillRect(13, -1, 2, 2);
      return;
    }
    ctx.fillStyle = '#1c1c1c';
    const th = w === 'awp' ? 3.6 : w === 'nova' ? 4 : 3.2;
    ctx.fillRect(4, -th / 2, len, th);
    if (w === 'ak47') { ctx.fillStyle = '#7b4a22'; ctx.fillRect(4, -2.2, 8, 4.4); }
    if (w === 'awp') { ctx.fillStyle = '#3d5a3d'; ctx.fillRect(4, -2.5, 14, 5); ctx.fillStyle = '#111'; ctx.fillRect(10, -4, 8, 2); }
    if (w === 'ssg08') { ctx.fillStyle = '#4a4f57'; ctx.fillRect(4, -2.2, 11, 4.4); ctx.fillStyle = '#111'; ctx.fillRect(9, -3.6, 7, 1.8); }
  }

  function drawPlayer(p, isMe, label) {
    const col = TEAM_COL[p.team], dark = TEAM_DARK[p.team];
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath(); ctx.arc(2.5, 3, R, 0, Math.PI * 2); ctx.fill();
    ctx.rotate(p.a);
    drawGun(p.w, W_LEN[p.w] || 16);
    ctx.fillStyle = col;
    ctx.strokeStyle = dark;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(0, 0, R * 0.78, R, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#e0b48a';
    ctx.beginPath(); ctx.arc(9, 4.5, 3, 0, Math.PI * 2); ctx.fill();
    if (p.w !== 'knife' && !NADE_COL[p.w]) { ctx.beginPath(); ctx.arc(9, -3.5, 3, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = TEAM_HEAD[p.team];
    ctx.beginPath(); ctx.arc(1, 0, 6.3, 0, Math.PI * 2); ctx.fill();
    if (p.fl & 4) { ctx.fillStyle = '#c00'; ctx.fillRect(-11, -4, 5, 8); }
    ctx.restore();
    if (p.fl & 1) {
      ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, R + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ((now() * 0.8) % 1)); ctx.stroke();
    }
    if (label) {
      ctx.font = '600 11px Segoe UI, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillText(label, p.x + 1, p.y - R - 9);
      ctx.fillStyle = isMe ? '#fff' : col;
      ctx.fillText(label, p.x, p.y - R - 10);
      if (!isMe) {
        ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(p.x - 13, p.y - R - 6, 26, 3.5);
        ctx.fillStyle = p.hp > 50 ? '#6c6' : p.hp > 20 ? '#fc3' : '#f44';
        ctx.fillRect(p.x - 13, p.y - R - 6, 26 * p.hp / 100, 3.5);
      }
    }
  }

  function drawItem(kind, x, y, id) {
    ctx.save();
    ctx.translate(x, y);
    if (kind === 'c4') {
      ctx.fillStyle = '#5a4a2a'; ctx.fillRect(-8, -6, 16, 12);
      ctx.fillStyle = '#2b2b2b'; ctx.fillRect(-5, -3, 10, 6);
      ctx.fillStyle = Math.sin(now() * 6) > 0 ? '#f22' : '#600';
      ctx.beginPath(); ctx.arc(5, -3, 2, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.rotate((id * 1.7) % (Math.PI * 2));
      ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(-W_LEN[kind] / 2 + 2, -1, W_LEN[kind] || 16, 5);
      ctx.translate(-((W_LEN[kind] || 16) / 2) - 4, 0);
      drawGun(kind, W_LEN[kind] || 16);
    }
    ctx.restore();
  }

  function drawWorld(ip, v, t) {
    ctx.drawImage(mapCanvas, 0, 0);
    for (const d of decals) {
      if (d.type === 'blood') {
        ctx.fillStyle = 'rgba(110,10,10,0.55)';
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
      } else {
        const g = ctx.createRadialGradient(d.x, d.y, 2, d.x, d.y, d.r);
        g.addColorStop(0, 'rgba(25,20,15,0.6)'); g.addColorStop(1, 'rgba(25,20,15,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2); ctx.fill();
      }
    }
    for (const f of last.fi) {
      const tl = f[1];
      for (let i = 0; i < tl.length; i += 2) {
        const cx = (tl[i] + 0.5) * TILE, cy = (tl[i + 1] + 0.5) * TILE;
        ctx.fillStyle = 'rgba(255,110,20,0.22)';
        ctx.fillRect(cx - TILE / 2, cy - TILE / 2, TILE, TILE);
        for (let j = 0; j < 3; j++) {
          ctx.fillStyle = ['rgba(255,80,0,0.75)', 'rgba(255,170,0,0.8)', 'rgba(255,235,120,0.85)'][j];
          const rr = (9 - j * 2.5) * (0.7 + Math.random() * 0.5);
          ctx.beginPath(); ctx.arc(cx + (Math.random() - 0.5) * 20, cy + (Math.random() - 0.5) * 20, rr, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    for (const c of last.co) {
      ctx.save();
      ctx.translate(c[0], c[1]); ctx.rotate(c[3]);
      ctx.fillStyle = 'rgba(100,0,0,0.5)'; ctx.beginPath(); ctx.arc(-4, 2, 15, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = TEAM_DARK[c[2]]; ctx.beginPath(); ctx.ellipse(-3, 0, 13, 9, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = TEAM_HEAD[c[2]]; ctx.beginPath(); ctx.arc(-14, 0, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    for (const it of last.it) {
      if (it[3] === 'c4' && myTeam() === 1 && v && !canSee(v, it[1], it[2])) continue;
      drawItem(it[3], it[1], it[2], it[0]);
    }
    const bm = last.bm;
    if (bm && bm[0] >= 3) {
      ctx.save(); ctx.translate(bm[1], bm[2]);
      ctx.fillStyle = '#5a4a2a'; ctx.fillRect(-10, -7, 20, 14);
      ctx.fillStyle = '#222'; ctx.fillRect(-7, -4, 10, 8);
      ctx.fillStyle = '#3f3'; ctx.font = 'bold 6px monospace'; ctx.fillText('88:88', -7, 2);
      const on = bm[0] === 3 && (t - lastBeep) < 0.12;
      ctx.fillStyle = on ? '#ff2a2a' : '#600';
      ctx.beginPath(); ctx.arc(6, -3, on ? 3.5 : 2.2, 0, Math.PI * 2); ctx.fill();
      if (on) { ctx.fillStyle = 'rgba(255,40,40,0.25)'; ctx.beginPath(); ctx.arc(6, -3, 14, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
    }

    const mt = myTeam();
    for (const p of ip.pl.values()) {
      if (!p.alive || p.id === myId && me && me.al) continue;
      if (p.team !== mt && v && !canSee(v, p.x, p.y)) continue;
      drawPlayer(p, false, p.team === mt || mt < 0 ? pname(p.id) : null);
    }
    if (me && me.al) {
      const sp = last.plById.get(myId);
      drawPlayer({ x: L.x, y: L.y, a: L.a, team: mt, w: sp ? sp[7] : 'knife', fl: sp ? sp[8] : 0, hp: me.hp }, true, null);
    }

    for (const n of ip.nd) {
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.beginPath(); ctx.arc(n.x + 2, n.y + 2, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = NADE_COL[n.kind] || '#999';
      ctx.strokeStyle = '#222'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(n.x, n.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (n.kind === 'molotov') {
        ctx.fillStyle = Math.random() < 0.5 ? '#ffb300' : '#ff6d00';
        ctx.beginPath(); ctx.arc(n.x + (Math.random() - 0.5) * 4, n.y - 5, 2.5, 0, Math.PI * 2); ctx.fill();
      }
    }

    tracers = tracers.filter(tr => t - tr.t < 0.09);
    ctx.lineCap = 'round';
    for (const tr of tracers) {
      const a = 1 - (t - tr.t) / 0.09;
      ctx.strokeStyle = `rgba(255,230,140,${0.85 * a})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(tr.x0, tr.y0); ctx.lineTo(tr.x1, tr.y1); ctx.stroke();
    }

    for (const p of parts) {
      const life = p.t / p.life;
      if (p.color === 'ring') {
        ctx.strokeStyle = `rgba(255,190,90,${0.8 * (1 - life)})`;
        ctx.lineWidth = 6 * (1 - life) + 1;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * Math.sqrt(life), 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = `rgba(255,220,120,${0.45 * (1 - life)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * 0.6 * Math.sqrt(life), 0, Math.PI * 2); ctx.fill();
      } else if (p.color === 'flash') {
        ctx.fillStyle = `rgba(255,255,255,${0.9 * (1 - life)})`;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.3 + life), 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.globalAlpha = Math.max(0, 1 - life);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
        ctx.globalAlpha = 1;
      }
    }

    for (const s of last.sm) {
      const r = s[3];
      if (r < 2) continue;
      const rnd = mulberry(s[0]);
      for (let i = 0; i < 16; i++) {
        const a = rnd() * Math.PI * 2, d = rnd() * r * 0.55;
        const px = s[1] + Math.cos(a) * d + Math.sin(t * 0.4 + i) * 4, py = s[2] + Math.sin(a) * d + Math.cos(t * 0.35 + i) * 4;
        const pr = r * (0.45 + rnd() * 0.25);
        const g = ctx.createRadialGradient(px, py, pr * 0.2, px, py, pr);
        const c = 150 + (rnd() * 40 | 0);
        g.addColorStop(0, `rgba(${c},${c},${c + 5},0.97)`);
        g.addColorStop(1, `rgba(${c},${c},${c + 5},0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(px, py, pr, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = 'rgba(165,165,170,0.95)';
      ctx.beginPath(); ctx.arc(s[1], s[2], r * 0.72, 0, Math.PI * 2); ctx.fill();
    }
  }

  // ------------------------------------------------------------ HUD
  function fmtTime(s) {
    s = Math.max(0, Math.ceil(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  function textOut(txt, x, y, color, font, align = 'left') {
    ctx.font = font; ctx.textAlign = align;
    ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillText(txt, x + 1.5, y + 1.5);
    ctx.fillStyle = color; ctx.fillText(txt, x, y);
  }
  function box(x, y, w, h, a = 0.55) {
    ctx.fillStyle = `rgba(0,0,0,${a})`;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, 6); else ctx.rect(x, y, w, h);
    ctx.fill();
  }

  function drawRadar(ip, v) {
    const S = 4, rw = MW * S, rh = MH * S;
    const sc = Math.min(1, 230 / rw);
    const x0 = 14, y0 = 14;
    ctx.save();
    ctx.translate(x0, y0);
    ctx.scale(sc, sc);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(-4, -4, rw + 8, rh + 8);
    ctx.drawImage(radarCanvas, 0, 0);
    const k = S / TILE;
    const mt = myTeam();
    const mates = [...ip.pl.values()].filter(p => p.alive && p.team === mt);
    const viewers = mates.map(p => p.id === myId ? { x: L.x, y: L.y, a: L.a } : p);
    for (const p of ip.pl.values()) {
      if (!p.alive) continue;
      let x = p.x, y = p.y;
      if (p.id === myId && me && me.al) { x = L.x; y = L.y; }
      const enemy = mt >= 0 && p.team !== mt;
      if (enemy && !viewers.some(vw => canSee(vw, x, y))) continue;
      ctx.fillStyle = enemy ? '#ff3b3b' : p.id === myId ? '#fff' : TEAM_COL[p.team];
      ctx.beginPath(); ctx.arc(x * k, y * k, p.id === myId ? 6 : 5, 0, Math.PI * 2); ctx.fill();
      if (!enemy) {
        ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 2;
        const a = p.id === myId ? L.a : p.a;
        ctx.beginPath(); ctx.moveTo(x * k, y * k); ctx.lineTo(x * k + Math.cos(a) * 12, y * k + Math.sin(a) * 12); ctx.stroke();
      }
    }
    const bm = last.bm;
    if (bm && (mt === 0 || bm[0] === 3) && bm[0] !== 1 && bm[0] <= 3) {
      ctx.fillStyle = Math.sin(now() * 8) > 0 ? '#ff2020' : '#ffd000';
      ctx.fillRect(bm[1] * k - 5, bm[2] * k - 5, 10, 10);
    }
    ctx.font = 'bold 26px Segoe UI, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.textAlign = 'center';
    ctx.fillText('A', 47 * S, 9 * S); ctx.fillText('B', 8 * S, 9 * S);
    ctx.restore();
    if (v) {
      ctx.save(); ctx.translate(x0, y0); ctx.scale(sc, sc);
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 2;
      ctx.strokeRect((cam.x - innerWidth / 2 / cam.s) * k, (cam.y - innerHeight / 2 / cam.s) * k, innerWidth / cam.s * k, innerHeight / cam.s * k);
      ctx.restore();
    }
  }

  function drawHUD(ip, v, W, H, t) {
    drawRadar(ip, v);
    const ph = last.ph;
    const bm = last.bm;
    // wynik i czas
    const cx = W / 2;
    box(cx - 150, 10, 300, 62);
    textOut(String(last.sc[0]), cx - 95, 52, TEAM_COL[0], 'bold 34px Segoe UI, sans-serif', 'center');
    textOut(String(last.sc[1]), cx + 95, 52, TEAM_COL[1], 'bold 34px Segoe UI, sans-serif', 'center');
    textOut('T', cx - 132, 30, TEAM_COL[0], 'bold 12px Segoe UI, sans-serif', 'center');
    textOut('CT', cx + 132, 30, TEAM_COL[1], 'bold 12px Segoe UI, sans-serif', 'center');
    let timeTxt = fmtTime(last.pt), timeCol = '#fff', sub = '';
    if (ph === 'warmup') { timeTxt = last.pt >= 0 ? fmtTime(last.pt) : '--:--'; sub = 'ROZGRZEWKA'; timeCol = '#ccc'; }
    else if (ph === 'freeze') { sub = 'ZAKUPY'; timeCol = '#8fd18f'; }
    else if (ph === 'end') { sub = 'KONIEC RUNDY'; }
    else if (ph === 'over') { sub = 'KONIEC MECZU'; }
    else sub = `RUNDA ${last.rn}`;
    if (bm && bm[0] === 3 && ph === 'live') { timeTxt = '💣'; timeCol = Math.sin(t * 6) > 0 ? '#ff4040' : '#fff'; sub = 'BOMBA PODŁOŻONA'; }
    textOut(timeTxt, cx, 45, timeCol, 'bold 28px Segoe UI, sans-serif', 'center');
    textOut(sub, cx, 64, '#bbb', '600 11px Segoe UI, sans-serif', 'center');
    // żywi gracze
    const aliveT = last.pl.filter(p => p[4] === 0 && p[5]).length, aliveCT = last.pl.filter(p => p[4] === 1 && p[5]).length;
    textOut(`żywi: ${aliveT}`, cx - 95, 86, TEAM_COL[0], '600 11px Segoe UI, sans-serif', 'center');
    textOut(`żywi: ${aliveCT}`, cx + 95, 86, TEAM_COL[1], '600 11px Segoe UI, sans-serif', 'center');

    // killfeed
    feed = feed.filter(f => t - f.t < 7);
    let fy = 22;
    for (const f of feed) {
      ctx.font = '600 14px Segoe UI, sans-serif';
      const an = f.a && f.a !== f.v ? pname(f.a) : '', vn = pname(f.v), wn = ` [${wname(f.w)}] `;
      const w1 = ctx.measureText(an).width, w2 = ctx.measureText(wn).width, w3 = ctx.measureText(vn).width;
      const tw = w1 + w2 + w3 + 16;
      const mine = f.a === myId || f.v === myId;
      box(W - tw - 14, fy - 16, tw, 24, mine ? 0.75 : 0.5);
      if (mine) { ctx.strokeStyle = '#c33'; ctx.lineWidth = 1.5; ctx.strokeRect(W - tw - 14, fy - 16, tw, 24); }
      let x = W - tw - 6;
      ctx.textAlign = 'left';
      if (an) { ctx.fillStyle = TEAM_COL[f.at] || '#ccc'; ctx.fillText(an, x, fy); x += w1; }
      ctx.fillStyle = '#ddd'; ctx.fillText(wn, x, fy); x += w2;
      ctx.fillStyle = TEAM_COL[f.vt] || '#ccc'; ctx.fillText(vn, x, fy);
      fy += 28;
    }

    // czat / zdarzenia
    let cy = H - 230;
    const recent = chatLog.filter(c => t - c.t < 12 || uiChat).slice(-7);
    for (let i = recent.length - 1; i >= 0; i--) {
      let x = 20;
      for (const [txt, col] of recent[i].parts) {
        textOut(txt, x, cy, col, '600 14px Segoe UI, sans-serif');
        ctx.font = '600 14px Segoe UI, sans-serif';
        x += ctx.measureText(txt).width;
      }
      cy -= 20;
    }

    if (me && me.al) {
      // HP, pancerz, kasa
      box(14, H - 64, 250, 50);
      const hpCol = me.hp > 50 ? '#fff' : me.hp > 20 ? '#ffcc33' : '#ff4444';
      textOut('✚', 28, H - 28, hpCol, 'bold 22px Segoe UI, sans-serif');
      textOut(String(me.hp), 54, H - 27, hpCol, 'bold 28px Segoe UI, sans-serif');
      textOut('⛨', 130, H - 28, '#9cc3ff', 'bold 22px Segoe UI, sans-serif');
      textOut(String(me.ar), 156, H - 27, '#9cc3ff', 'bold 28px Segoe UI, sans-serif');
      if (me.kit) textOut('🔧', 225, H - 29, '#fff', '20px Segoe UI, sans-serif');
      box(14, H - 104, 150, 34);
      const flashM = t < moneyFlash;
      textOut(ph === 'warmup' ? '$ ∞' : `$ ${me.$}`, 26, H - 80, flashM ? (moneyDelta >= 0 ? '#8fff8f' : '#ff8f8f') : '#8fd18f', 'bold 22px Segoe UI, sans-serif');
      if (flashM && ph !== 'warmup') textOut((moneyDelta >= 0 ? '+' : '') + moneyDelta, 170, H - 80, moneyDelta >= 0 ? '#8fff8f' : '#ff8f8f', 'bold 16px Segoe UI, sans-serif');
      if (me.buy) textOut('🛒 B – sklep', 26, H - 114, '#f0b429', '600 14px Segoe UI, sans-serif');

      // amunicja
      const cw = me.sl === 'p' ? me.pw : me.sl === 's' ? me.sw : null;
      box(W - 250, H - 64, 236, 50);
      if (cw) {
        const mag = WEAP[cw[0]].mag;
        textOut(String(cw[1]), W - 150, H - 25, cw[1] <= mag * 0.25 ? '#ff5050' : '#fff', 'bold 30px Segoe UI, sans-serif', 'right');
        textOut('/ ' + cw[2], W - 144, H - 26, '#bbb', 'bold 18px Segoe UI, sans-serif');
        textOut(WEAP[cw[0]].name, W - 26, H - 30, '#ddd', '600 14px Segoe UI, sans-serif', 'right');
        if (me.rl >= 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.2)'; ctx.fillRect(W - 240, H - 18, 216, 4);
          ctx.fillStyle = '#f0b429'; ctx.fillRect(W - 240, H - 18, 216 * clamp(me.rl, 0, 1), 4);
        }
      } else {
        const curName = me.sl === 'g' ? NADES[me.gs].name : me.sl === 'c4' ? 'Bomba C4' : 'Nóż';
        textOut(curName, W - 26, H - 30, '#ddd', '600 16px Segoe UI, sans-serif', 'right');
      }
      // lista broni
      const slots = [];
      if (me.pw) slots.push(['1', WEAP[me.pw[0]].name, 'p']);
      if (me.sw) slots.push(['2', WEAP[me.sw[0]].name, 's']);
      slots.push(['3', 'Nóż', 'k']);
      const gn = NADE_ORDER.map((k, i) => me.gr[i] ? `${NADE_SHORT[k]}${me.gr[i] > 1 ? '×' + me.gr[i] : ''}` : '').filter(Boolean);
      if (gn.length) slots.push(['4', gn.join(' · '), 'g']);
      if (me.c4) slots.push(['5', 'Bomba C4', 'c4']);
      let sy = H - 84 - slots.length * 26;
      for (const [k, name, s] of slots) {
        const act = me.sl === s;
        const label = s === 'g' && act ? `${gn.join(' · ')}  ▸ ${NADE_SHORT[me.gs]}` : name;
        ctx.font = '600 14px Segoe UI, sans-serif';
        const tw = ctx.measureText(label).width + 40;
        box(W - tw - 14, sy - 17, tw, 23, act ? 0.75 : 0.4);
        textOut(k, W - tw - 4, sy, act ? '#f0b429' : '#888', 'bold 14px Segoe UI, sans-serif');
        textOut(label, W - 24, sy, act ? '#fff' : '#aaa', '600 14px Segoe UI, sans-serif', 'right');
        sy += 26;
      }

      // akcje
      let hint = '';
      if (me.act) {
        const pr = clamp(me.act[1], 0, 1);
        const label = me.act[0] === 'plant' ? 'Podkładanie bomby...' : 'Rozbrajanie bomby...';
        box(W / 2 - 160, H * 0.68 - 26, 320, 50);
        textOut(label, W / 2, H * 0.68 - 6, '#fff', '600 15px Segoe UI, sans-serif', 'center');
        ctx.fillStyle = 'rgba(255,255,255,0.2)'; ctx.fillRect(W / 2 - 140, H * 0.68 + 6, 280, 8);
        ctx.fillStyle = me.act[0] === 'plant' ? '#ff5252' : '#4f8fe6'; ctx.fillRect(W / 2 - 140, H * 0.68 + 6, 280 * pr, 8);
      } else if (canPlantLocal()) hint = 'Przytrzymaj E, aby podłożyć bombę';
      else if (canDefuseLocal()) hint = 'Przytrzymaj E, aby rozbroić bombę' + (me.kit ? '' : ' (bez zestawu: 10 s)');
      else if (me.c4 && ph === 'live' && me.sl !== 'c4' && t % 8 < 3) hint = 'Masz bombę 💣 – zanieś ją na A lub B';
      if (hint) textOut(hint, W / 2, H * 0.68, '#ffeb3b', '600 16px Segoe UI, sans-serif', 'center');
    } else if (me && me.team) {
      const sp = specId !== null ? pname(specId) : null;
      box(W / 2 - 230, H - 70, 460, 50);
      textOut(ph === 'warmup' ? 'Odrodzenie za chwilę...' : 'Nie żyjesz – odrodzisz się w następnej rundzie',
        W / 2, H - 49, '#fff', '600 15px Segoe UI, sans-serif', 'center');
      textOut(sp ? `Obserwujesz: ${sp} (kliknij, by zmienić)` : 'Widok całej mapy', W / 2, H - 29, '#aaa', '13px Segoe UI, sans-serif', 'center');
    }
    if (bm && bm[0] === 3 && me && me.dp > 0 && !me.act) {
      box(W / 2 - 120, H * 0.75 - 18, 240, 30);
      ctx.fillStyle = '#4f8fe6'; ctx.fillRect(W / 2 - 110, H * 0.75 - 2, 220 * clamp(me.dp, 0, 1), 6);
      textOut('Trwa rozbrajanie', W / 2, H * 0.75 - 6, '#fff', '600 12px Segoe UI, sans-serif', 'center');
    }

    // komunikat środkowy
    if (centerMsg && t < centerMsg.until) {
      const a = clamp((centerMsg.until - t) / 0.4, 0, 1);
      ctx.globalAlpha = a;
      textOut(centerMsg.text, W / 2, H * 0.3, centerMsg.color, 'bold 40px Segoe UI, sans-serif', 'center');
      if (centerMsg.sub) textOut(centerMsg.sub, W / 2, H * 0.3 + 34, '#ddd', '600 18px Segoe UI, sans-serif', 'center');
      ctx.globalAlpha = 1;
    }
    if (disconnected) {
      box(W / 2 - 280, H / 2 - 30, 560, 60, 0.85);
      textOut('⚠ Utracono połączenie z serwerem – odśwież stronę (F5)', W / 2, H / 2 + 6, '#ff7b72', '600 18px Segoe UI, sans-serif', 'center');
    }
  }

  function drawCursor(t) {
    dmgInd = dmgInd.filter(d => t - d.t < 1.2);
    for (const d of dmgInd) {
      const a = 1 - (t - d.t) / 1.2;
      const ps = worldToScreen(L.x, L.y);
      ctx.strokeStyle = `rgba(255,40,40,${0.8 * a})`;
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(ps.x, ps.y, 70, d.a - 0.35, d.a + 0.35); ctx.stroke();
    }

    // celownik
    if (me && me.al && !anyUi()) {
      const ps = worldToScreen(L.x, L.y);
      const dist = Math.hypot(mouse.x - ps.x, mouse.y - ps.y);
      let gap = 4;
      if (me.sl === 'p' || me.sl === 's') gap = clamp(Math.tan(me.spr) * dist, 3, 140);
      const sc = me.sc;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4;
      const cross = () => {
        ctx.beginPath();
        ctx.moveTo(mouse.x - gap - 8, mouse.y); ctx.lineTo(mouse.x - gap, mouse.y);
        ctx.moveTo(mouse.x + gap, mouse.y); ctx.lineTo(mouse.x + gap + 8, mouse.y);
        ctx.moveTo(mouse.x, mouse.y - gap - 8); ctx.lineTo(mouse.x, mouse.y - gap);
        ctx.moveTo(mouse.x, mouse.y + gap); ctx.lineTo(mouse.x, mouse.y + gap + 8);
        ctx.stroke();
      };
      cross();
      ctx.strokeStyle = sc ? '#ff3030' : '#7dff7d'; ctx.lineWidth = 2;
      cross();
      if (sc) {
        ctx.strokeStyle = 'rgba(255,40,40,0.35)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(ps.x, ps.y); ctx.lineTo(mouse.x, mouse.y); ctx.stroke();
      }
      if (t < hitMark) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        ctx.beginPath();
        for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          ctx.moveTo(mouse.x + dx * 6, mouse.y + dy * 6); ctx.lineTo(mouse.x + dx * 12, mouse.y + dy * 12);
        }
        ctx.stroke();
      }
    } else if (!anyUi()) {
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 3, 0, Math.PI * 2); ctx.fill();
    }
  }

  function worldToScreen(x, y) {
    return { x: (x - cam.x) * cam.s + innerWidth / 2, y: (y - cam.y) * cam.s + innerHeight / 2 };
  }

  // ------------------------------------------------------------ pętla
  function updateFx(dt, t, ip) {
    for (const p of parts) {
      p.t += dt;
      const f = Math.exp(-p.drag * dt);
      p.vx *= f; p.vy *= f;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    parts = parts.filter(p => p.t < p.life);
    for (const p of ip.pl.values()) {
      let x = p.x, y = p.y;
      if (p.id === myId && me && me.al) { x = L.x; y = L.y; }
      const ft = footTrack.get(p.id) || { x, y, acc: 0 };
      const d = Math.hypot(x - ft.x, y - ft.y);
      if (p.alive && d < 50 && d / Math.max(dt, 1e-3) > 140) {
        ft.acc += d;
        if (ft.acc > 58) {
          ft.acc = 0;
          const mine = p.id === myId;
          sndAt(x, y, (v, pan) => noise(0.07, v * (mine ? 0.06 : 0.22), 700, pan, 'lowpass'), 1100);
        }
      }
      ft.x = x; ft.y = y;
      footTrack.set(p.id, ft);
    }
    const bm = last.bm;
    if (bm && bm[0] === 3) {
      const interval = clamp(bm[3] / C.bombTime, 0.1, 1) * 1.0;
      if (t - lastBeep > interval) {
        lastBeep = t;
        sndAt(bm[1], bm[2], (v, pan) => tone(bm[3] < 2 ? 1600 : 1250, 0.08, 0.06 + v * 0.18, 'square', null, pan), 2400);
      }
    }
  }

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const w = innerWidth, h = innerHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = fog.width = Math.round(w * dpr);
      canvas.height = fog.height = Math.round(h * dpr);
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
    ctx.fillStyle = '#1a1712';
    ctx.fillRect(0, 0, W, H);
    if (!last || !mapCanvas) {
      if (joined) textOut('Ładowanie...', W / 2, H / 2, '#aaa', '20px Segoe UI, sans-serif', 'center');
      return;
    }
    const ip = interp();
    interpCache = ip;
    updateLocal(dt);

    const v = viewer();
    const alive = me && me.al;
    let s = Math.max(W / 1300, H / 820);
    let tx, ty;
    if (v) { tx = v.x; ty = v.y; } else {
      tx = MW * TILE / 2; ty = MH * TILE / 2;
      s = Math.min(W / (MW * TILE + 60), H / (MH * TILE + 60));
    }
    if (alive && me.sc) s *= 0.72;
    let wox = 0, woy = 0;
    if (alive && !anyUi()) {
      const f = me.sc ? 0.5 : 0.2;
      wox = (mouse.x - W / 2) / s * f; woy = (mouse.y - H / 2) / s * f;
    }
    const kk = Math.min(1, dt * 8);
    cam.ox += (wox - cam.ox) * kk; cam.oy += (woy - cam.oy) * kk;
    cam.s += (s - cam.s) * Math.min(1, dt * 10);
    cam.shake *= Math.exp(-dt * 10);
    cam.x = tx + cam.ox + (Math.random() - 0.5) * cam.shake;
    cam.y = ty + cam.oy + (Math.random() - 0.5) * cam.shake;

    if (alive) {
      const ps = worldToScreen(L.x, L.y);
      if (!anyUi()) L.a = Math.atan2(mouse.y - ps.y, mouse.x - ps.x);
    }
    sendInput(false);
    updateFx(dt, t, ip);

    const sc = cam.s;
    const setWorld = c => c.setTransform(dpr * sc, 0, 0, dpr * sc, dpr * (W / 2 - cam.x * sc), dpr * (H / 2 - cam.y * sc));
    setWorld(ctx);
    drawWorld(ip, v, t);

    if (v) {
      fctx.setTransform(1, 0, 0, 1, 0, 0);
      fctx.globalCompositeOperation = 'source-over';
      fctx.clearRect(0, 0, fog.width, fog.height);
      fctx.fillStyle = 'rgba(6,6,10,0.7)';
      fctx.fillRect(0, 0, fog.width, fog.height);
      fctx.globalCompositeOperation = 'destination-out';
      setWorld(fctx);
      const pts = visPoly(v);
      fctx.beginPath();
      fctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) fctx.lineTo(pts[i], pts[i + 1]);
      fctx.closePath();
      fctx.fillStyle = '#000';
      fctx.fill();
      fctx.globalCompositeOperation = 'source-over';
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(fog, 0, 0);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (alive && flashEnd > t) {
      const rem = flashEnd - t;
      const a = clamp(rem / Math.max(0.5, flashDur * 0.55), 0, 1);
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (alive && me.hp < 30) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.7);
      g.addColorStop(0, 'rgba(120,0,0,0)');
      g.addColorStop(1, `rgba(120,0,0,${0.35 + 0.1 * Math.sin(t * 5)})`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    const u = clamp(Math.min(W / 1366, H / 768), 0.35, 1.6);
    ctx.setTransform(dpr * u, 0, 0, dpr * u, 0, 0);
    drawHUD(ip, v, W / u, H / u, t);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawCursor(t);
  }

  requestAnimationFrame(frame);
})();
