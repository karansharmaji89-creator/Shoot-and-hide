'use strict';
// Shoot and Hide - multiplayer server (authoritative game rules)
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*'; // set to your Netlify URL in production

// ---- Balance config (change numbers here) ----
const CFG = {
  W: 1200,
  H: 700,
  MAX_PLAYERS: 10,        // per room
  SETUP_MS: 8000,         // hider hides before shooting starts
  TURN_MS: 25000,         // each shooter's turn limit
  BETWEEN_ROUNDS_MS: 4000,
  HIDER_R: 16,            // hider hit radius
  RANGE: 1600,            // max bullet travel
  BASE_BULLETS: 3,
  POINTS_TO_WIN: 5,       // round wins needed to win the match
  COIN_START: 100,
  COIN_WIN: 100,          // per winning-team player
  COIN_LOSE: 20,          // per losing-team player
  COIN_HIT: 25,           // bonus to the shooter who hits
  TROPHY_WIN: 20,         // trophies per winning-team player
  SHOP: {
    extraBullet: { name: 'Extra bullet', cost: 50, maxLevel: 3 },
  },
};

const rooms = new Map();    // code -> room
const accounts = new Map(); // name -> { coins, upgrades }

function getAccount(name) {
  if (!accounts.has(name)) {
    accounts.set(name, { coins: CFG.COIN_START, trophies: 0, upgrades: { extraBullet: 0 } });
  }
  return accounts.get(name);
}

// ---- Geometry helpers ----
function rectsOverlap(a, b, m = 0) {
  return a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;
}
function pointInRect(px, py, r) {
  return r.alive && px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}
function circleHitsRect(cx, cy, rad, r) {
  if (!r.alive) return false;
  const nx = Math.max(r.x, Math.min(cx, r.x + r.w));
  const ny = Math.max(r.y, Math.min(cy, r.y + r.h));
  return (cx - nx) ** 2 + (cy - ny) ** 2 < rad * rad;
}

// Obstacles: walls (indestructible), crates and drums (destroyed by one shot)
function makeObstacles() {
  const types = [
    'crate', 'crate', 'crate', 'crate', 'crate', 'crate',
    'drum', 'drum', 'drum', 'drum',
    'wall', 'wall', 'wall', 'wall',
  ];
  const list = [];
  let tries = 0;
  while (list.length < 14 && tries++ < 800) {
    const type = types[Math.floor(Math.random() * types.length)];
    const w = type === 'wall' ? 28 : type === 'drum' ? 40 : 50;
    const h = type === 'wall' ? 110 + Math.random() * 110 : type === 'drum' ? 40 : 50;
    const r = {
      id: list.length,
      type,
      x: 180 + Math.random() * (CFG.W - 360 - w),
      y: 20 + Math.random() * (CFG.H - 40 - h),
      w, h,
      alive: true,
      destructible: type !== 'wall',
    };
    if (list.some((o) => rectsOverlap(r, o, 14))) continue;
    if (circleHitsRect(CFG.W / 2, CFG.H / 2, 40, r)) continue; // keep the hider's start clear
    list.push(r);
  }
  list.forEach((o, i) => (o.id = i));
  return list;
}

// Shooters stand on one side of the arena, spread vertically
function spawnsFor(side, n) {
  const x = side === 0 ? 70 : CFG.W - 70;
  return Array.from({ length: n }, (_, i) => ({
    x,
    y: n === 1 ? CFG.H / 2 : 120 + i * ((CFG.H - 240) / Math.max(1, n - 1)),
  }));
}

