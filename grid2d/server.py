#!/usr/bin/env python3
"""GRID 2D LAN - wyścigi samochodowe 2D w sieci lokalnej (tylko biblioteka standardowa Pythona).

Uruchomienie:
  python server.py             serwer w sieci lokalnej (port 8002)
  python server.py 8080        inny port
  python server.py --local     tylko ten komputer (test)
"""
import asyncio
import base64
import hashlib
import json
import math
import os
import random
import socket
import struct
import sys
import time

_ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
LOCAL_ONLY = "--local" in sys.argv[1:]
PORT = int(_ARGS[0]) if _ARGS else int(os.environ.get("PORT", "8002"))
STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

TICK_RATE = 60
DT = 1.0 / TICK_RATE
SEND_EVERY = 2
SPACING = 20.0
WALL_THICK = 14
MAX_CARS = 12
MAX_HUMANS = 8
COUNTDOWN = 4.0
FINISH_TIMEOUT = 30.0
RESULTS_TIME = 12.0
GHOST_TIME = 2.5
HIT_COOLDOWN = 0.25
GAP_MARKS = 20

CARS = {
    "hatch": dict(name="Kompakt GTI", accel=520, top=830, brake=1150, grip=7.5, steer=2.7, mass=1.0, dur=1.0,
                  offroad=0.6, len=42, wid=21, desc="Zwinny i wybaczający błędy"),
    "muscle": dict(name="Muscle V8", accel=640, top=905, brake=1000, grip=4.6, steer=2.3, mass=1.45, dur=0.85,
                   offroad=0.5, len=48, wid=23, desc="Ogromna moc, tył lubi uciekać"),
    "rally": dict(name="Rajdówka 4x4", accel=560, top=850, brake=1150, grip=7.0, steer=2.8, mass=1.1, dur=0.75,
                  offroad=0.85, len=43, wid=22, desc="Świetna poza torem i wytrzymała"),
    "gt": dict(name="Supersamochód GT", accel=665, top=980, brake=1250, grip=8.0, steer=2.5, mass=1.15, dur=1.35,
               offroad=0.45, len=47, wid=23, desc="Bardzo szybki, ale delikatny"),
    "formula": dict(name="Bolid wyścigowy", accel=730, top=1050, brake=1450, grip=10.0, steer=2.9, mass=0.7,
                    dur=1.5, offroad=0.35, len=50, wid=20, desc="Najszybszy, ale rozpada się od dotyku"),
    "truck": dict(name="Pickup", accel=460, top=790, brake=950, grip=5.8, steer=2.1, mass=1.9, dur=0.55,
                  offroad=0.8, len=52, wid=25, desc="Wolny czołg – taranuje rywali"),
}
COLORS = ["#e53935", "#1e88e5", "#43a047", "#fdd835", "#8e24aa", "#fb8c00", "#00acc1", "#f06292",
          "#eeeeee", "#212121", "#6d4c41", "#c0ca33"]
AI_NAMES = ["Kowalski", "Nowak", "Wiśniewski", "Wójcik", "Kamiński", "Lewandowski", "Zieliński", "Szymański",
            "Woźniak", "Dąbrowski", "Kozłowski", "Jankowski", "Mazur", "Krawczyk"]
DIFFICULTY = {"easy": 0.8, "medium": 0.9, "hard": 0.98}

TRACK_DEFS = [
    dict(name="Tor Słoneczny", theme="grass", halfW=95, runoff=80, kind="spline", start=(600, 1900),
         ctrl=[(600, 2600), (600, 1200), (900, 700), (1600, 600), (2200, 900), (2600, 1500), (3200, 1600),
               (3700, 1000), (4300, 800), (4700, 1200), (4600, 2000), (4000, 2300), (3400, 2200),
               (2900, 2600), (2000, 2800), (1200, 2900)]),
    dict(name="Ulice Miasta", theme="city", halfW=78, runoff=14, kind="fillet", r=230, start=(1500, 400),
         ctrl=[(400, 400), (3000, 400), (3000, 1200), (2200, 1200), (2200, 2000), (3600, 2000), (3600, 2800),
               (400, 2800)]),
    dict(name="Leśna Serpentyna", theme="forest", halfW=82, runoff=55, kind="spline", start=(500, 1700),
         ctrl=[(500, 2400), (500, 900), (900, 450), (1500, 500), (1700, 1000), (1450, 1500), (1750, 1950),
               (2400, 1900), (2600, 1300), (2500, 700), (3000, 400), (3700, 600), (3900, 1300), (3500, 1900),
               (3800, 2500), (3300, 3000), (2400, 2900), (1500, 3000), (800, 2900)]),
]


# ---------------------------------------------------------------- tory
def _cr_point(p0, p1, p2, p3, t):
    def tj(ti, a, b):
        return ti + max(1e-6, math.hypot(b[0] - a[0], b[1] - a[1])) ** 0.5
    t0 = 0.0
    t1 = tj(t0, p0, p1)
    t2 = tj(t1, p1, p2)
    t3 = tj(t2, p2, p3)
    tt = t1 + (t2 - t1) * t

    def mix(a, b, ta, tb):
        k = (tt - ta) / (tb - ta)
        return (a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k)
    a1 = mix(p0, p1, t0, t1)
    a2 = mix(p1, p2, t1, t2)
    a3 = mix(p2, p3, t2, t3)
    b1 = mix(a1, a2, t0, t2)
    b2 = mix(a2, a3, t1, t3)
    return mix(b1, b2, t1, t2)


