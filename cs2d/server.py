#!/usr/bin/env python3
"""CS 2D LAN - serwer gry (tylko biblioteka standardowa Pythona).

Uruchomienie:
  python server.py               serwer w sieci lokalnej (port 8001)
  python server.py 8080          inny port
  python server.py --local       tylko ten komputer (test)
  python server.py --bots=2      do ilu graczy boty uzupełniają drużynę (0 = bez botów)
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
from collections import deque

_ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
_OPTS = [a for a in sys.argv[1:] if a.startswith("--")]
LOCAL_ONLY = "--local" in _OPTS
PORT = int(_ARGS[0]) if _ARGS else int(os.environ.get("PORT", "8001"))
BOTS_DEFAULT = 3
for _o in _OPTS:
    if _o.startswith("--bots="):
        BOTS_DEFAULT = max(0, min(5, int(_o.split("=", 1)[1])))

STATIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

TICK_RATE = 64
DT = 1.0 / TICK_RATE
SEND_EVERY = 2

PLAYER_R = 12
BASE_SPEED = 210
WALK_MULT = 0.52
FOV = math.radians(115)
VIEW_DIST = 1100
NEAR_DIST = 90

FREEZE_TIME = 6.0
ROUND_TIME = 115.0
BUY_TIME = 20.0
BOMB_TIME = 40.0
PLANT_TIME = 3.2
DEFUSE_TIME = 10.0
DEFUSE_KIT_TIME = 5.0
BOMB_USE_R = 40
BOMB_BLAST_R = 560
ROUND_END_TIME = 5.0
MATCH_END_TIME = 12.0
HALF_ROUNDS = 8
WIN_ROUNDS = 9
WARMUP_COUNTDOWN = 10.0
WARMUP_RESPAWN = 2.0
WARMUP_MONEY = 16000
START_MONEY = 800
MAX_MONEY = 16000
MAX_HUMANS = 10
FRIENDLY_FIRE = False
RECOIL_DECAY = 0.45

THROW_STRONG = 640
THROW_WEAK = 300
NADE_FRICTION = 1.7
HE_R = 175
HE_DMG = 98
FLASH_R = 650
SMOKE_R = 110
SMOKE_TIME = 18.0
FIRE_R = 88
FIRE_TIME = 7.0
FIRE_DPS = 40

KNIFE_RANGE = 34

WEAPONS = {
    "knife": dict(name="Nóż", slot="k", price=0, speed=1.0, reward=1500),
    "glock": dict(name="Glock-18", slot="s", price=200, dmg=28, rate=0.15, mag=20, res=120, reload=2.2,
                  spread=0.035, mspread=0.06, recoil=0.02, rmax=0.08, pen=0.47, speed=1.0, auto=False,
                  reward=300, range=1400, fall=0.8),
    "usp": dict(name="USP-S", slot="s", price=200, dmg=34, rate=0.17, mag=12, res=24, reload=2.2,
                spread=0.025, mspread=0.05, recoil=0.025, rmax=0.08, pen=0.5, speed=1.0, auto=False,
                reward=300, range=1400, fall=0.85),
    "p250": dict(name="P250", slot="s", price=300, dmg=38, rate=0.15, mag=13, res=26, reload=2.2,
                 spread=0.022, mspread=0.07, recoil=0.03, rmax=0.1, pen=0.64, speed=1.0, auto=False,
                 reward=300, range=1400, fall=0.85),
    "deagle": dict(name="Desert Eagle", slot="s", price=700, dmg=62, rate=0.3, mag=7, res=35, reload=2.2,
                   spread=0.02, mspread=0.14, recoil=0.07, rmax=0.2, pen=0.93, speed=0.95, auto=False,
                   reward=300, range=1600, fall=0.85),
    "nova": dict(name="Nova", slot="p", price=1050, dmg=20, pellets=9, rate=0.9, mag=8, res=32, reload=2.8,
                 spread=0.11, mspread=0.04, recoil=0.0, rmax=0.0, pen=0.5, speed=0.92, auto=False,
                 reward=900, range=750, fall=0.3),
    "mp5": dict(name="MP5", slot="p", price=1500, dmg=27, rate=0.08, mag=30, res=120, reload=2.6,
                spread=0.03, mspread=0.04, recoil=0.012, rmax=0.1, pen=0.62, speed=0.95, auto=True,
                reward=600, range=1400, fall=0.8),
    "ak47": dict(name="AK-47", slot="p", price=2700, team="T", dmg=36, rate=0.1, mag=30, res=90, reload=2.5,
                 spread=0.008, mspread=0.14, recoil=0.014, rmax=0.14, pen=0.77, speed=0.86, auto=True,
                 reward=300, range=2000, fall=0.97),
    "m4a1": dict(name="M4A1", slot="p", price=3100, team="CT", dmg=33, rate=0.09, mag=30, res=90, reload=3.1,
                 spread=0.006, mspread=0.12, recoil=0.012, rmax=0.12, pen=0.7, speed=0.89, auto=True,
                 reward=300, range=2000, fall=0.97),
    "ssg08": dict(name="SSG 08", slot="p", price=1700, dmg=88, rate=1.25, mag=10, res=90, reload=3.7,
                  spread=0.09, sspread=0.003, mspread=0.08, recoil=0.0, rmax=0.0, pen=0.85, speed=0.93,
                  auto=False, reward=300, range=2400, fall=0.98),
    "awp": dict(name="AWP", slot="p", price=4750, dmg=115, rate=1.45, mag=5, res=30, reload=3.6,
                spread=0.2, sspread=0.002, mspread=0.25, recoil=0.0, rmax=0.0, pen=0.97, speed=0.8,
                auto=False, reward=100, range=2600, fall=0.99),
}
NADE_ORDER = ["he", "flash", "smoke", "molotov"]
NADES = {
    "he": dict(name="Granat HE", price=300, max=1),
    "flash": dict(name="Granat błyskowy", price=200, max=2),
    "smoke": dict(name="Granat dymny", price=300, max=1),
    "molotov": dict(name="Mołotow", price=400, max=1),
}
MAX_NADES = 4
EQUIP = {
    "vest": dict(name="Kamizelka", price=650),
    "kit": dict(name="Zestaw saperski", price=400, team="CT"),
}
BOT_NAMES = ["Adam", "Bartek", "Czarek", "Darek", "Edek", "Franek", "Grzesiek", "Heniek", "Igor",
             "Janek", "Kuba", "Leszek", "Marek", "Olek", "Piotrek", "Romek"]


# ---------------------------------------------------------------- mapa
TILE = 32
MAP_W, MAP_H = 56, 40


def build_map():
    g = [["#"] * MAP_W for _ in range(MAP_H)]

    def fill(x, y, w, h, ch="."):
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                g[yy][xx] = ch

    fill(19, 31, 18, 7, "T")   # spawn terrorystów
    fill(22, 3, 12, 6, "C")    # spawn antyterrorystów
    fill(41, 3, 12, 10)        # bombsite A
    fill(43, 4, 8, 7, "a")
    fill(3, 3, 12, 10)         # bombsite B
    fill(4, 4, 8, 7, "b")
    fill(34, 4, 7, 3)          # CT -> A
    fill(15, 4, 7, 3)          # CT -> B
    fill(26, 9, 4, 22)         # środek (mid)
    fill(37, 32, 13, 4)        # długie A - dół
    fill(47, 13, 4, 19)        # długie A - góra
    fill(30, 19, 8, 3)         # catwalk
    fill(35, 11, 3, 8)
    fill(38, 11, 3, 2)
    fill(5, 34, 14, 3)         # tunele B
    fill(5, 13, 3, 21)
    fill(3, 19, 7, 6)
    fill(11, 23, 15, 3)        # mid -> B
    fill(11, 13, 3, 10)
    for x, y in [(42, 32), (42, 33)]:
        g[y][x] = "#"
    crates = [(26, 14), (27, 14), (45, 6), (46, 6), (45, 7), (49, 9), (50, 9), (42, 11),
              (7, 7), (8, 7), (7, 8), (11, 5), (4, 10), (23, 33), (24, 33), (31, 35), (32, 35),
              (25, 5), (30, 6), (49, 22), (50, 22), (47, 27), (4, 21), (28, 27), (29, 27),
              (36, 20), (13, 17), (16, 24), (39, 5)]
    for x, y in crates:
        g[y][x] = "x"
    return ["".join(r) for r in g]


MAP = build_map()
SOLID = [[ch in "#x" for ch in row] for row in MAP]


def solid(tx, ty):
    return not (0 <= tx < MAP_W and 0 <= ty < MAP_H) or SOLID[ty][tx]


def tile_of(x, y):
    return int(x // TILE), int(y // TILE)


def tile_char(x, y):
    tx, ty = tile_of(x, y)
    if 0 <= tx < MAP_W and 0 <= ty < MAP_H:
        return MAP[ty][tx]
    return "#"


def tile_center(tx, ty):
    return (tx + 0.5) * TILE, (ty + 0.5) * TILE


def _open_area(tx, ty):
    return all(not solid(tx + dx, ty + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1))


SPAWNS = {
    "T": [(x, y) for y in range(MAP_H) for x in range(MAP_W) if MAP[y][x] == "T" and _open_area(x, y)],
    "CT": [(x, y) for y in range(MAP_H) for x in range(MAP_W) if MAP[y][x] == "C" and _open_area(x, y)],
}
SITE_TILES = {s: [(x, y) for y in range(MAP_H) for x in range(MAP_W) if MAP[y][x] == s and _open_area(x, y)]
              for s in "ab"}
SPAWN_CENTER = {t: (sum(x for x, _ in v) / len(v), sum(y for _, y in v) / len(v)) for t, v in SPAWNS.items()}


def circle_hits(x, y, r):
    for ty in range(int((y - r) // TILE), int((y + r) // TILE) + 1):
        for tx in range(int((x - r) // TILE), int((x + r) // TILE) + 1):
            if solid(tx, ty):
                cx = min(max(x, tx * TILE), (tx + 1) * TILE)
                cy = min(max(y, ty * TILE), (ty + 1) * TILE)
                if (x - cx) ** 2 + (y - cy) ** 2 < r * r:
                    return True
    return False


def push_out(x, y, r):
    for _ in range(3):
        moved = False
        for ty in range(int((y - r) // TILE), int((y + r) // TILE) + 1):
            for tx in range(int((x - r) // TILE), int((x + r) // TILE) + 1):
                if not solid(tx, ty):
                    continue
                x0, y0, x1, y1 = tx * TILE, ty * TILE, (tx + 1) * TILE, (ty + 1) * TILE
                cx = min(max(x, x0), x1)
                cy = min(max(y, y0), y1)
                dx, dy = x - cx, y - cy
                d2 = dx * dx + dy * dy
                if d2 >= r * r:
                    continue
                if d2 > 1e-9:
                    d = math.sqrt(d2)
                    k = (r - d) / d
                    x += dx * k
                    y += dy * k
                else:
                    pen, sx, sy = min([(x - x0 + r, -1, 0), (x1 - x + r, 1, 0),
                                       (y - y0 + r, 0, -1), (y1 - y + r, 0, 1)])
                    x += sx * pen
                    y += sy * pen
                moved = True
        if not moved:
            break
    return x, y


def move_circle(x, y, dx, dy, r):
    n = max(1, int(math.ceil(max(abs(dx), abs(dy)) / 6)))
    for _ in range(n):
        x, y = push_out(x + dx / n, y + dy / n, r)
    return x, y


def ray_dist(x, y, dx, dy, maxd):
    """Odległość od (x,y) w kierunku (dx,dy) (wektor jednostkowy) do najbliższej ściany."""
    tx, ty = int(x // TILE), int(y // TILE)
    if solid(tx, ty):
        return 0.0
    if dx > 0:
        sx, tmx, ddx = 1, ((tx + 1) * TILE - x) / dx, TILE / dx
    elif dx < 0:
        sx, tmx, ddx = -1, (tx * TILE - x) / dx, -TILE / dx
    else:
        sx, tmx, ddx = 0, math.inf, math.inf
    if dy > 0:
        sy, tmy, ddy = 1, ((ty + 1) * TILE - y) / dy, TILE / dy
    elif dy < 0:
        sy, tmy, ddy = -1, (ty * TILE - y) / dy, -TILE / dy
    else:
        sy, tmy, ddy = 0, math.inf, math.inf
    while True:
        if tmx < tmy:
            t = tmx
            tx += sx
            tmx += ddx
        else:
            t = tmy
            ty += sy
            tmy += ddy
        if t >= maxd:
            return maxd
        if solid(tx, ty):
            return t


def los(x0, y0, x1, y1):
    d = math.hypot(x1 - x0, y1 - y0)
    if d < 1e-6:
        return True
    return ray_dist(x0, y0, (x1 - x0) / d, (y1 - y0) / d, d) >= d - 0.5


def seg_circle(x0, y0, ux, uy, length, cx, cy, rad):
    fx, fy = x0 - cx, y0 - cy
    b = fx * ux + fy * uy
    c = fx * fx + fy * fy - rad * rad
    if c <= 0:
        return 0.0
    disc = b * b - c
    if disc < 0:
        return None
    t = -b - math.sqrt(disc)
    if t < 0 or t > length:
        return None
    return t


def seg_point_dist(x0, y0, x1, y1, px, py):
    dx, dy = x1 - x0, y1 - y0
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 < 1e-9 else max(0.0, min(1.0, ((px - x0) * dx + (py - y0) * dy) / l2))
    return math.hypot(x0 + dx * t - px, y0 + dy * t - py)


def angdiff(a, b):
    return (a - b + math.pi) % (2 * math.pi) - math.pi


def r1(v):
    return round(v, 1)


def other(team):
    return "CT" if team == "T" else "T"


# ---------------------------------------------------------------- obiekty
class Player:
    def __init__(self, pid, name, conn=None, bot=False):
        self.id, self.name, self.conn, self.bot = pid, name, conn, bot
        self.team = None
        self.alive = False
        self.x = self.y = 0.0
        self.a = 0.0
        self.hp = 100
        self.armor = 0
        self.money = START_MONEY
        self.primary = None
        self.secondary = None
        self.nades = {k: 0 for k in NADE_ORDER}
        self.nsel = "he"
        self.c4 = False
        self.kit = False
        self.slot = "k"
        self.last_slot = "k"
        self.next_fire = 0.0
        self.reload_end = 0.0
        self.reload_start = 0.0
        self.draw_end = 0.0
        self.recoil = 0.0
        self.scoped = False
        self.fire = False
        self.fseq = 0
        self.fseen = 0
        self.alt = False
        self.use = False
        self.act = None
        self.flash_end = 0.0
        self.flash_dur = 0.0
        self.kills = 0
        self.deaths = 0
        self.sp = 0
        self.pos_clock = 0.0
        self.spd = 0.0
        self.px = self.py = 0.0
        self.respawn_at = None
        self.burn = 0.0
        self.hurt_by = None
        self.hurt_at = -99.0
        self.ai = None


class Nade:
    __slots__ = ("id", "kind", "x", "y", "vx", "vy", "owner", "age", "stopped")

    def __init__(self, nid, kind, x, y, vx, vy, owner):
        self.id, self.kind, self.x, self.y, self.vx, self.vy, self.owner = nid, kind, x, y, vx, vy, owner
        self.age = 0.0
        self.stopped = False


class Smoke:
    __slots__ = ("id", "x", "y", "t0", "end")

    def __init__(self, sid, x, y, t0):
        self.id, self.x, self.y, self.t0, self.end = sid, x, y, t0, t0 + SMOKE_TIME

    def radius(self, now):
        grow = min(1.0, (now - self.t0) / 0.8)
        shrink = min(1.0, max(0.0, (self.end - now) / 1.5))
        return SMOKE_R * grow * shrink


class Fire:
    __slots__ = ("id", "x", "y", "tiles", "owner", "end")

    def __init__(self, fid, x, y, tiles, owner, end):
        self.id, self.x, self.y, self.tiles, self.owner, self.end = fid, x, y, tiles, owner, end


class Item:
    __slots__ = ("id", "kind", "x", "y", "w", "dropper", "t")

    def __init__(self, iid, kind, x, y, w, dropper, t):
        self.id, self.kind, self.x, self.y, self.w, self.dropper, self.t = iid, kind, x, y, w, dropper, t


def make_weapon(wid):
    wd = WEAPONS[wid]
    return {"id": wid, "mag": wd["mag"], "res": wd["res"]}


# ---------------------------------------------------------------- gra
class Game:
    def __init__(self):
        self.players = {}
        self.next_id = 1
        self.next_oid = 1
        self.time = 0.0
        self.tick_no = 0
        self.phase = "warmup"
        self.phase_end = None
        self.round_no = 0
        self.score = {"T": 0, "CT": 0}
        self.loss = {"T": 0, "CT": 0}
        self.live_start = 0.0
        self.nades = []
        self.smokes = []
        self.fires = []
        self.items = []
        self.corpses = []
        self.bomb = None
        self.alert = {}
        self.events = []
        self.urls = []
        self.bots_per_team = BOTS_DEFAULT
        self.flow_cache = {}
        self.plan_site = "a"

    def oid(self):
        self.next_oid += 1
        return self.next_oid

    def ev(self, **kw):
        self.events.append(kw)

    def team(self, team):
        return [p for p in self.players.values() if p.team == team]

    def alive_team(self, team):
        return [p for p in self.players.values() if p.team == team and p.alive]

    def humans(self):
        return [p for p in self.players.values() if not p.bot]

    # ------------------------------------------------ gracze
    def auto_team(self):
        def key(t):
            members = self.team(t)
            return (sum(1 for p in members if not p.bot), len(members), random.random())
        return min(("T", "CT"), key=key)

    def add_player(self, name, conn):
        if len(self.humans()) >= MAX_HUMANS:
            return None
        name = " ".join(str(name).split())[:16] or f"Gracz {self.next_id}"
        p = Player(self.next_id, name, conn)
        self.next_id += 1
        p.team = self.auto_team()
        self.join_money(p)
        self.players[p.id] = p
        self.ev(k="join", n=p.name)
        if self.phase == "warmup":
            self.manage_bots()
            self.spawn(p, self.free_spawn(p.team))
        return p

    def join_money(self, p):
        mates = [q.money for q in self.team(p.team) if q is not p]
        if self.phase == "warmup":
            p.money = WARMUP_MONEY
        else:
            p.money = max(START_MONEY, int(sum(mates) / len(mates))) if mates else START_MONEY

    def add_bot(self, team):
        used = {p.name for p in self.players.values()}
        names = [f"BOT {n}" for n in BOT_NAMES if f"BOT {n}" not in used] or [f"BOT {self.next_id}"]
        b = Player(self.next_id, random.choice(names), None, bot=True)
        self.next_id += 1
        b.team = team
        b.ai = {}
        self.players[b.id] = b
        self.join_money(b)
        if self.phase == "warmup":
            self.spawn(b, self.free_spawn(team))
        return b

    def manage_bots(self):
        if not self.humans():
            for b in [p for p in self.players.values() if p.bot]:
                self.remove_player(b.id, quiet=True)
            return
        for team in ("T", "CT"):
            humans = [p for p in self.team(team) if not p.bot]
            bots = [p for p in self.team(team) if p.bot]
            want = max(0, self.bots_per_team - len(humans))
            while len(bots) > want:
                b = bots.pop()
                self.remove_player(b.id, quiet=True)
            while len(bots) < want:
                bots.append(self.add_bot(team))

    def remove_player(self, pid, quiet=False):
        p = self.players.get(pid)
        if not p:
            return
        if p.alive:
            self.leave_play(p)
        self.players.pop(pid, None)
        if not quiet:
            self.ev(k="leave", n=p.name)
        if not self.humans():
            for b in [q for q in self.players.values() if q.bot]:
                self.players.pop(b.id, None)
            self.reset_world()
            self.phase, self.phase_end = "warmup", None
            self.score = {"T": 0, "CT": 0}
            self.round_no = 0

    def leave_play(self, p):
        """Usuwa gracza z planszy bez liczenia śmierci (wyjście, zmiana drużyny)."""
        if p.c4:
            self.drop_bomb(p, toss=False)
        if self.bomb and self.bomb.get("defuser") == p.id:
            self.bomb["defuser"] = None
        p.alive = False
        p.act = None
        self.strip(p)

    def change_team(self, p, team):
        if team not in ("T", "CT") or team == p.team:
            return
        if p.alive:
            self.leave_play(p)
        self.strip(p)
        p.team = team
        self.ev(k="team", n=p.name, tm=team)
        if self.phase == "warmup":
            self.manage_bots()
            self.spawn(p, self.free_spawn(team))

    def restart_match(self, p):
        self.ev(k="sys", m=f"{p.name} zrestartował mecz – wynik wyzerowany")
        if self.team("T") and self.team("CT"):
            self.start_match()
        else:
            for q in self.players.values():
                q.kills = q.deaths = 0
            self.enter_warmup()

    def set_bots(self, n):
        n = max(0, min(5, int(n)))
        if n == self.bots_per_team:
            return
        self.bots_per_team = n
        self.ev(k="sys", m=f"Liczba graczy w drużynie (z botami): {n}" +
                ("" if self.phase == "warmup" else " – od następnej rundy"))
        if self.phase == "warmup":
            self.manage_bots()

    # ------------------------------------------------ ekwipunek
    def strip(self, p):
        p.primary = None
        p.secondary = None
        p.nades = {k: 0 for k in NADE_ORDER}
        p.c4 = False
        p.kit = False
        p.armor = 0

    def cur_wid(self, p):
        if p.slot == "p" and p.primary:
            return p.primary["id"]
        if p.slot == "s" and p.secondary:
            return p.secondary["id"]
        if p.slot == "g":
            return p.nsel
        if p.slot == "c4":
            return "c4"
        return "knife"

    def cur_weapon(self, p):
        if p.slot == "p":
            return p.primary
        if p.slot == "s":
            return p.secondary
        return None

    def max_speed(self, p):
        wid = self.cur_wid(p)
        m = WEAPONS[wid]["speed"] if wid in WEAPONS else 0.98
        if p.scoped:
            m *= 0.55
        return BASE_SPEED * m

    def best_slot(self, p):
        if p.primary:
            return "p"
        if p.secondary:
            return "s"
        return "k"

    def set_slot(self, p, s):
        if s == "p" and not p.primary or s == "s" and not p.secondary or s == "c4" and not p.c4:
            return
        if s == "g":
            avail = [k for k in NADE_ORDER if p.nades[k] > 0]
            if not avail:
                return
            if p.slot == "g":
                i = avail.index(p.nsel) if p.nsel in avail else -1
                p.nsel = avail[(i + 1) % len(avail)]
                return
            if p.nsel not in avail:
                p.nsel = avail[0]
        if s not in ("p", "s", "k", "g", "c4") or s == p.slot:
            return
        p.last_slot = p.slot
        p.slot = s
        p.draw_end = self.time + (0.2 if s == "k" else 0.4)
        p.reload_end = 0.0
        p.scoped = False

    def spread(self, p, wd):
        base = wd["spread"]
        if "sspread" in wd and p.scoped:
            base = wd["sspread"]
        moving = min(1.0, p.spd / BASE_SPEED)
        s = base + wd["mspread"] * max(0.0, moving - 0.3) / 0.7
        return s + p.recoil

    def can_buy(self, p):
        if not p.alive or p.team is None:
            return False
        if self.phase == "warmup":
            return True
        if self.phase == "freeze" or (self.phase == "live" and self.time - self.live_start < BUY_TIME):
            return tile_char(p.x, p.y) == ("T" if p.team == "T" else "C")
        return False

    def buy(self, p, item):
        if not self.can_buy(p):
            return False
        pay = self.phase != "warmup"
        if item in WEAPONS and item != "knife":
            wd = WEAPONS[item]
            if wd.get("team", p.team) != p.team or p.money < wd["price"]:
                return False
            if wd["slot"] == "p":
                if p.primary and p.primary["id"] == item:
                    return False
                if p.primary:
                    self.drop_item(p, p.primary, toss=False)
                p.primary = make_weapon(item)
            else:
                if p.secondary and p.secondary["id"] == item:
                    return False
                if p.secondary:
                    self.drop_item(p, p.secondary, toss=False)
                p.secondary = make_weapon(item)
            price = wd["price"]
            p.slot = ""
            self.set_slot(p, wd["slot"])
        elif item in NADES:
            nd = NADES[item]
            if p.nades[item] >= nd["max"] or sum(p.nades.values()) >= MAX_NADES or p.money < nd["price"]:
                return False
            p.nades[item] += 1
            price = nd["price"]
        elif item == "vest":
            if p.armor >= 100 or p.money < EQUIP["vest"]["price"]:
                return False
            p.armor = 100
            price = EQUIP["vest"]["price"]
        elif item == "kit":
            if p.team != "CT" or p.kit or p.money < EQUIP["kit"]["price"]:
                return False
            p.kit = True
            price = EQUIP["kit"]["price"]
        else:
            return False
        if pay:
            p.money -= price
        self.ev(k="buy", p=p.id)
        return True

    def add_money(self, p, amount):
        p.money = max(0, min(MAX_MONEY, p.money + amount))

    # ------------------------------------------------ przedmioty
    def drop_pos(self, p, toss):
        if not toss:
            return p.x, p.y
        ux, uy = math.cos(p.a), math.sin(p.a)
        d = max(0.0, min(48.0, ray_dist(p.x, p.y, ux, uy, 60) - 12))
        return p.x + ux * d, p.y + uy * d

    def drop_item(self, p, w, toss):
        x, y = self.drop_pos(p, toss)
        self.items.append(Item(self.oid(), w["id"], x, y, w, p.id, self.time))
        guns = [i for i in self.items if i.kind != "c4"]
        if len(guns) > 30:
            self.items.remove(guns[0])

    def drop_bomb(self, p, toss):
        x, y = self.drop_pos(p, toss)
        p.c4 = False
        if p.slot == "c4":
            p.slot = ""
            self.set_slot(p, self.best_slot(p))
        self.items.append(Item(self.oid(), "c4", x, y, None, p.id, self.time))
        self.bomb = {"st": "dropped", "x": x, "y": y}

    def drop_current(self, p):
        if not p.alive:
            return
        if p.slot == "c4" and p.c4:
            self.drop_bomb(p, toss=True)
            return
        if p.slot == "p" and p.primary:
            self.drop_item(p, p.primary, toss=True)
            p.primary = None
        elif p.slot == "s" and p.secondary:
            self.drop_item(p, p.secondary, toss=True)
            p.secondary = None
        else:
            return
        p.slot = ""
        self.set_slot(p, self.best_slot(p))

    def update_items(self):
        for it in list(self.items):
            for p in self.players.values():
                if not p.alive or (it.x - p.x) ** 2 + (it.y - p.y) ** 2 > 26 ** 2:
                    continue
                if it.dropper == p.id and self.time - it.t < 1.0:
                    continue
                if it.kind == "c4":
                    if p.team != "T":
                        continue
                    p.c4 = True
                    self.bomb = {"st": "carried", "carrier": p.id}
                    self.items.remove(it)
                    self.ev(k="pick", p=p.id, w="c4")
                    break
                slot = WEAPONS[it.kind]["slot"]
                if (slot == "p" and p.primary) or (slot == "s" and p.secondary):
                    continue
                if slot == "p":
                    p.primary = it.w
                else:
                    p.secondary = it.w
                if p.slot in ("k", "") or (slot == "p" and p.slot == "s"):
                    p.slot = ""
                    self.set_slot(p, slot)
                self.items.remove(it)
                self.ev(k="pick", p=p.id, w=it.kind)
                break

    # ------------------------------------------------ rundy
    def reset_world(self):
        self.nades, self.smokes, self.fires, self.items, self.corpses = [], [], [], [], []
        self.bomb = None
        self.alert = {}
        self.flow_cache.clear()

    def free_spawn(self, team):
        tiles = SPAWNS[team][:]
        random.shuffle(tiles)
        others = [(p.x, p.y) for p in self.players.values() if p.alive]
        for t in tiles:
            cx, cy = tile_center(*t)
            if all((cx - x) ** 2 + (cy - y) ** 2 > (TILE * 1.5) ** 2 for x, y in others):
                return cx, cy
        return tile_center(*tiles[0])

    def spawn(self, p, pos):
        p.alive = True
        p.hp = 100
        p.x, p.y = pos
        p.px, p.py = pos
        p.spd = 0.0
        p.a = -math.pi / 2 if p.team == "T" else math.pi / 2
        p.sp += 1
        p.act = None
        p.scoped = False
        p.reload_end = 0.0
        p.flash_end = 0.0
        p.recoil = 0.0
        p.burn = 0.0
        p.respawn_at = None
        p.fire = False
        p.use = False
        if p.secondary is None:
            p.secondary = make_weapon("glock" if p.team == "T" else "usp")
        p.slot = ""
        self.set_slot(p, self.best_slot(p))
        p.pos_clock = time.perf_counter()
        if self.phase == "warmup":
            p.money = WARMUP_MONEY
            p.armor = 100
        if p.bot:
            p.ai = {}

    def enter_warmup(self):
        self.phase, self.phase_end = "warmup", None
        self.reset_world()
        self.score = {"T": 0, "CT": 0}
        self.round_no = 0
        for p in self.players.values():
            p.c4 = False
            p.money = WARMUP_MONEY
            if p.team and not p.alive:
                self.spawn(p, self.free_spawn(p.team))
        self.ev(k="warmup")

    def start_match(self):
        self.score = {"T": 0, "CT": 0}
        self.loss = {"T": 0, "CT": 0}
        self.round_no = 0
        for p in self.players.values():
            self.strip(p)
            p.alive = False
            p.money = START_MONEY
            p.kills = p.deaths = 0
        self.ev(k="match")
        self.start_round()

    def start_round(self):
        self.phase, self.phase_end = "freeze", self.time + FREEZE_TIME
        self.manage_bots()
        self.round_no += 1
        self.reset_world()
        for team in ("T", "CT"):
            members = self.team(team)
            random.shuffle(members)
            tiles = SPAWNS[team][:]
            random.shuffle(tiles)
            chosen = []
            for t in tiles:
                if all(abs(t[0] - c[0]) + abs(t[1] - c[1]) >= 2 for c in chosen):
                    chosen.append(t)
                if len(chosen) >= len(members):
                    break
            while len(chosen) < len(members):
                chosen.append(random.choice(tiles))
            for p, t in zip(members, chosen):
                if not p.alive:
                    self.strip(p)
                p.c4 = False
                self.spawn(p, tile_center(*t))
        ts = self.alive_team("T")
        if ts:
            humans = [p for p in ts if not p.bot]
            carrier = random.choice(humans if humans and random.random() < 0.6 else ts)
            carrier.c4 = True
            self.bomb = {"st": "carried", "carrier": carrier.id}
        self.plan_site = random.choice("ab")
        self.ev(k="round", n=self.round_no)

    def end_round(self, winner, reason):
        loser = other(winner)
        self.score[winner] += 1
        win_money = 3500 if reason in ("bomb", "defuse") else 3250
        for p in self.team(winner):
            self.add_money(p, win_money)
        self.loss[winner] = 0
        bonus = min(3400, 1400 + 500 * self.loss[loser])
        self.loss[loser] = min(4, self.loss[loser] + 1)
        planted = self.bomb and self.bomb["st"] in ("planted", "defused", "exploded")
        for p in self.team(loser):
            self.add_money(p, bonus + (800 if loser == "T" and planted else 0))
        self.ev(k="rend", w=winner, r=reason)
        for p in self.players.values():
            p.act = None
        if self.score[winner] >= WIN_ROUNDS or self.round_no >= 2 * HALF_ROUNDS:
            w = None if self.score["T"] == self.score["CT"] else max(self.score, key=self.score.get)
            self.phase, self.phase_end = "over", self.time + MATCH_END_TIME
            self.ev(k="over", w=w)
        else:
            self.phase, self.phase_end = "end", self.time + ROUND_END_TIME

    def after_round(self):
        if self.round_no == HALF_ROUNDS:
            for p in self.players.values():
                if p.team:
                    p.team = other(p.team)
                    self.strip(p)
                    p.alive = False
                    p.money = START_MONEY
            self.score = {"T": self.score["CT"], "CT": self.score["T"]}
            self.loss = {"T": 0, "CT": 0}
            self.ev(k="half")
        self.start_round()

    def update_phase(self):
        teams_ok = bool(self.team("T")) and bool(self.team("CT"))
        if self.phase == "warmup":
            for p in self.players.values():
                if p.team and not p.alive and p.respawn_at is not None and self.time >= p.respawn_at:
                    self.spawn(p, self.free_spawn(p.team))
            if teams_ok:
                if self.phase_end is None:
                    self.phase_end = self.time + WARMUP_COUNTDOWN
                elif self.time >= self.phase_end:
                    self.start_match()
            else:
                self.phase_end = None
            return
        if not teams_ok:
            self.enter_warmup()
            return
        if self.phase == "freeze" and self.time >= self.phase_end:
            self.phase, self.phase_end = "live", self.time + ROUND_TIME
            self.live_start = self.time
            self.ev(k="go")
        elif self.phase == "live":
            self.check_round()
        elif self.phase == "end" and self.time >= self.phase_end:
            self.after_round()
        elif self.phase == "over" and self.time >= self.phase_end:
            self.start_match()

    def check_round(self):
        t_alive = self.alive_team("T")
        ct_alive = self.alive_team("CT")
        b = self.bomb
        if b and b["st"] == "planted":
            if self.time >= b["explode_at"]:
                self.explode_bomb()
                self.end_round("T", "bomb")
            elif not ct_alive:
                self.end_round("T", "elim")
        elif not t_alive:
            self.end_round("CT", "elim")
        elif not ct_alive:
            self.end_round("T", "elim")
        elif self.time >= self.phase_end:
            self.end_round("CT", "time")

    def explode_bomb(self):
        b = self.bomb
        b["st"] = "exploded"
        self.ev(k="boom", x=r1(b["x"]), y=r1(b["y"]), g="c4")
        for p in list(self.players.values()):
            if p.alive:
                d = math.hypot(p.x - b["x"], p.y - b["y"])
                if d < BOMB_BLAST_R:
                    self.damage(p, None, int(450 * (1 - d / BOMB_BLAST_R)), "c4", pen=1.0)

    # ------------------------------------------------ obrażenia
    def damage(self, v, a, dmg, wid, pen=1.0, quiet=False):
        if not v.alive or dmg <= 0:
            return
        if a is not None and a is not v and a.team == v.team and not FRIENDLY_FIRE:
            return
        hp_dmg = dmg
        if v.armor > 0 and pen < 1.0:
            hp_dmg = dmg * pen
            armor_dmg = (dmg - hp_dmg) * 0.5
            if armor_dmg > v.armor:
                hp_dmg += (armor_dmg - v.armor) * 2
                armor_dmg = v.armor
            v.armor = max(0, int(v.armor - armor_dmg))
        hp_dmg = max(1, int(round(hp_dmg)))
        v.hp -= hp_dmg
        if a is not None:
            v.hurt_by, v.hurt_at = a.id, self.time
        if not quiet:
            self.ev(k="hit", v=v.id, a=a.id if a else 0, d=hp_dmg, x=r1(v.x), y=r1(v.y))
        if v.hp <= 0:
            self.kill(v, a, wid)

    def kill(self, v, a, wid):
        v.alive = False
        v.hp = 0
        v.deaths += 1
        v.act = None
        v.scoped = False
        v.reload_end = 0.0
        if self.bomb and self.bomb.get("defuser") == v.id:
            self.bomb["defuser"] = None
        drop = v.primary or v.secondary
        if drop:
            self.drop_item(v, drop, toss=False)
        if v.c4:
            self.drop_bomb(v, toss=False)
        self.strip(v)
        self.corpses.append([r1(v.x), r1(v.y), 0 if v.team == "T" else 1, round(v.a, 2)])
        if a is not None and a is not v:
            if a.team == v.team:
                a.kills -= 1
                self.add_money(a, -300)
            else:
                a.kills += 1
                self.add_money(a, WEAPONS.get(wid, {}).get("reward", 300) if self.phase != "warmup" else 0)
        self.ev(k="kill", a=a.id if a else 0, v=v.id, w=wid, x=r1(v.x), y=r1(v.y))
        if self.phase == "warmup":
            v.respawn_at = self.time + WARMUP_RESPAWN

    # ------------------------------------------------ broń
    def start_reload(self, p):
        w = self.cur_weapon(p)
        if not w or p.reload_end or w["res"] <= 0 or w["mag"] >= WEAPONS[w["id"]]["mag"]:
            return
        p.reload_start = self.time
        p.reload_end = self.time + WEAPONS[w["id"]]["reload"]
        p.scoped = False
        self.ev(k="reload", p=p.id)

    def finish_reload(self, p):
        p.reload_end = 0.0
        w = self.cur_weapon(p)
        if not w:
            return
        take = min(WEAPONS[w["id"]]["mag"] - w["mag"], w["res"])
        w["mag"] += take
        w["res"] -= take

    def hitscan(self, p, ang, rng):
        ux, uy = math.cos(ang), math.sin(ang)
        wall = ray_dist(p.x, p.y, ux, uy, rng)
        best_t, victim = wall, None
        for q in self.players.values():
            if q is p or not q.alive:
                continue
            if q.team == p.team and not FRIENDLY_FIRE:
                continue
            t = seg_circle(p.x, p.y, ux, uy, best_t, q.x, q.y, PLAYER_R)
            if t is not None and t < best_t:
                best_t, victim = t, q
        return p.x + ux * best_t, p.y + uy * best_t, victim, best_t

    def shoot(self, p, w, wd):
        w["mag"] -= 1
        p.next_fire = self.time + wd["rate"]
        spread = self.spread(p, wd)
        lines = []
        hits = {}
        for _ in range(wd.get("pellets", 1)):
            ang = p.a + (random.random() + random.random() - 1) * spread
            ex, ey, victim, dist = self.hitscan(p, ang, wd["range"])
            lines += [r1(p.x + math.cos(ang) * 16), r1(p.y + math.sin(ang) * 16), r1(ex), r1(ey)]
            if victim:
                dmg = wd["dmg"] * (wd["fall"] ** (dist / 500))
                hits[victim] = hits.get(victim, 0) + dmg
        p.recoil = min(wd["rmax"], p.recoil + wd["recoil"])
        self.ev(k="shot", p=p.id, w=w["id"], l=lines)
        for victim, dmg in hits.items():
            self.damage(victim, p, dmg, w["id"], wd["pen"])
        if w["mag"] == 0 and w["res"] > 0:
            self.start_reload(p)

    def knife(self, p):
        p.next_fire = self.time + 0.45
        self.ev(k="knife", p=p.id)
        best, best_d = None, 1e9
        for q in self.players.values():
            if q is p or not q.alive or (q.team == p.team and not FRIENDLY_FIRE):
                continue
            d = math.hypot(q.x - p.x, q.y - p.y)
            if d > KNIFE_RANGE + PLAYER_R or d >= best_d:
                continue
            to_q = math.atan2(q.y - p.y, q.x - p.x)
            if abs(angdiff(to_q, p.a)) < 0.75 and los(p.x, p.y, q.x, q.y):
                best, best_d = q, d
        if best:
            to_q = math.atan2(best.y - p.y, best.x - p.x)
            back = abs(angdiff(best.a, to_q)) < 1.0
            self.damage(best, p, 90 if back else 45, "knife", 0.85)

    def throw(self, p, speed):
        kind = p.nsel if p.nades.get(p.nsel, 0) > 0 else next((k for k in NADE_ORDER if p.nades[k] > 0), None)
        if not kind:
            p.slot = ""
            self.set_slot(p, self.best_slot(p))
            return
        ux, uy = math.cos(p.a), math.sin(p.a)
        d = max(0.0, min(16.0, ray_dist(p.x, p.y, ux, uy, 30) - 6))
        self.nades.append(Nade(self.oid(), kind, p.x + ux * d, p.y + uy * d, ux * speed, uy * speed, p.id))
        p.nades[kind] -= 1
        p.next_fire = self.time + 0.5
        self.ev(k="throw", p=p.id, g=kind)
        if p.nades[kind] == 0:
            avail = [k for k in NADE_ORDER if p.nades[k] > 0]
            if avail:
                p.nsel = avail[0]
            else:
                p.slot = ""
                self.set_slot(p, self.best_slot(p))

    def update_attack(self, p):
        pressed = p.fseq != p.fseen
        p.fseen = p.fseq
        alt, p.alt = p.alt, False
        if p.act or self.phase == "freeze" or self.time < p.draw_end:
            return
        ready = self.time >= p.next_fire
        if p.slot == "g":
            if ready and (pressed or alt):
                self.throw(p, THROW_STRONG if pressed else THROW_WEAK)
            return
        if p.slot == "c4":
            return
        if p.slot == "k":
            if (p.fire or pressed) and ready:
                self.knife(p)
            return
        w = self.cur_weapon(p)
        if not w:
            return
        wd = WEAPONS[w["id"]]
        if alt and "sspread" in wd and not p.reload_end:
            p.scoped = not p.scoped
            self.ev(k="scope", p=p.id)
        if p.reload_end:
            return
        want = p.fire if wd["auto"] else pressed
        if want and ready:
            if w["mag"] <= 0:
                if w["res"] > 0:
                    self.start_reload(p)
                else:
                    p.next_fire = self.time + 0.3
                    self.ev(k="dry", p=p.id)
                return
            self.shoot(p, w, wd)

    def update_use(self, p):
        b = self.bomb
        ok = p.use and self.phase == "live" and b is not None
        if ok and p.team == "T" and p.c4 and b["st"] == "carried" and tile_char(p.x, p.y) in "ab":
            if not p.act or p.act["k"] != "plant":
                p.act = {"k": "plant", "t0": self.time, "end": self.time + PLANT_TIME, "x": p.x, "y": p.y}
                self.ev(k="planting", p=p.id)
            elif math.hypot(p.x - p.act["x"], p.y - p.act["y"]) > 12:
                p.act = None
            elif self.time >= p.act["end"]:
                p.act = None
                p.c4 = False
                if p.slot == "c4":
                    p.slot = ""
                    self.set_slot(p, self.best_slot(p))
                site = tile_char(p.x, p.y)
                self.bomb = {"st": "planted", "x": p.x, "y": p.y, "explode_at": self.time + BOMB_TIME,
                             "site": site, "defuser": None}
                self.add_money(p, 300)
                self.ev(k="planted", s=site.upper(), p=p.id)
            return
        if ok and p.team == "CT" and b["st"] == "planted" and \
                math.hypot(p.x - b["x"], p.y - b["y"]) < BOMB_USE_R and b.get("defuser") in (None, p.id):
            if not p.act or p.act["k"] != "defuse":
                dur = DEFUSE_KIT_TIME if p.kit else DEFUSE_TIME
                p.act = {"k": "defuse", "t0": self.time, "end": self.time + dur, "x": p.x, "y": p.y}
                b["defuser"] = p.id
                b["def_t0"], b["def_end"] = self.time, self.time + dur
                self.ev(k="defusing", p=p.id, kit=1 if p.kit else 0)
            elif math.hypot(p.x - p.act["x"], p.y - p.act["y"]) > 12:
                p.act = None
                b["defuser"] = None
            elif self.time >= p.act["end"]:
                p.act = None
                b["st"] = "defused"
                b["defuser"] = None
                self.add_money(p, 300)
                self.ev(k="defused", p=p.id)
                self.end_round("CT", "defuse")
            return
        if p.act:
            if p.act["k"] == "defuse" and b and b.get("defuser") == p.id:
                b["defuser"] = None
            p.act = None

    def update_player(self, p):
        p.spd += (math.hypot(p.x - p.px, p.y - p.py) / DT - p.spd) * 0.25
        p.px, p.py = p.x, p.y
        p.recoil = max(0.0, p.recoil - DT * RECOIL_DECAY)
        if p.reload_end and self.time >= p.reload_end:
            self.finish_reload(p)
        self.update_use(p)
        self.update_attack(p)

    # ------------------------------------------------ granaty
    def update_nades(self):
        f = math.exp(-NADE_FRICTION * DT)
        for n in list(self.nades):
            n.age += DT
            n.vx *= f
            n.vy *= f
            if n.vx * n.vx + n.vy * n.vy < 20 * 20:
                n.vx = n.vy = 0.0
                n.stopped = True
            steps = max(1, int(math.ceil(math.hypot(n.vx, n.vy) * DT / 4)))
            sdt = DT / steps
            for _ in range(steps):
                n.x += n.vx * sdt
                if circle_hits(n.x, n.y, 4):
                    n.x -= n.vx * sdt
                    n.vx, n.vy = -n.vx * 0.45, n.vy * 0.8
                n.y += n.vy * sdt
                if circle_hits(n.x, n.y, 4):
                    n.y -= n.vy * sdt
                    n.vx, n.vy = n.vx * 0.8, -n.vy * 0.45
            k = n.kind
            if (k in ("he", "flash") and n.age >= 1.5) or \
                    (k == "smoke" and ((n.stopped and n.age >= 0.9) or n.age >= 3.0)) or \
                    (k == "molotov" and (n.age >= 1.1 or (n.stopped and n.age > 0.3))):
                self.nades.remove(n)
                self.detonate(n)

    def smoke_blocks(self, x0, y0, x1, y1):
        for s in self.smokes:
            r = s.radius(self.time) * 0.85
            if r > 5 and seg_point_dist(x0, y0, x1, y1, s.x, s.y) < r:
                return True
        return False

    def detonate(self, n):
        owner = self.players.get(n.owner)
        if n.kind == "he":
            self.ev(k="boom", x=r1(n.x), y=r1(n.y), g="he")
            for q in list(self.players.values()):
                if not q.alive:
                    continue
                d = math.hypot(q.x - n.x, q.y - n.y)
                if d < HE_R and los(n.x, n.y, q.x, q.y):
                    self.damage(q, owner, HE_DMG * (1 - d / HE_R) ** 1.2, "he", 0.57)
        elif n.kind == "flash":
            self.ev(k="flash", x=r1(n.x), y=r1(n.y))
            for q in self.players.values():
                if not q.alive:
                    continue
                d = math.hypot(q.x - n.x, q.y - n.y)
                if d >= FLASH_R or not los(q.x, q.y, n.x, n.y) or self.smoke_blocks(q.x, q.y, n.x, n.y):
                    continue
                facing = abs(angdiff(math.atan2(n.y - q.y, n.x - q.x), q.a))
                f = 1.0 if facing < 0.9 else (0.5 if facing < 1.8 else 0.15)
                dur = 4.6 * f * (1 - d / FLASH_R) ** 0.6
                if dur > 0.35:
                    if self.time + dur > q.flash_end:
                        q.flash_end = self.time + dur
                        q.flash_dur = dur
        elif n.kind == "smoke":
            s = Smoke(self.oid(), n.x, n.y, self.time)
            self.smokes.append(s)
            self.fires = [fi for fi in self.fires if math.hypot(fi.x - s.x, fi.y - s.y) > SMOKE_R + 30]
            self.ev(k="smoke", x=r1(n.x), y=r1(n.y))
        elif n.kind == "molotov":
            if any(math.hypot(s.x - n.x, s.y - n.y) < SMOKE_R for s in self.smokes):
                self.ev(k="fizzle", x=r1(n.x), y=r1(n.y))
                return
            start = tile_of(n.x, n.y)
            if solid(*start):
                return
            tiles, seen, dq = [], {start}, deque([start])
            while dq:
                t = dq.popleft()
                tiles.append(t)
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nt = (t[0] + dx, t[1] + dy)
                    if nt in seen or solid(*nt):
                        continue
                    cx, cy = tile_center(*nt)
                    if math.hypot(cx - n.x, cy - n.y) <= FIRE_R:
                        seen.add(nt)
                        dq.append(nt)
            self.fires.append(Fire(self.oid(), n.x, n.y, set(tiles), n.owner, self.time + FIRE_TIME))
            self.ev(k="fire", x=r1(n.x), y=r1(n.y))

    def update_effects(self):
        self.smokes = [s for s in self.smokes if s.end > self.time]
        self.fires = [f for f in self.fires if f.end > self.time]
        if not self.fires:
            return
        for p in list(self.players.values()):
            if not p.alive:
                continue
            t = tile_of(p.x, p.y)
            fire = next((f for f in self.fires if t in f.tiles), None)
            if not fire:
                p.burn = 0.0
                continue
            p.burn += FIRE_DPS * DT
            if p.burn >= 4:
                dmg = int(p.burn)
                p.burn -= dmg
                self.damage(p, self.players.get(fire.owner), dmg, "molotov", 1.0, quiet=True)

    # ------------------------------------------------ boty
    def flow(self, goal):
        f = self.flow_cache.get(goal)
        if f is not None:
            return f
        if len(self.flow_cache) > 400:
            self.flow_cache.clear()
        f = [-1] * (MAP_W * MAP_H)
        if solid(*goal):
            self.flow_cache[goal] = f
            return f
        f[goal[1] * MAP_W + goal[0]] = 0
        dq = deque([goal])
        while dq:
            x, y = dq.popleft()
            d = f[y * MAP_W + x] + 1
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < MAP_W and 0 <= ny < MAP_H and not SOLID[ny][nx] and f[ny * MAP_W + nx] < 0:
                    f[ny * MAP_W + nx] = d
                    dq.append((nx, ny))
        self.flow_cache[goal] = f
        return f

    def next_tile(self, f, t):
        best, best_d = None, f[t[1] * MAP_W + t[0]]
        if best_d < 0:
            best_d = 1 << 30
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                if not dx and not dy:
                    continue
                nx, ny = t[0] + dx, t[1] + dy
                if solid(nx, ny) or (dx and dy and (solid(t[0] + dx, t[1]) or solid(t[0], t[1] + dy))):
                    continue
                d = f[ny * MAP_W + nx]
                if d >= 0 and (d < best_d or (d == best_d and best and dx and dy)):
                    best, best_d = (nx, ny), d
        return best

    def clear_path(self, x0, y0, x1, y1, r):
        d = math.hypot(x1 - x0, y1 - y0)
        if d < 1:
            return True
        nx, ny = -(y1 - y0) / d * r, (x1 - x0) / d * r
        return los(x0 + nx, y0 + ny, x1 + nx, y1 + ny) and los(x0 - nx, y0 - ny, x1 - nx, y1 - ny)

    def nav_dir(self, p, gx, gy):
        dist = math.hypot(gx - p.x, gy - p.y)
        if dist < 6:
            return None
        if dist < 300 and self.clear_path(p.x, p.y, gx, gy, PLAYER_R + 1):
            return (gx - p.x) / dist, (gy - p.y) / dist
        goal = tile_of(gx, gy)
        f = self.flow(goal)
        t = tile_of(p.x, p.y)
        n1 = self.next_tile(f, t)
        if n1 is None:
            return (gx - p.x) / dist, (gy - p.y) / dist
        tx, ty = tile_center(*n1)
        n2 = self.next_tile(f, n1)
        if n2:
            x2, y2 = tile_center(*n2)
            if self.clear_path(p.x, p.y, x2, y2, PLAYER_R + 1):
                tx, ty = x2, y2
                n3 = self.next_tile(f, n2)
                if n3:
                    x3, y3 = tile_center(*n3)
                    if self.clear_path(p.x, p.y, x3, y3, PLAYER_R + 1):
                        tx, ty = x3, y3
        d = math.hypot(tx - p.x, ty - p.y)
        if d < 1e-6:
            return None
        return (tx - p.x) / d, (ty - p.y) / d

    def bot_sees(self, b, q):
        dx, dy = q.x - b.x, q.y - b.y
        d = math.hypot(dx, dy)
        if d > VIEW_DIST:
            return False
        if b.flash_end - self.time > 0.5:
            return False
        recently_hurt = b.hurt_by == q.id and self.time - b.hurt_at < 1.5
        if d > NEAR_DIST + 50 and abs(angdiff(math.atan2(dy, dx), b.a)) > FOV / 2 and not recently_hurt:
            return False
        return los(b.x, b.y, q.x, q.y) and not self.smoke_blocks(b.x, b.y, q.x, q.y)

    def bot_buy(self, b):
        rifle = "ak47" if b.team == "T" else "m4a1"
        m = b.money
        if not b.primary:
            if m >= 4750 + 650 and random.random() < 0.15:
                self.buy(b, "awp")
            elif m >= WEAPONS[rifle]["price"] + 650:
                self.buy(b, rifle)
            elif m >= 1700 + 650 and random.random() < 0.3:
                self.buy(b, "ssg08")
            elif m >= 1500 + 650 and random.random() < 0.6:
                self.buy(b, "mp5")
            elif m >= 1050 + 650 and random.random() < 0.4:
                self.buy(b, "nova")
            elif m < 2500 and m >= 700 and random.random() < 0.35 and b.secondary and \
                    b.secondary["id"] != "deagle":
                self.buy(b, "deagle")
            elif m < 2500 and m >= 300 and random.random() < 0.3 and b.secondary and \
                    b.secondary["id"] in ("glock", "usp"):
                self.buy(b, "p250")
        if b.money >= 650 and (b.primary or random.random() < 0.5):
            self.buy(b, "vest")
        if b.primary:
            for g in (["he", "flash", "molotov" if b.team == "T" else "smoke", "flash"]):
                if b.money >= NADES[g]["price"] + 200 and random.random() < 0.7:
                    self.buy(b, g)
            if b.team == "CT" and b.money >= 400:
                self.buy(b, "kit")
        b.slot = ""
        self.set_slot(b, self.best_slot(b))

    def bot_goal(self, b):
        """Zwraca (cel_x, cel_y, użyj_E) dla bota bez kontaktu z wrogiem."""
        ai = b.ai
        bm = self.bomb
        if b.team == "T":
            if bm and bm["st"] == "dropped":
                ts = self.alive_team("T")
                nearest = min(ts, key=lambda q: math.hypot(q.x - bm["x"], q.y - bm["y"]))
                if nearest is b:
                    return bm["x"], bm["y"], False
            if bm and bm["st"] == "planted":
                if "guard" not in ai:
                    near = [t for t in SITE_TILES[bm["site"]]
                            if 2 <= math.hypot(tile_center(*t)[0] - bm["x"], tile_center(*t)[1] - bm["y"]) / TILE <= 6]
                    ai["guard"] = tile_center(*random.choice(near)) if near else (bm["x"], bm["y"])
                return ai["guard"][0], ai["guard"][1], False
            site = self.plan_site
            if "spot" not in ai:
                ai["spot"] = tile_center(*random.choice(SITE_TILES[site]))
            if b.c4 and self.phase == "live" and tile_char(b.x, b.y) == site:
                return None, None, True
            return ai["spot"][0], ai["spot"][1], False
        if bm and bm["st"] == "planted":
            if math.hypot(b.x - bm["x"], b.y - bm["y"]) < BOMB_USE_R - 10:
                return None, None, True
            return bm["x"], bm["y"], False
        if "spot" not in ai:
            cts = sorted(self.team("CT"), key=lambda q: q.id)
            site = "ab"[cts.index(b) % 2] if b in cts else random.choice("ab")
            ai["spot"] = tile_center(*random.choice(SITE_TILES[site]))
        al = self.alert.get("CT")
        if al and self.time - al[2] < 10:
            if ai.get("rot_key") != al[3]:
                ai["rot_key"] = al[3]
                ai["rotate"] = random.random() < 0.6
            if ai.get("rotate"):
                return al[0], al[1], False
        return ai["spot"][0], ai["spot"][1], False

    def bot_look(self, b):
        ai = b.ai
        if "look" not in ai or self.time > ai.get("look_t", 0):
            enemy = other(b.team)
            ex, ey = SPAWN_CENTER[enemy]
            f = self.flow((int(ex), int(ey)))
            t = tile_of(b.x, b.y)
            n = self.next_tile(f, t)
            base = math.atan2(tile_center(*n)[1] - b.y, tile_center(*n)[0] - b.x) if n else b.a
            ai["look"] = base + random.uniform(-0.7, 0.7)
            ai["look_t"] = self.time + random.uniform(1.0, 2.5)
        return ai["look"]

    def bot_throw(self, b, q):
        kinds = [k for k in ("he", "molotov", "flash") if b.nades[k] > 0]
        if not kinds:
            return False
        k = random.choice(kinds)
        d = math.hypot(q.x - b.x, q.y - b.y)
        fuse = 1.1 if k == "molotov" else 1.5
        sp = min(THROW_STRONG, d * NADE_FRICTION / (1 - math.exp(-NADE_FRICTION * fuse)))
        b.nsel = k
        b.slot = "g"
        b.a = math.atan2(q.y - b.y, q.x - b.x)
        self.throw(b, sp)
        return True

    def bot_think(self, b):
        ai = b.ai
        if self.phase == "freeze":
            if not ai.get("bought"):
                ai["bought"] = True
                self.bot_buy(b)
            b.fire = False
            return
        b.use = False
        if (self.tick_no + b.id) % 4 == 0:
            vis = None
            best = 1e9
            for q in self.players.values():
                if q.alive and q.team != b.team and self.bot_sees(b, q):
                    d = math.hypot(q.x - b.x, q.y - b.y)
                    if d < best:
                        vis, best = q, d
            if vis:
                if vis.id != ai.get("tid"):
                    ai["tid"] = vis.id
                    turn = abs(angdiff(math.atan2(vis.y - b.y, vis.x - b.x), b.a))
                    ai["react"] = self.time + random.uniform(0.22, 0.4) + turn * 0.12
                    ai["err"] = random.gauss(0, 0.08)
                    ai["nade_roll"] = random.random() < 0.25
                ai["last"] = (vis.x, vis.y, self.time)
                al = self.alert.get(b.team)
                if not al or self.time - al[2] > 4:
                    self.alert[b.team] = (vis.x, vis.y, self.time, self.oid())
                else:
                    self.alert[b.team] = (vis.x, vis.y, self.time, al[3])
            else:
                ai["tid"] = None
        target = self.players.get(ai.get("tid")) if ai.get("tid") else None
        if target and not target.alive:
            target = None
            ai["tid"] = None

        w = self.cur_weapon(b)
        if b.slot in ("g", "c4", "k") or (w and w["mag"] == 0 and w["res"] == 0):
            for s in ("p", "s"):
                ww = b.primary if s == "p" else b.secondary
                if ww and (ww["mag"] > 0 or ww["res"] > 0):
                    if b.slot != s:
                        b.slot = ""
                        self.set_slot(b, s)
                    break
            else:
                if b.slot != "k":
                    b.slot = ""
                    self.set_slot(b, "k")
        w = self.cur_weapon(b)
        wid = self.cur_wid(b)

        move = None
        want_fire = False
        speed = self.max_speed(b)
        if target:
            d = math.hypot(target.x - b.x, target.y - b.y)
            ai["err"] = ai.get("err", 0) * 0.93
            desired = math.atan2(target.y - b.y, target.x - b.x) + ai["err"] + math.sin(self.time * 2.7 + b.id) * 0.015
            diff = angdiff(desired, b.a)
            step = 9.0 * DT
            b.a = (b.a + max(-step, min(step, diff))) % (2 * math.pi)
            if ai.get("nade_roll") and 220 < d < 650 and self.time >= ai.get("react", 0) and self.time >= b.next_fire:
                ai["nade_roll"] = False
                if self.bot_throw(b, target):
                    return
            if self.time >= ai.get("react", 0) and abs(diff) < 0.1 + 14 / max(d, 1):
                want_fire = True
            if wid == "knife":
                move = ((target.x - b.x) / max(d, 1), (target.y - b.y) / max(d, 1))
            else:
                if self.time > ai.get("strafe_t", 0):
                    ai["strafe"] = random.choice([-1, 0, 0, 1])
                    ai["strafe_t"] = self.time + random.uniform(0.3, 0.8)
                still = wid in ("ak47", "m4a1", "awp", "ssg08", "deagle", "p250") and want_fire
                if ai.get("strafe") and not still:
                    s = ai["strafe"]
                    move = (-math.sin(b.a) * s, math.cos(b.a) * s)
                    speed *= 0.6
            b.scoped = "sspread" in WEAPONS.get(wid, {})
        else:
            b.scoped = False
            gx, gy, use = self.bot_goal(b)
            last = ai.get("last")
            if last and self.time - last[2] < 3.5 and not use:
                gx, gy = last[0], last[1]
                if math.hypot(gx - b.x, gy - b.y) < 20:
                    ai["last"] = None
            if use:
                b.use = True
            elif gx is not None:
                move = self.nav_dir(b, gx, gy)
            if move:
                desired = math.atan2(move[1], move[0])
            else:
                desired = self.bot_look(b)
            hurt = b.hurt_by and self.time - b.hurt_at < 1.0
            if hurt:
                q = self.players.get(b.hurt_by)
                if q:
                    desired = math.atan2(q.y - b.y, q.x - b.x)
            diff = angdiff(desired, b.a)
            step = (10.0 if hurt else 5.0) * DT
            b.a = (b.a + max(-step, min(step, diff))) % (2 * math.pi)
            if w and not b.reload_end and w["res"] > 0 and w["mag"] < WEAPONS[w["id"]]["mag"] * 0.4:
                self.start_reload(b)

        if w and WEAPONS[w["id"]]["auto"]:
            b.fire = want_fire
        else:
            b.fire = False
            if want_fire and self.time >= b.next_fire:
                b.fseq += 1
        if want_fire and wid == "knife":
            b.fire = True

        if b.act:
            move = None
        if move:
            mx, my = move
            for q in self.players.values():
                if q is not b and q.alive and q.team == b.team:
                    dx, dy = b.x - q.x, b.y - q.y
                    dd = math.hypot(dx, dy)
                    if 0.1 < dd < PLAYER_R * 3:
                        mx += dx / dd * 0.6
                        my += dy / dd * 0.6
            ml = math.hypot(mx, my)
            if ml > 1e-6:
                if self.time < ai.get("jiggle_t", 0):
                    mx, my, ml = math.cos(ai["jiggle_a"]), math.sin(ai["jiggle_a"]), 1.0
                ox, oy = b.x, b.y
                b.x, b.y = move_circle(b.x, b.y, mx / ml * speed * DT, my / ml * speed * DT, PLAYER_R)
                moved = math.hypot(b.x - ox, b.y - oy)
                if moved < speed * DT * 0.2:
                    ai["stuck"] = ai.get("stuck", 0) + DT
                    if ai["stuck"] > 0.6:
                        ai["stuck"] = 0
                        ai["jiggle_a"] = random.uniform(0, 2 * math.pi)
                        ai["jiggle_t"] = self.time + 0.35
                else:
                    ai["stuck"] = 0

    # ------------------------------------------------ pętla
    def update(self):
        self.time += DT
        self.tick_no += 1
        if not self.humans():
            return
        self.update_phase()
        for p in list(self.players.values()):
            if p.alive and p.bot:
                self.bot_think(p)
        for p in list(self.players.values()):
            if p.alive:
                self.update_player(p)
        self.update_nades()
        self.update_effects()
        self.update_items()

    def on_input(self, p, d):
        a = d.get("a")
        if isinstance(a, (int, float)) and math.isfinite(a):
            p.a = float(a) % (2 * math.pi)
        p.fire = bool(d.get("f"))
        fs = d.get("fs")
        if isinstance(fs, int):
            p.fseq = fs
        p.use = bool(d.get("u"))
        if not p.alive or d.get("sp") != p.sp:
            return
        x, y = d.get("x"), d.get("y")
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or \
                not math.isfinite(x) or not math.isfinite(y):
            return
        now = time.perf_counter()
        dist = math.hypot(x - p.x, y - p.y)
        if self.phase == "freeze":
            allowed = 2.0
        else:
            allowed = self.max_speed(p) * 1.3 * (now - p.pos_clock) + 10
        if dist > allowed or circle_hits(x, y, PLAYER_R - 2):
            p.sp += 1
            p.pos_clock = now
            return
        p.x, p.y = x, y
        p.pos_clock = now

    def me_state(self, p):
        w_p = [p.primary["id"], p.primary["mag"], p.primary["res"]] if p.primary else 0
        w_s = [p.secondary["id"], p.secondary["mag"], p.secondary["res"]] if p.secondary else 0
        act = 0
        if p.act:
            act = [p.act["k"], round((self.time - p.act["t0"]) / (p.act["end"] - p.act["t0"]), 3)]
        w = self.cur_weapon(p)
        spr = self.spread(p, WEAPONS[w["id"]]) if w else 0
        rl = -1
        if p.reload_end:
            rl = round((self.time - p.reload_start) / max(0.01, p.reload_end - p.reload_start), 3)
        return {
            "id": p.id, "team": p.team, "al": 1 if p.alive else 0, "hp": p.hp, "ar": p.armor, "$": p.money,
            "sl": p.slot, "pw": w_p, "sw": w_s, "gr": [p.nades[k] for k in NADE_ORDER], "gs": p.nsel,
            "c4": 1 if p.c4 else 0, "kit": 1 if p.kit else 0,
            "fl": [round(p.flash_end - self.time, 2), round(p.flash_dur, 2)] if p.flash_end > self.time else 0,
            "sp": p.sp, "x": r1(p.x), "y": r1(p.y), "act": act, "buy": 1 if self.can_buy(p) else 0,
            "spd": round(self.max_speed(p), 1), "spr": round(spr, 4), "rl": rl, "sc": 1 if p.scoped else 0,
            "dr": 1 if self.time < p.draw_end else 0,
            "dp": round(self.defuse_progress(), 3) if p.team == "CT" else 0,
        }

    def defuse_progress(self):
        b = self.bomb
        if not b or not b.get("defuser"):
            return 0.0
        return (self.time - b["def_t0"]) / (b["def_end"] - b["def_t0"])

    def broadcast(self):
        humans = [p for p in self.players.values() if not p.bot and p.conn]
        if not humans:
            self.events = []
            return
        pl = []
        for p in self.players.values():
            if p.team is None:
                continue
            flags = (1 if p.act else 0) | (2 if p.scoped else 0) | (4 if p.c4 else 0) | \
                    (8 if p.reload_end else 0) | (16 if p.kit else 0) | (32 if p.flash_end > self.time else 0)
            pl.append([p.id, r1(p.x), r1(p.y), round(p.a, 3), 0 if p.team == "T" else 1,
                       1 if p.alive else 0, max(0, p.hp), self.cur_wid(p), flags])
        bm = 0
        b = self.bomb
        if b:
            code = {"carried": 1, "dropped": 2, "planted": 3, "defused": 4, "exploded": 5}[b["st"]]
            if b["st"] == "carried":
                c = self.players.get(b["carrier"])
                bx, by = (c.x, c.y) if c else (0, 0)
            else:
                bx, by = b["x"], b["y"]
            rem = max(0.0, b["explode_at"] - self.time) if b["st"] == "planted" else 0
            # postęp rozbrajania trafia tylko do CT (me_state), żeby terroryści go nie widzieli
            bm = [code, r1(bx), r1(by), round(rem, 2)]
        common = {
            "t": "s", "time": round(self.time, 4), "ph": self.phase,
            "pt": round(max(0.0, self.phase_end - self.time), 2) if self.phase_end else -1,
            "rn": self.round_no, "sc": [self.score["T"], self.score["CT"]],
            "pl": pl,
            "ro": [[p.id, p.name, {"T": 0, "CT": 1}.get(p.team, -1), p.kills, p.deaths, 1 if p.bot else 0, p.money]
                   for p in self.players.values()],
            "nd": [[n.id, r1(n.x), r1(n.y), n.kind] for n in self.nades],
            "sm": [[s.id, r1(s.x), r1(s.y), r1(s.radius(self.time))] for s in self.smokes],
            "fi": [[f.id, [c for t in f.tiles for c in t]] for f in self.fires],
            "it": [[i.id, r1(i.x), r1(i.y), i.kind] for i in self.items],
            "bm": bm, "co": self.corpses, "ev": self.events, "bt": self.bots_per_team,
        }
        self.events = []
        base = json.dumps(common, separators=(",", ":"))[:-1]
        for p in humans:
            p.conn.send(base + ',"me":' + json.dumps(self.me_state(p), separators=(",", ":")) + "}")


GAME = Game()


def welcome_msg(p):
    return json.dumps({
        "t": "welcome", "id": p.id, "urls": GAME.urls,
        "map": {"w": MAP_W, "h": MAP_H, "tile": TILE, "rows": MAP},
        "weapons": {k: {kk: v[kk] for kk in ("name", "slot", "price", "team", "mag", "auto") if kk in v}
                    for k, v in WEAPONS.items()},
        "nades": NADES, "nadeOrder": NADE_ORDER, "equip": EQUIP,
        "c": {"R": PLAYER_R, "fov": FOV, "view": VIEW_DIST, "near": NEAR_DIST, "walk": WALK_MULT,
              "bombTime": BOMB_TIME, "half": HALF_ROUNDS, "win": WIN_ROUNDS, "smokeR": SMOKE_R,
              "buyTime": BUY_TIME},
    }, separators=(",", ":"))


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


def handle_msg(p, data):
    kind = data.get("t")
    g = GAME
    if kind == "in":
        g.on_input(p, data)
    elif kind == "buy":
        g.buy(p, str(data.get("i", "")))
    elif kind == "slot" and p.alive:
        g.set_slot(p, str(data.get("s", "")))
    elif kind == "last" and p.alive:
        g.set_slot(p, p.last_slot)
    elif kind == "reload" and p.alive:
        g.start_reload(p)
    elif kind == "drop":
        g.drop_current(p)
    elif kind == "alt":
        p.alt = True
    elif kind == "chat":
        msg = " ".join(str(data.get("m", "")).split())[:120]
        if msg:
            g.ev(k="chat", p=p.id, n=p.name, tm=p.team, m=msg)
    elif kind == "team":
        g.change_team(p, data.get("team"))
    elif kind == "bots":
        n = data.get("n")
        if isinstance(n, int):
            g.set_bots(n)
    elif kind == "restart":
        g.restart_match(p)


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
            if data.get("t") == "join" and player is None:
                player = GAME.add_player(str(data.get("name", "")), conn)
                if player is None:
                    conn.send('{"t":"full"}')
                    break
                conn.send(welcome_msg(player))
            elif player is not None:
                handle_msg(player, data)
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
    print("  CS 2D LAN - serwer działa!")
    print("=" * 58)
    print(f"  Na tym komputerze:   http://localhost:{PORT}")
    if LOCAL_ONLY:
        print("  TRYB LOKALNY - gracze z sieci NIE mogą się połączyć.")
    else:
        print("  Inni gracze w sieci wpisują w przeglądarce:")
        for url in GAME.urls:
            print(f"     {url}")
    print(f"  Boty uzupełniają drużyny do {GAME.bots_per_team} graczy (zmiana w grze: Esc)")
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