// Walk the bullet path. Stops at the first obstacle or the hider.
function castShot(origin, angle, hiderPos, obstacles) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  for (let t = 0; t <= CFG.RANGE; t += 3) {
    const px = origin.x + dx * t;
    const py = origin.y + dy * t;
    if (px < 0 || py < 0 || px > CFG.W || py > CFG.H) {
      return { result: 'miss', x: px, y: py };
    }
    for (const o of obstacles) {
      if (pointInRect(px, py, o)) {
        if (o.destructible) {
          o.alive = false;
          return { result: 'destroyed', x: px, y: py, obstacleId: o.id };
        }
        return { result: 'blocked', x: px, y: py, obstacleId: o.id };
      }
    }
    if (hiderPos && Math.hypot(px - hiderPos.x, py - hiderPos.y) <= CFG.HIDER_R) {
      return { result: 'hit', x: px, y: py };
    }
  }
  return { result: 'miss', x: origin.x + dx * CFG.RANGE, y: origin.y + dy * CFG.RANGE };
}

// ---- Room helpers ----
function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(s) ? genCode() : s;
}

function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    state: room.state,
    score: room.score,
    target: CFG.POINTS_TO_WIN,
    shop: CFG.SHOP,
    players: [...room.players.values()].map((p) => {
      const acc = getAccount(p.name);
      return {
        id: p.id, name: p.name, team: p.team,
        coins: acc.coins, trophies: acc.trophies, upgrades: acc.upgrades,
      };
    }),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('roomState', publicRoom(room));
}

function cleanName(n) {
  const s = String(n || '').trim().slice(0, 16);
  return s || 'Player';
}

function smallestTeam(room) {
  let c0 = 0;
  let c1 = 0;
  for (const p of room.players.values()) (p.team === 0 ? c0++ : c1++);
  return c0 <= c1 ? 0 : 1;
}

// ---- Game flow ----
function startRound(room) {
  clearTimeout(room.timer);
  const all = [...room.players.values()];
  const teams = [0, 1].map((t) => all.filter((p) => p.team === t));
  if (teams[0].length === 0 || teams[1].length === 0) {
    const winner = teams[0].length === 0 ? 1 : 0;
    return endMatch(room, winner, 'A team has no players left');
  }

  const hider = all[room.roundIndex % all.length];
  room.roundIndex++;
  const hidingTeam = hider.team;
  const shootingTeam = 1 - hidingTeam;
  const shooters = teams[shootingTeam];

  room.round = {
    number: room.roundIndex,
    hiderId: hider.id,
    hidingTeam,
    shootingTeam,
    hiderPos: { x: CFG.W / 2, y: CFG.H / 2 },
    obstacles: makeObstacles(),
    shooterQueue: shooters.map((s) => s.id),
    spawns: spawnsFor(shootingTeam, shooters.length),
    shooterIdx: -1,
    currentShooter: null,
    bullets: 0,
    phase: 'setup',
  };

  io.to(room.code).emit('roundStart', {
    number: room.round.number,
    hiderId: hider.id,
    hiderName: hider.name,
    hidingTeam,
    shootingTeam,
    obstacles: room.round.obstacles,
    shooterQueue: room.round.shooterQueue,
    setupMs: CFG.SETUP_MS,
  });

  room.timer = setTimeout(() => nextShooter(room), CFG.SETUP_MS);
  broadcastRoom(room);
}

function nextShooter(room) {
  const r = room.round;
  if (!r || r.phase === 'over') return;
  clearTimeout(room.timer);
  r.shooterIdx++;

  if (r.shooterIdx >= r.shooterQueue.length) {
    return endRound(room, r.hidingTeam, 'Hider survived every shooter', null);
  }
  const sid = r.shooterQueue[r.shooterIdx];
  const shooter = room.players.get(sid);
  if (!shooter) return nextShooter(room); // shooter left mid-round

  const acc = getAccount(shooter.name);
  r.bullets = CFG.BASE_BULLETS + acc.upgrades.extraBullet;
  r.currentShooter = sid;
  r.phase = 'shooting';

  io.to(room.code).emit('turn', {
    shooterId: sid,
    shooterName: shooter.name,
    bullets: r.bullets,
    ms: CFG.TURN_MS,
    endsAt: Date.now() + CFG.TURN_MS,
    spawn: r.spawns[r.shooterIdx],
  });
  room.timer = setTimeout(() => nextShooter(room), CFG.TURN_MS);
}

