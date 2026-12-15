// Smoke test: 3 players (2 on Team A, 1 on Team B) play rounds against a running server.
import { io } from 'socket.io-client';
const URL = process.env.URL || 'http://localhost:3100';
const mk = () => io(URL, { transports: ['websocket'], forceNew: true });
const sockets = [mk(), mk(), mk()];
const names = ['Ann', 'Bob', 'Cat'];
const log = [];
let roundsSeen = 0, matchEnded = null, hits = 0;
const state = { hider: null, shooterTurns: 0 };

const [a, b, c] = sockets;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = (s, ev, data) => new Promise((res) => s.emit(ev, data, res));

sockets.forEach((s, i) => {
  s.on('roundStart', (d) => { roundsSeen++; log.push(`round ${d.number} hider=${d.hiderName} hidingTeam=${d.hidingTeam} queue=${d.shooterQueue.length}`); if (i === 0) state.hider = d.hiderId; });
  s.on('turn', (t) => {
    if (i === 0) state.shooterTurns++;
    if (t.shooterId !== s.id) return;
    // shooter aims at the centre of the arena (where the hider stands) and fires all bullets
    const angle = Math.atan2(350 - t.spawn.y, 600 - t.spawn.x);
    for (let k = 0; k < t.bullets; k++) setTimeout(() => s.emit('fire', { angle }), 400 * k + 50);
  });
  s.on('shot', (x) => { if (x.result === 'hit') hits++; });
  s.on('roundEnd', (e) => { if (i === 0) log.push(`roundEnd winner=${e.winnerTeam} reason="${e.reason}" score=${e.score}`); });
  s.on('matchEnd', (e) => { if (i === 0) matchEnded = e; });
});

await Promise.all(sockets.map((s) => new Promise((r) => (s.connected ? r() : s.once('connect', r)))));
const created = await emit(a, 'createRoom', { name: names[0] }); console.log('created', created);
const code = created.code;
console.log('joining b', code); console.log('join b ->', await emit(b, 'joinRoom', { name: names[1], code }));
await emit(c, 'joinRoom', { name: names[2], code });
b.emit('setTeam', { team: 0 }); // Ann and Bob on Team A
c.emit('setTeam', { team: 1 }); // Cat on Team B
await wait(100);
const bad = await emit(b, 'startMatch', {});
console.log('non-host start rejected:', bad.ok === false, bad.error);
const start = await emit(a, 'startMatch', {});
console.log('host start:', start.ok);

// Drive the game: hider moves, shooters fire at a fixed angle until the match ends
const started = Date.now();
const driver = setInterval(() => {
  for (const s of sockets) s.emit('hiderMove', { x: 600, y: 350 });
}, 500);
while (!matchEnded && Date.now() - started < 240000) await wait(300);
clearInterval(driver);

console.log('rounds seen:', roundsSeen, 'hits:', hits, 'turns:', state.shooterTurns);
log.slice(0, 12).forEach((l) => console.log(' ', l));
console.log('match ended:', matchEnded ? matchEnded.reason + ' winner=' + matchEnded.winnerTeam + ' score=' + matchEnded.score : 'NO (timed out)');
const r = await emit(a, 'buy', { item: 'extraBullet' });
console.log('buy extra bullet:', r);
sockets.forEach((s) => s.close());
process.exit(matchEnded ? 0 : 1);