def _spline(ctrl):
    out = []
    n = len(ctrl)
    for i in range(n):
        p0, p1, p2, p3 = ctrl[i - 1], ctrl[i], ctrl[(i + 1) % n], ctrl[(i + 2) % n]
        steps = max(8, int(math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 5))
        for k in range(steps):
            out.append(_cr_point(p0, p1, p2, p3, k / steps))
    return out


def _fillet(verts, r):
    out = []
    n = len(verts)
    for i in range(n):
        pp, p, pn = verts[i - 1], verts[i], verts[(i + 1) % n]
        d1 = math.hypot(p[0] - pp[0], p[1] - pp[1])
        d2 = math.hypot(pn[0] - p[0], pn[1] - p[1])
        a = (p[0] - (p[0] - pp[0]) / d1 * r, p[1] - (p[1] - pp[1]) / d1 * r)
        b = (p[0] + (pn[0] - p[0]) / d2 * r, p[1] + (pn[1] - p[1]) / d2 * r)
        for k in range(40):
            t = k / 40
            out.append(((1 - t) ** 2 * a[0] + 2 * (1 - t) * t * p[0] + t * t * b[0],
                        (1 - t) ** 2 * a[1] + 2 * (1 - t) * t * p[1] + t * t * b[1]))
        nxt = verts[(i + 1) % n]
        a_next = (nxt[0] - (nxt[0] - p[0]) / d2 * r, nxt[1] - (nxt[1] - p[1]) / d2 * r)
        seg = math.hypot(a_next[0] - b[0], a_next[1] - b[1])
        steps = max(1, int(seg / 5))
        for k in range(steps):
            t = k / steps
            out.append((b[0] + (a_next[0] - b[0]) * t, b[1] + (a_next[1] - b[1]) * t))
    return out


def _resample(dense, spacing):
    n = len(dense)
    cum = [0.0]
    for i in range(n):
        a, b = dense[i], dense[(i + 1) % n]
        cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    total = cum[-1]
    count = max(16, int(round(total / spacing)))
    step = total / count
    out = []
    j = 0
    for k in range(count):
        s = k * step
        while cum[j + 1] < s:
            j += 1
        a, b = dense[j], dense[(j + 1) % n]
        seg = cum[j + 1] - cum[j]
        t = 0.0 if seg < 1e-9 else (s - cum[j]) / seg
        out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


class Track:
    def __init__(self, tid, d):
        self.id = tid
        self.name = d["name"]
        self.theme = d["theme"]
        self.halfW = d["halfW"]
        self.runoff = d["runoff"]
        dense = _spline(d["ctrl"]) if d["kind"] == "spline" else _fillet(d["ctrl"], d["r"])
        pts = _resample(dense, SPACING)
        sx, sy = d["start"]
        i0 = min(range(len(pts)), key=lambda i: (pts[i][0] - sx) ** 2 + (pts[i][1] - sy) ** 2)
        self.pts = pts[i0:] + pts[:i0]
        n = self.n = len(self.pts)
        self.seg = []
        self.tan = []
        self.cum = [0.0]
        for i in range(n):
            a, b = self.pts[i], self.pts[(i + 1) % n]
            ln = math.hypot(b[0] - a[0], b[1] - a[1])
            self.seg.append(ln)
            self.tan.append(((b[0] - a[0]) / ln, (b[1] - a[1]) / ln))
            self.cum.append(self.cum[-1] + ln)
        self.L = self.cum[-1]
        self.limit = self.halfW + self.runoff
        self.radius = []
        for i in range(n):
            a, b, c = self.pts[i - 4], self.pts[i], self.pts[(i + 4) % n]
            ab = math.hypot(b[0] - a[0], b[1] - a[1])
            bc = math.hypot(c[0] - b[0], c[1] - b[1])
            ca = math.hypot(a[0] - c[0], a[1] - c[1])
            area2 = abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
            self.radius.append(1e5 if area2 < 1e-6 else ab * bc * ca / (2 * area2))
        self.vmax_cache = {}

    def to_json(self):
        return {"id": self.id, "name": self.name, "theme": self.theme, "halfW": self.halfW, "runoff": self.runoff,
                "wall": WALL_THICK, "pts": [round(v, 1) for p in self.pts for v in p]}

    def locate(self, x, y, hint=None):
        """Zwraca (indeks, s, odsunięcie_boczne, tx, ty) dla najbliższego punktu osi toru."""
        n = self.n
        pts = self.pts
        if hint is None:
            rng = range(n)
        else:
            rng = [(hint + k) % n for k in range(-24, 25)]
        bi, bd = 0, math.inf
        for i in rng:
            p = pts[i]
            d = (p[0] - x) ** 2 + (p[1] - y) ** 2
            if d < bd:
                bi, bd = i, d
        best = None
        for j in ((bi - 1) % n, bi):
            ax, ay = pts[j]
            tx, ty = self.tan[j]
            t = max(0.0, min(self.seg[j], (x - ax) * tx + (y - ay) * ty))
            qx, qy = ax + tx * t, ay + ty * t
            d2 = (x - qx) ** 2 + (y - qy) ** 2
            if best is None or d2 < best[0]:
                side = tx * (y - ay) - ty * (x - ax)
                best = (d2, (self.cum[j] + t) % self.L, math.copysign(math.sqrt(d2), side), tx, ty)
        if hint is not None and abs(best[2]) > self.limit * 2.5:
            return self.locate(x, y, None)
        return bi, best[1], best[2], best[3], best[4]

    def point_at(self, s, lateral=0.0):
        s %= self.L
        lo, hi = 0, self.n - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if self.cum[mid] <= s:
                lo = mid
            else:
                hi = mid - 1
        j = lo
        tx, ty = self.tan[j]
        t = s - self.cum[j]
        ax, ay = self.pts[j]
        return ax + tx * t - ty * lateral, ay + ty * t + tx * lateral, math.atan2(ty, tx), j

    def vmax(self, model, skill):
        key = (model, round(skill, 3))
        v = self.vmax_cache.get(key)
        if v is None:
            spec = CARS[model]
            S, T = spec["steer"], spec["top"]
            safety = 0.86 if self.runoff >= 40 else 0.76
            v = []
            for r in self.radius:
                lim = r * S / (1 + 0.45 * r * S / T) * safety * skill
                v.append(min(T, lim))
            self.vmax_cache[key] = v
        return v