function endRound(room, winnerTeam, reason, hitterId) {
  clearTimeout(room.timer);
  const r = room.round;
  r.phase = 'over';
  if (winnerTeam !== null) room.score[winnerTeam]++;
  io.to(room.code).emit('roundEnd', {
    winnerTeam,
    reason,
    hitterId,
    hiderPos: r.hiderPos,
    score: room.score,
  });
  broadcastRoom(room);
  if (winnerTeam !== null && room.score[winnerTeam] >= CFG.POINTS_TO_WIN) {
    return endMatch(room, winnerTeam, 'Reached ' + CFG.POINTS_TO_WIN + ' round wins');
  }
  room.timer = setTimeout(() => startRound(room), CFG.BETWEEN_ROUNDS_MS);
}

function endMatch(room, winnerTeam, reason) {
  clearTimeout(room.timer);
  room.state = 'ended';
  room.round = null;
  const rewards = {};
  for (const p of room.players.values()) {
    const acc = getAccount(p.name);
    const won = p.team === winnerTeam;
    const coins = won ? CFG.COIN_WIN : CFG.COIN_LOSE;
    const trophies = won ? CFG.TROPHY_WIN : 0;
    acc.coins += coins;
    acc.trophies += trophies;
    rewards[p.id] = { coins, trophies };
  }
  io.to(room.code).emit('matchEnd', { winnerTeam, reason, score: room.score, rewards });
  broadcastRoom(room);
}

function roomOf(socket) {
  return rooms.get(socket.data.roomCode) || null;
}

// ---- Server + sockets ----
const app = express();
app.use(express.static(path.join(__dirname, '../client'))); // local play; Netlify hosts the client separately
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: CLIENT_ORIGIN } });

io.on('connection', (socket) => {
  socket.data.roomCode = null;

  socket.on('createRoom', (data, ack) => {
    const d = data || {};
    if (socket.data.roomCode) return ack && ack({ ok: false, error: 'Already in a room' });
    const code = genCode();
    const room = {
      code, hostId: socket.id, state: 'lobby', score: [0, 0],
      players: new Map(), round: null, roundIndex: 0, timer: null,
    };
    rooms.set(code, room);
    room.players.set(socket.id, { id: socket.id, name: cleanName(d.name), team: 0 });
    socket.join(code);
    socket.data.roomCode = code;
    broadcastRoom(room);
    ack && ack({ ok: true, code });
  });

  socket.on('joinRoom', (data, ack) => {
    const d = data || {};
    const code = String(d.code || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return ack && ack({ ok: false, error: 'Room not found' });
    if (room.state === 'playing') return ack && ack({ ok: false, error: 'Match already in progress' });
    if (room.players.size >= CFG.MAX_PLAYERS) return ack && ack({ ok: false, error: 'Room is full' });
    room.players.set(socket.id, { id: socket.id, name: cleanName(d.name), team: smallestTeam(room) });
    socket.join(code);
    socket.data.roomCode = code;
    broadcastRoom(room);
    ack && ack({ ok: true, code });
  });

  socket.on('setTeam', ({ team } = {}) => {
    const room = roomOf(socket);
    if (!room || room.state === 'playing') return;
    const p = room.players.get(socket.id);
    if (!p || (team !== 0 && team !== 1)) return;
    p.team = team;
    broadcastRoom(room);
  });

  socket.on('startMatch', (_data, ack) => {
    const room = roomOf(socket);
    if (!room) return ack && ack({ ok: false, error: 'Not in a room' });
    if (room.hostId !== socket.id) return ack && ack({ ok: false, error: 'Only the host can start' });
    if (room.state === 'playing') return ack && ack({ ok: false, error: 'Already playing' });
    const teams = [0, 1].map((t) => [...room.players.values()].filter((p) => p.team === t).length);
    if (teams[0] === 0 || teams[1] === 0) return ack && ack({ ok: false, error: 'Both teams need at least one player' });
    room.state = 'playing';
    room.score = [0, 0];
    room.roundIndex = 0;
    ack && ack({ ok: true });
    startRound(room);
  });

  socket.on('hiderMove', (pos) => {
    const room = roomOf(socket);
    const r = room && room.round;
    if (!r || r.phase === 'over' || socket.id !== r.hiderId) return;
    const x = Number(pos && pos.x);
    const y = Number(pos && pos.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const nx = Math.max(CFG.HIDER_R, Math.min(CFG.W - CFG.HIDER_R, x));
    const ny = Math.max(CFG.HIDER_R, Math.min(CFG.H - CFG.HIDER_R, y));
    if (Math.hypot(nx - r.hiderPos.x, ny - r.hiderPos.y) > 40) return; // anti-teleport
    if (r.obstacles.some((o) => circleHitsRect(nx, ny, CFG.HIDER_R, o))) return;
    r.hiderPos = { x: nx, y: ny };
    // Only the hiding team sees where the hider is
    for (const p of room.players.values()) {
      if (p.team === r.hidingTeam && p.id !== socket.id) {
        io.to(p.id).emit('hiderMoved', { x: nx, y: ny });
      }
    }
  });

  socket.on('fire', (data) => {
    const room = roomOf(socket);
    const r = room && room.round;
    if (!r || r.phase !== 'shooting' || r.currentShooter !== socket.id || r.bullets <= 0) return;
    const angle = Number(data && data.angle);
    if (!Number.isFinite(angle)) return;
    const now = Date.now();
    if (now - (socket.data.lastFire || 0) < 350) return; // rate limit
    socket.data.lastFire = now;

    r.bullets--;
    const origin = r.spawns[r.shooterIdx];
    const res = castShot(origin, angle, r.hiderPos, r.obstacles);
    const shooter = room.players.get(socket.id);

    io.to(room.code).emit('shot', {
      shooterId: socket.id,
      from: origin,
      to: { x: res.x, y: res.y },
      result: res.result,
      obstacleId: res.obstacleId ?? null,
      bulletsLeft: r.bullets,
    });

    if (res.result === 'hit') {
      getAccount(shooter.name).coins += CFG.COIN_HIT;
      return endRound(room, r.shootingTeam, shooter.name + ' hit the hider', socket.id);
    }
    if (r.bullets === 0) nextShooter(room);
  });

  socket.on('buy', ({ item } = {}, ack) => {
    const def = CFG.SHOP[item];
    const room = roomOf(socket);
    const p = room && room.players.get(socket.id);
    if (!def || !p) return ack && ack({ ok: false, error: 'Unknown item' });
    const acc = getAccount(p.name);
    if (acc.upgrades[item] >= def.maxLevel) return ack && ack({ ok: false, error: 'Max level reached' });
    if (acc.coins < def.cost) return ack && ack({ ok: false, error: 'Not enough coins' });
    acc.coins -= def.cost;
    acc.upgrades[item]++;
    broadcastRoom(room);
    ack && ack({ ok: true });
  });

  socket.on('disconnect', () => {
    const room = roomOf(socket);
    if (!room) return;
    room.players.delete(socket.id);
    socket.data.roomCode = null;

    if (room.players.size === 0) {
      clearTimeout(room.timer);
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === socket.id) room.hostId = [...room.players.keys()][0];

    if (room.state === 'playing' && room.round) {
      const r = room.round;
      if (r.phase !== 'over' && socket.id === r.hiderId) {
        endRound(room, null, 'The hider left the match', null);
      } else if (r.phase !== 'over' && socket.id === r.currentShooter) {
        nextShooter(room);
      }
    }
    broadcastRoom(room);
  });
});

server.listen(PORT, () => console.log(`Shoot and Hide server on http://localhost:${PORT}`));