TRACKS = [Track(i, d) for i, d in enumerate(TRACK_DEFS)]


# ---------------------------------------------------------------- fizyka samochodu (taka sama jak w game.js)
def angdiff(a, b):
    return (a - b + math.pi) % (2 * math.pi) - math.pi


def add_damage(car, comp, amount, spec):
    amount *= spec["dur"]
    if amount <= 0:
        return
    i = {"e": 0, "s": 1, "b": 2}[comp]
    car.dmg[i] = min(100.0, car.dmg[i] + amount)
    if comp != "b":
        car.dmg[2] = min(100.0, car.dmg[2] + amount * 0.6)


def car_step(c, spec, inp, track, dt):
    """Jeden krok fizyki. inp = (gaz, hamulec, skręt, ręczny). Zwraca siłę uderzenia w bandę (0 gdy brak)."""
    throttle, brake, steer, hb = inp
    bi, s, d, tx, ty = track.locate(c.x, c.y, c.idx)
    c.idx = bi
    on_track = abs(d) <= track.halfW + 4
    e, su, b = c.dmg
    eng = 0.2 if e >= 100 else 1 - 0.55 * e / 100
    top = spec["top"] * (1 - 0.4 * min(e, 100) / 100) * (1 if on_track else spec["offroad"])
    ch, sh = math.cos(c.h), math.sin(c.h)
    speed = math.hypot(c.vx, c.vy)
    if speed > 5:
        va = math.atan2(c.vy, c.vx)
        vf_sign = 1 if (c.vx * ch + c.vy * sh) >= 0 else -1
        ref = c.h if vf_sign > 0 else c.h + math.pi
        slip = angdiff(ref, va)
        grip = spec["grip"] * (1 - 0.35 * su / 100) * (1 if on_track else 0.6)
        if hb:
            grip *= 0.22
        va += slip * (1 - math.exp(-grip * dt))
        speed *= 1 - min(0.5, abs(math.sin(slip))) * 1.6 * dt
        c.vx, c.vy = math.cos(va) * speed, math.sin(va) * speed
    vf = c.vx * ch + c.vy * sh
    nvf = vf
    if throttle > 0:
        if nvf < 0:
            nvf = min(0.0, nvf + spec["brake"] * throttle * dt)
        elif nvf < top:
            nvf += spec["accel"] * eng * throttle * max(0.0, 1 - (nvf / top) ** 2) * dt
    if nvf > top:
        nvf -= (nvf - top) * 2.0 * dt
    if brake > 0:
        if nvf > 5:
            nvf = max(0.0, nvf - spec["brake"] * brake * dt)
        else:
            nvf = max(-top * 0.35, nvf - spec["accel"] * 0.6 * eng * brake * dt)
    drag = 0.12 + (0 if on_track else 0.9) + 0.25 * b / 100
    nvf -= nvf * drag * dt
    if throttle == 0 and brake == 0:
        nvf -= math.copysign(min(abs(nvf), 50 * dt), nvf)
    if hb:
        nvf -= math.copysign(min(abs(nvf), 380 * dt), nvf)
    c.vx += ch * (nvf - vf)
    c.vy += sh * (nvf - vf)
    speed_f = min(1.0, abs(nvf) / 120)
    hs = 1 - 0.45 * min(1.0, abs(nvf) / spec["top"])
    pull = c.pull * su / 100 * 0.3 if abs(nvf) > 50 else 0
    turn = max(-1.0, min(1.0, steer + pull)) * spec["steer"] * speed_f * hs * (1 if nvf >= 0 else -1)
    if hb:
        turn *= 1.35
    c.h += (turn + c.spin) * dt
    c.spin *= math.exp(-3 * dt)
    c.x += c.vx * dt
    c.y += c.vy * dt
    return wall_collide(c, spec, track)


def wall_collide(c, spec, track):
    bi, s, d, tx, ty = track.locate(c.x, c.y, c.idx)
    c.idx = bi
    lim = track.limit - spec["wid"] * 0.5
    if abs(d) <= lim:
        return 0.0
    sg = 1 if d > 0 else -1
    nx, ny = -ty * sg, tx * sg
    pen = abs(d) - lim
    c.x -= nx * pen
    c.y -= ny * pen
    vn = c.vx * nx + c.vy * ny
    if vn <= 0:
        return 0.0
    c.vx -= 1.35 * vn * nx
    c.vy -= 1.35 * vn * ny
    f = min(0.5, vn / 600)
    c.vx *= 1 - f
    c.vy *= 1 - f
    fx, fy = math.cos(c.h), math.sin(c.h)
    along = fx * nx + fy * ny
    if vn > 90:
        amount = (vn - 90) * 0.04
        comp = "e" if along > 0.6 else ("b" if along < -0.6 else "s")
        add_damage(c, comp, amount, spec)
    c.spin += max(-3.0, min(3.0, (fx * ny - fy * nx) * vn * 0.004))
    return vn


# ---------------------------------------------------------------- uczestnicy
class Player:
    def __init__(self, pid, name, conn):
        self.id, self.name, self.conn = pid, name, conn
        self.car = "hatch"
        self.color = COLORS[0]
        self.ready = False
        self.car_id = None


class Car:
    def __init__(self, cid, name, model, color, owner):
        self.id, self.name, self.model, self.color, self.owner = cid, name, model, color, owner
        self.x = self.y = self.h = 0.0
        self.vx = self.vy = self.spin = 0.0
        self.dmg = [0.0, 0.0, 0.0]
        self.pull = random.choice((-1, 1))
        self.idx = None
        self.flags = 0
        self.s_prev = 0.0
        self.P = 0.0
        self.maxP = 0.0
        self.laps_done = -1
        self.lap_start = 0.0
        self.last_lap = None
        self.best_lap = None
        self.finish = None
        self.ghost_until = 0.0
        self.marks = {}
        self.inp = (0, 0, 0, 0)
        self.skill = 1.0
        self.lane = 0.0
        self.lane_target = 0.0
        self.lane_until = 0.0
        self.stuck = 0.0
        self.hit_until = {}


class Game:
    def __init__(self):
        self.players = {}
        self.next_id = 1
        self.time = 0.0
        self.tick_no = 0
        self.phase = "lobby"
        self.phase_end = None
        self.settings = {"track": 0, "laps": 3, "ai": 5, "diff": "medium"}
        self.cars = {}
        self.track = TRACKS[0]
        self.race_id = 0
        self.race_start = 0.0
        self.first_finish = None
        self.events = []
        self.urls = []
        self.results = None
        self.next_car_id = 1000

    def ev(self, **kw):
        self.events.append(kw)

    # ------------------------------------------------ lobby
    def add_player(self, name, conn):
        if len(self.players) >= MAX_HUMANS:
            return None
        name = " ".join(str(name).split())[:16] or f"Kierowca {self.next_id}"
        p = Player(self.next_id, name, conn)
        self.next_id += 1
        used = {q.color for q in self.players.values()}
        p.color = next((c for c in COLORS if c not in used), COLORS[0])
        self.players[p.id] = p
        self.ev(k="join", n=p.name)
        return p

    def remove_player(self, pid):
        p = self.players.pop(pid, None)
        if not p:
            return
        self.ev(k="leave", n=p.name)
        if p.car_id in self.cars:
            del self.cars[p.car_id]
        if not self.players:
            self.to_lobby()

    def lobby_msg(self, p, data):
        k = data.get("t")
        if k == "car" and data.get("m") in CARS:
            p.car = data["m"]
        elif k == "color" and data.get("c") in COLORS:
            p.color = data["c"]
        elif k == "ready" and self.phase == "lobby":
            p.ready = bool(data.get("v"))
        elif k == "set" and self.phase == "lobby":
            s = self.settings
            if isinstance(data.get("track"), int) and 0 <= data["track"] < len(TRACKS):
                s["track"] = data["track"]
            if isinstance(data.get("laps"), int):
                s["laps"] = max(1, min(10, data["laps"]))
            if isinstance(data.get("ai"), int):
                s["ai"] = max(0, min(MAX_CARS - 1, data["ai"]))
            if data.get("diff") in DIFFICULTY:
                s["diff"] = data["diff"]

    def to_lobby(self):
        self.phase, self.phase_end = "lobby", None
        self.cars = {}
        self.first_finish = None
        for p in self.players.values():
            p.ready = False
            p.car_id = None

    # ------------------------------------------------ wyścig
    def start_race(self):
        self.race_id += 1
        self.track = TRACKS[self.settings["track"]]
        self.cars = {}
        self.first_finish = None
        self.results = None
        entries = []
        for p in self.players.values():
            c = Car(p.id, p.name, p.car, p.color, p.id)
            p.car_id = c.id
            entries.append(c)
        n_ai = min(self.settings["ai"], MAX_CARS - len(entries))
        names = random.sample(AI_NAMES, min(n_ai, len(AI_NAMES)))
        used_colors = [c.color for c in entries]
        skill = DIFFICULTY[self.settings["diff"]]
        for i in range(n_ai):
            free = [c for c in COLORS if c not in used_colors] or COLORS
            color = random.choice(free)
            used_colors.append(color)
            c = Car(self.next_car_id, names[i] if i < len(names) else f"AI {i + 1}",
                    random.choice(list(CARS)), color, None)
            self.next_car_id += 1
            c.skill = skill * random.uniform(0.97, 1.03)
            c.lane = c.lane_target = random.uniform(-0.3, 0.3)
            entries.append(c)
        random.shuffle(entries)
        tr = self.track
        grid = []
        for i, c in enumerate(entries):
            back = 90 + i * 58
            lat = (-1 if i % 2 == 0 else 1) * tr.halfW * 0.42
            x, y, h, j = tr.point_at(tr.L - back, lat)
            c.x, c.y, c.h, c.idx = x, y, h, j
            c.s_prev = tr.L - back
            c.P = c.maxP = -back
            self.cars[c.id] = c
            grid.append({"id": c.id, "name": c.name, "model": c.model, "color": c.color, "x": round(x, 1),
                         "y": round(y, 1), "h": round(h, 4), "human": c.owner or 0, "pull": c.pull})
        self.phase, self.phase_end = "countdown", self.time + COUNTDOWN
        msg = json.dumps({"t": "race", "rid": self.race_id, "track": tr.id, "laps": self.settings["laps"],
                          "grid": grid}, separators=(",", ":"))
        for p in self.players.values():
            p.conn.send(msg)
        self.ev(k="countdown")

    def ranking(self):
        cars = list(self.cars.values())
        return sorted(cars, key=lambda c: (0, c.finish) if c.finish is not None else (1, -c.P))

    def update_progress(self, c):
        tr = self.track
        bi, s, d, tx, ty = tr.locate(c.x, c.y, c.idx)
        c.idx = bi
        ds = s - c.s_prev
        if ds > tr.L / 2:
            ds -= tr.L
        elif ds < -tr.L / 2:
            ds += tr.L
        c.P += ds
        c.s_prev = s
        if self.phase != "race":
            return
        if c.P > c.maxP:
            mark = int(c.P // (tr.L / GAP_MARKS))
            if mark >= 0 and mark not in c.marks:
                c.marks[mark] = self.time
            c.maxP = c.P
        done = int(math.floor(c.maxP / tr.L))
        if done > c.laps_done and c.finish is None:
            if done >= 1:
                lap = self.time - c.lap_start
                c.last_lap = lap
                if c.best_lap is None or lap < c.best_lap:
                    c.best_lap = lap
                c.lap_start = self.time
                self.ev(k="lap", c=c.id, n=done, t=round(lap, 3))
            c.laps_done = done
            if done >= self.settings["laps"]:
                c.finish = self.time - self.race_start
                pos = 1 + sum(1 for o in self.cars.values() if o.finish is not None and o is not c)
                self.ev(k="finish", c=c.id, pos=pos, t=round(c.finish, 3))
                if self.first_finish is None:
                    self.first_finish = self.time

    def reset_car(self, c):
        tr = self.track
        bi, s, d, tx, ty = tr.locate(c.x, c.y, c.idx)
        x, y, h, j = tr.point_at(s, 0)
        c.x, c.y, c.h, c.idx = x, y, h, j
        c.vx = c.vy = c.spin = 0.0
        c.ghost_until = self.time + GHOST_TIME

    # ------------------------------------------------ AI
    def ai_drive(self, c):
        tr = self.track
        spec = CARS[c.model]
        if self.phase != "race":
            c.inp = (0, 1, 0, 0)
            return
        speed = math.hypot(c.vx, c.vy)
        if self.time > c.lane_until:
            c.lane_target = c.lane_target * 0.995
        c.lane += (c.lane_target - c.lane) * min(1.0, 1.5 * DT)
        ch, sh = math.cos(c.h), math.sin(c.h)
        for o in self.cars.values():
            if o is c:
                continue
            dx, dy = o.x - c.x, o.y - c.y
            fx = dx * ch + dy * sh
            fy = -dx * sh + dy * ch
            if 0 < fx < 230 and abs(fy) < 34:
                ospeed = o.vx * ch + o.vy * sh
                if ospeed < speed - 25 or fx < 70:
                    side = 1 if fy < 0 else -1
                    c.lane_target = max(-0.62, min(0.62, c.lane + side * 0.55))
                    c.lane_until = self.time + 1.6
                    break
        look = 70 + speed * 0.42
        n = tr.n
        it = (c.idx + int(look / SPACING)) % n
        nx, ny = -tr.tan[it][1], tr.tan[it][0]
        px, py = tr.pts[it]
        lat = c.lane * tr.halfW
        tx, ty = px + nx * lat, py + ny * lat
        err = angdiff(math.atan2(ty - c.y, tx - c.x), c.h)
        steer = max(-1.0, min(1.0, err * 2.4))
        vm = tr.vmax(c.model, c.skill)
        brk = spec["brake"] * 0.6
        vt = spec["top"] * (1 - 0.4 * c.dmg[0] / 100)
        for k in range(0, 70, 2):
            j = (c.idx + k) % n
            dist = k * SPACING
            vt = min(vt, math.sqrt(vm[j] ** 2 + 2 * brk * dist))
        vt *= 1 - 0.15 * c.dmg[1] / 100
        vf = c.vx * ch + c.vy * sh
        if vf < vt * 0.98:
            inp = (1.0, 0.0, steer, 0)
        elif vf > vt + 25:
            inp = (0.0, min(1.0, (vf - vt) / 150), steer, 0)
        else:
            inp = (0.45, 0.0, steer, 0)
        c.inp = inp
        if speed < 25:
            c.stuck += DT
            if c.stuck > 2.5:
                c.stuck = 0.0
                self.reset_car(c)
                self.ev(k="reset", c=c.id)
        else:
            c.stuck = 0.0

    # ------------------------------------------------ kolizje samochodów
    def car_collisions(self):
        cars = [c for c in self.cars.values() if self.time >= c.ghost_until]
        hits = {}
        for i in range(len(cars)):
            a = cars[i]
            sa = CARS[a.model]
            for j in range(i + 1, len(cars)):
                b = cars[j]
                sb = CARS[b.model]
                if (a.x - b.x) ** 2 + (a.y - b.y) ** 2 > 70 ** 2:
                    continue
                if a.hit_until.get(b.id, 0) > self.time:
                    continue
                best = None
                for ka in (-1, 1):
                    ax = a.x + math.cos(a.h) * sa["len"] * 0.25 * ka
                    ay = a.y + math.sin(a.h) * sa["len"] * 0.25 * ka
                    for kb in (-1, 1):
                        bx = b.x + math.cos(b.h) * sb["len"] * 0.25 * kb
                        by = b.y + math.sin(b.h) * sb["len"] * 0.25 * kb
                        rr = sa["wid"] * 0.55 + sb["wid"] * 0.55
                        d = math.hypot(ax - bx, ay - by)
                        if d < rr and (best is None or rr - d > best[0]):
                            best = (rr - d, ax, ay, bx, by, d)
                if not best:
                    continue
                pen, ax, ay, bx, by, d = best
                if d < 1e-6:
                    nx, ny = 1.0, 0.0
                else:
                    nx, ny = (ax - bx) / d, (ay - by) / d
                ma, mb = sa["mass"], sb["mass"]
                vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny
                if vrel >= 0:
                    push = pen / 2
                    self.apply_hit(hits, a, nx * push * mb / (ma + mb) * 2, ny * push * mb / (ma + mb) * 2, 0, 0, 0, None)
                    self.apply_hit(hits, b, -nx * push * ma / (ma + mb) * 2, -ny * push * ma / (ma + mb) * 2, 0, 0, 0, None)
                    continue
                jimp = -(1 + 0.3) * vrel / (1 / ma + 1 / mb)
                cx, cy = (ax + bx) / 2, (ay + by) / 2
                impact = -vrel
                for car, spec, m, sgn, om in ((a, sa, ma, 1, mb), (b, sb, mb, -1, ma)):
                    dvx, dvy = sgn * jimp / m * nx, sgn * jimp / m * ny
                    rx, ry = cx - car.x, cy - car.y
                    spin = (rx * dvy - ry * dvx) * 0.012
                    dpx = sgn * nx * pen * om / (ma + mb)
                    dpy = sgn * ny * pen * om / (ma + mb)
                    comp = None
                    amount = 0.0
                    if impact > 80:
                        fx, fy = math.cos(car.h), math.sin(car.h)
                        local = (rx * fx + ry * fy) / (spec["len"] * 0.5)
                        comp = "e" if local > 0.35 else ("b" if local < -0.35 else "s")
                        amount = (impact - 80) * 0.035 * math.sqrt(om / m)
                    self.apply_hit(hits, car, dpx, dpy, dvx, dvy, spin, (comp, amount) if comp else None)
                a.hit_until[b.id] = self.time + HIT_COOLDOWN
                b.hit_until[a.id] = self.time + HIT_COOLDOWN
                if impact > 40:
                    self.ev(k="crash", x=round(cx, 1), y=round(cy, 1), p=round(impact))
        for car, h in hits.items():
            if car.owner is None:
                car.x += h["px"]
                car.y += h["py"]
                car.vx += h["vx"]
                car.vy += h["vy"]
                car.spin += h["sp"]
                for comp, amount in h["dm"]:
                    add_damage(car, comp, amount, CARS[car.model])
            else:
                p = self.players.get(car.owner)
                if p:
                    dm = {"e": 0.0, "s": 0.0, "b": 0.0}
                    for comp, amount in h["dm"]:
                        dm[comp] += amount
                    p.conn.send(json.dumps({"t": "hit", "rid": self.race_id, "px": round(h["px"], 2),
                                            "py": round(h["py"], 2), "vx": round(h["vx"], 2),
                                            "vy": round(h["vy"], 2), "sp": round(h["sp"], 3),
                                            "de": round(dm["e"], 2), "ds": round(dm["s"], 2),
                                            "db": round(dm["b"], 2)}, separators=(",", ":")))
                car.x += h["px"]
                car.y += h["py"]
                car.vx += h["vx"]
                car.vy += h["vy"]

    @staticmethod
    def apply_hit(hits, car, px, py, vx, vy, sp, dm):
        h = hits.setdefault(car, {"px": 0.0, "py": 0.0, "vx": 0.0, "vy": 0.0, "sp": 0.0, "dm": []})
        h["px"] += px
        h["py"] += py
        h["vx"] += vx
        h["vy"] += vy
        h["sp"] += sp
        if dm:
            h["dm"].append(dm)

    # ------------------------------------------------ pętla
    def update(self):
        self.time += DT
        self.tick_no += 1
        if not self.players:
            return
        if self.phase == "lobby":
            if all(p.ready for p in self.players.values()):
                self.start_race()
            return
        if self.phase == "countdown" and self.time >= self.phase_end:
            self.phase, self.phase_end = "race", None
            self.race_start = self.time
            for c in self.cars.values():
                c.lap_start = self.time
            self.ev(k="go")
        tr = self.track
        for c in list(self.cars.values()):
            if c.owner is None:
                self.ai_drive(c)
                spec = CARS[c.model]
                if self.phase == "countdown":
                    continue
                impact = car_step(c, spec, c.inp, tr, DT)
                if impact > 90:
                    self.ev(k="wall", x=round(c.x, 1), y=round(c.y, 1), p=round(impact))
                c.flags = (1 if c.inp[1] > 0 else 0) | (2 if self.time < c.ghost_until else 0) | \
                          (4 if c.finish is not None else 0)
            else:
                c.flags = (c.flags & ~4) | (4 if c.finish is not None else 0)
        if self.phase in ("race", "results"):
            self.car_collisions()
        for c in self.cars.values():
            self.update_progress(c)
        if self.phase == "race":
            unfinished = [c for c in self.cars.values() if c.finish is None]
            humans_racing = [c for c in self.cars.values() if c.owner is not None]
            if not unfinished or (self.first_finish is not None and self.time - self.first_finish > FINISH_TIMEOUT) \
                    or not humans_racing:
                self.end_race()
        elif self.phase == "results" and self.time >= self.phase_end:
            self.to_lobby()

    def end_race(self):
        rows = []
        for i, c in enumerate(self.ranking()):
            rows.append([i + 1, c.name, c.model, c.color, round(c.finish, 3) if c.finish is not None else None,
                         round(c.best_lap, 3) if c.best_lap else None, 1 if c.owner else 0,
                         [round(v) for v in c.dmg]])
        self.results = rows
        self.phase, self.phase_end = "results", self.time + RESULTS_TIME
        self.ev(k="results", rows=rows)

    def on_state(self, p, d):
        c = self.cars.get(p.car_id)
        if not c or d.get("rid") != self.race_id or self.phase not in ("race", "results"):
            return
        vals = [d.get(k) for k in ("x", "y", "h", "vx", "vy")]
        if not all(isinstance(v, (int, float)) and math.isfinite(v) for v in vals):
            return
        x, y, h, vx, vy = vals
        if math.hypot(vx, vy) > CARS[c.model]["top"] * 1.6 or math.hypot(x - c.x, y - c.y) > 400:
            return
        c.x, c.y, c.h, c.vx, c.vy = x, y, h, vx, vy
        dm = d.get("dm")
        if isinstance(dm, list) and len(dm) == 3 and all(isinstance(v, (int, float)) for v in dm):
            c.dmg = [max(0.0, min(100.0, float(v))) for v in dm]
        fl = d.get("fl")
        if isinstance(fl, int):
            c.flags = fl & 0b11011
            if fl & 2:
                c.ghost_until = self.time + 0.1

    def broadcast(self):
        if not self.players:
            self.events = []
            return
        st = {
            "t": "s", "time": round(self.time, 4), "ph": self.phase,
            "pt": round(max(0.0, self.phase_end - self.time), 2) if self.phase_end else -1,
            "set": self.settings, "rid": self.race_id,
            "lob": [[p.id, p.name, p.car, p.color, 1 if p.ready else 0, 1 if p.car_id in self.cars else 0]
                    for p in self.players.values()],
            "ev": self.events,
        }
        if self.phase != "lobby":
            rank = self.ranking()
            leader = rank[0] if rank else None
            rk = []
            for i, c in enumerate(rank):
                gap = None
                if leader and c is not leader and c.finish is None:
                    m = int(c.maxP // (self.track.L / GAP_MARKS))
                    if m in c.marks and m in leader.marks:
                        gap = round(c.marks[m] - leader.marks[m], 2)
                elif leader and c is not leader and c.finish is not None and leader.finish is not None:
                    gap = round(c.finish - leader.finish, 2)
                rk.append([c.id, i + 1, max(0, c.laps_done), round(self.time - c.lap_start, 2)
                           if self.phase == "race" else 0, c.last_lap and round(c.last_lap, 3),
                           c.best_lap and round(c.best_lap, 3), c.finish and round(c.finish, 3), gap])
            st["cars"] = [[c.id, round(c.x, 1), round(c.y, 1), round(c.h, 3), round(c.vx, 1), round(c.vy, 1),
                           round(c.dmg[0]), round(c.dmg[1]), round(c.dmg[2]), c.flags] for c in self.cars.values()]
            st["rk"] = rk
            if self.phase == "race":
                st["rt"] = round(self.time - self.race_start, 2)
        self.events = []
        msg = json.dumps(st, separators=(",", ":"))
        for p in list(self.players.values()):
            p.conn.send(msg)


GAME = Game()


def welcome_msg(p):
    return json.dumps({"t": "welcome", "id": p.id, "cars": CARS, "colors": COLORS, "urls": GAME.urls,
                       "tracks": [t.to_json() for t in TRACKS], "spacing": SPACING,
                       "race": {"rid": GAME.race_id, "track": GAME.track.id, "laps": GAME.settings["laps"],
                                "grid": [{"id": c.id, "name": c.name, "model": c.model, "color": c.color,
                                          "human": c.owner or 0} for c in GAME.cars.values()]}
                       if GAME.cars else None}, separators=(",", ":"))


# ---------------------------------------------------------------- sieć (HTTP + WebSocket)
class Conn:
    def __init__(self, reader, writer):
        self.reader, self.writer = reader, writer
        self.closed = False

    def send(self, text):
        if self.closed:
            return
        data = text.encode("utf-8")
        n = len(data)
        if n < 126:
            hdr = bytes([0x81, n])
        elif n < 65536:
            hdr = struct.pack(">BBH", 0x81, 126, n)
        else:
            hdr = struct.pack(">BBQ", 0x81, 127, n)
        try:
            if self.writer.transport.get_write_buffer_size() > 4_000_000:
                self.close()
                return
            self.writer.write(hdr + data)
        except Exception:
            self.close()

    async def recv(self):
        parts = []
        while True:
            b0, b1 = await self.reader.readexactly(2)
            fin, op = b0 & 0x80, b0 & 0x0F
            ln = b1 & 0x7F
            if ln == 126:
                ln = struct.unpack(">H", await self.reader.readexactly(2))[0]
            elif ln == 127:
                ln = struct.unpack(">Q", await self.reader.readexactly(8))[0]
            if ln > 1 << 16:
                return None
            mask = await self.reader.readexactly(4) if b1 & 0x80 else None
            data = await self.reader.readexactly(ln)
            if mask and ln:
                key = (mask * (ln // 4 + 1))[:ln]
                data = (int.from_bytes(data, "big") ^ int.from_bytes(key, "big")).to_bytes(ln, "big")
            if op == 0x8:
                return None
            if op == 0x9:
                try:
                    self.writer.write(bytes([0x8A, len(data)]) + data)
                except Exception:
                    return None
                continue
            if op == 0xA:
                continue
            parts.append(data)
            if fin:
                return b"".join(parts).decode("utf-8", "replace")

    def close(self):
        if not self.closed:
            self.closed = True
            try:
                self.writer.close()
            except Exception:
                pass


async def ws_session(conn):
    player = None
    try:
        while True:
            msg = await conn.recv()
            if msg is None:
                break
            try:
                data = json.loads(msg)
            except ValueError:
                continue
            if not isinstance(data, dict):
                continue
            kind = data.get("t")
            if kind == "join" and player is None:
                player = GAME.add_player(str(data.get("name", "")), conn)
                if player is None:
                    conn.send('{"t":"full"}')
                    break
                conn.send(welcome_msg(player))
            elif player is None:
                continue
            elif kind == "st":
                GAME.on_state(player, data)
            elif kind == "fx":
                x, y, pw = data.get("x"), data.get("y"), data.get("p")
                if all(isinstance(v, (int, float)) and math.isfinite(v) for v in (x, y, pw)):
                    GAME.ev(k="wall", x=round(x, 1), y=round(y, 1), p=round(pw), by=player.id)
            elif kind == "chat":
                m = " ".join(str(data.get("m", "")).split())[:120]
                if m:
                    GAME.ev(k="chat", n=player.name, m=m)
            else:
                GAME.lobby_msg(player, data)
    except (asyncio.IncompleteReadError, ConnectionError, OSError, ValueError):
        pass
    finally:
        if player:
            GAME.remove_player(player.id)
        conn.close()


CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".svg": "image/svg+xml",
}


async def handle_conn(reader, writer):
    try:
        sock = writer.get_extra_info("socket")
        if sock is not None:
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        raw = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 10)
    except Exception:
        writer.close()
        return
    lines = raw.decode("latin-1").split("\r\n")
    try:
        method, path, _ = lines[0].split(" ", 2)
    except ValueError:
        writer.close()
        return
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()

    if headers.get("upgrade", "").lower() == "websocket" and "sec-websocket-key" in headers:
        accept = base64.b64encode(
            hashlib.sha1((headers["sec-websocket-key"] + WS_GUID).encode()).digest()).decode()
        writer.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                      f"Connection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").encode())
        await ws_session(Conn(reader, writer))
        return

    path = path.split("?", 1)[0]
    if path == "/":
        path = "/index.html"
    full = os.path.normpath(os.path.join(STATIC_DIR, path.lstrip("/")))
    if method != "GET" or not full.startswith(STATIC_DIR + os.sep) or not os.path.isfile(full):
        body, status, ctype = b"404 Not Found", "404 Not Found", "text/plain"
    else:
        with open(full, "rb") as f:
            body = f.read()
        status = "200 OK"
        ctype = CONTENT_TYPES.get(os.path.splitext(full)[1].lower(), "application/octet-stream")
    writer.write((f"HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {len(body)}\r\n"
                  "Cache-Control: no-cache\r\nConnection: close\r\n\r\n").encode() + body)
    try:
        await writer.drain()
    except Exception:
        pass
    writer.close()


async def game_loop():
    next_t = time.perf_counter()
    while True:
        now = time.perf_counter()
        steps = 0
        while now >= next_t and steps < 5:
            try:
                GAME.update()
                if GAME.tick_no % SEND_EVERY == 0:
                    GAME.broadcast()
            except Exception:
                import traceback
                traceback.print_exc()
            next_t += DT
            steps += 1
        if now - next_t > 0.25:
            next_t = now
        await asyncio.sleep(max(0.0, next_t - time.perf_counter()))


def lan_ips():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # nic nie jest wysyłane, to tylko wybór interfejsu
        ips.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if not ip.startswith("127.") and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    return ips or ["127.0.0.1"]


async def main():
    try:
        server = await asyncio.start_server(handle_conn, "127.0.0.1" if LOCAL_ONLY else "0.0.0.0", PORT)
    except OSError as e:
        print(f"Nie mogę otworzyć portu {PORT}: {e}\nSpróbuj innego: python server.py 8080")
        return
    GAME.urls = [f"http://localhost:{PORT}"] if LOCAL_ONLY else [f"http://{ip}:{PORT}" for ip in lan_ips()]
    print("=" * 58)
    print("  GRID 2D LAN - serwer działa!")
    print("=" * 58)
    print(f"  Na tym komputerze:   http://localhost:{PORT}")
    if LOCAL_ONLY:
        print("  TRYB LOKALNY - gracze z sieci NIE mogą się połączyć.")
    else:
        print("  Inni gracze w sieci wpisują w przeglądarce:")
        for url in GAME.urls:
            print(f"     {url}")
    print("  (Ctrl+C aby zatrzymać)")
    print("=" * 58)
    asyncio.create_task(game_loop())
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.winmm.timeBeginPeriod(1)
        except Exception:
            pass
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nSerwer zatrzymany.")
