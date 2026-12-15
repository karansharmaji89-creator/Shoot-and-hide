/* Shoot and Hide - client.
   The server is authoritative: this file only draws, reads input and sends requests. */
(() => {
  const W = 1200;
  const H = 700;
  const HIDER_R = 16;
  const HIDER_SPEED = 240; // px per second
  const TEAM_NAMES = ['Team A', 'Team B'];

  const socket = io(window.SERVER_URL || undefined, { transports: ['websocket', 'polling'] });
  const $ = (id) => document.getElementById(id);
  const canvas = $('arena');
  const ctx = canvas.getContext('2d');

  // ---- state ----
  let room = null;        // latest roomState from server
  let roundInfo = null;   // from 'roundStart'
  let turn = null;        // from 'turn'
  let roundActive = false;
  let revealed = null;    // hider position shown after the round ends
  let hiderPos = null;    // own position (hider) or position received from teammates
  let myBullets = 0;
  let tracers = [];
  let flash = null;
  let target = null;      // pointer target for hider (touch or mouse drag)
  let pointerDown = false;
  let lastFireClick = 0;
  let lastSent = 0;
  const mouse = { x: W / 2, y: H / 2, inside: false };
  const keys = {};

  // ---- helpers ----
  function showScreen(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  }
  function me() {
    return room ? room.players.find((p) => p.id === socket.id) : null;
  }
  function nameOf(id) {
    const p = room && room.players.find((q) => q.id === id);
    return p ? p.name : 'Player';
  }
  function isHider() {
    return roundInfo && socket.id === roundInfo.hiderId;
  }
  function isMyTurn() {
    return turn && roundActive && turn.shooterId === socket.id;
  }
  // Same spawn layout as the server
  function spawnPos(side, n, i) {
    const x = side === 0 ? 70 : W - 70;
    const y = n === 1 ? H / 2 : 120 + i * ((H - 240) / Math.max(1, n - 1));
    return { x, y };
  }
  function canSeeHider() {
    if (!roundInfo) return false;
    if (revealed) return true;
    if (isHider()) return true;
    const m = me();
    return !!m && m.team === roundInfo.hidingTeam;
  }
  function hiderDrawPos() {
    return revealed || hiderPos;
  }
  function validHiderPos(x, y) {
    if (x < HIDER_R || y < HIDER_R || x > W - HIDER_R || y > H - HIDER_R) return false;
    if (!roundInfo) return false;
    return !roundInfo.obstacles.some((o) => circleHitsRect(x, y, HIDER_R, o));
  }
  function circleHitsRect(cx, cy, r, o) {
    if (!o.alive) return false;
    const nx = Math.max(o.x, Math.min(cx, o.x + o.w));
    const ny = Math.max(o.y, Math.min(cy, o.y + o.h));
    return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
  }
  function worldPoint(evt) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((evt.clientX - rect.left) * W) / rect.width,
      y: ((evt.clientY - rect.top) * H) / rect.height,
    };
  }

  // ---- lobby ----
  function renderLobby() {
    if (!room) return;
    $('roomCode').textContent = room.code;
    for (const t of [0, 1]) {
      const ul = $('team' + t).querySelector('ul');
      ul.innerHTML = '';
      room.players.filter((p) => p.team === t).forEach((p) => {
        const li = document.createElement('li');
        if (p.id === room.hostId) li.classList.add('host');
        if (p.id === socket.id) li.classList.add('me');
        li.innerHTML = '<span></span><span class="coins"></span>';
        li.firstChild.textContent = p.name;
        li.lastChild.textContent = p.coins + ' coins';
        ul.appendChild(li);
      });
    }
    const isHost = room.hostId === socket.id;
    $('btnStart').disabled = !isHost || room.state === 'playing';
    const counts = [0, 1].map((t) => room.players.filter((p) => p.team === t).length);
    $('lobbyMsg').textContent = isHost
      ? (counts[0] && counts[1] ? 'Ready. Start when everyone has joined.' : 'Both teams need at least one player.')
      : 'Waiting for the host to start...';
    $('lobbyError').textContent = '';
  }

  // ---- shop ----
  function renderShop() {
    if (!room) return;
    const m = me();
    if (!m) return;
    $('shopCoins').textContent = m.coins;
    $('coins').textContent = m.coins;
    const box = $('shopItems');
    box.innerHTML = '';
    for (const [key, item] of Object.entries(room.shop || {})) {
      const level = (m.upgrades && m.upgrades[key]) || 0;
      const row = document.createElement('div');
      row.className = 'shop-item';
      const info = document.createElement('div');
      info.style.textAlign = 'left';
      info.innerHTML = '<b></b><br><small></small>';
      info.querySelector('b').textContent = item.name;
      info.querySelector('small').textContent = `Level ${level}/${item.maxLevel} - ${item.cost} coins`;
      const btn = document.createElement('button');
      btn.textContent = level >= item.maxLevel ? 'Maxed' : 'Buy';
      btn.disabled = level >= item.maxLevel || m.coins < item.cost;
      btn.onclick = () => socket.emit('buy', { item: key }, (res) => {
        if (!res.ok) $('status').textContent = res.error;
      });
      row.append(info, btn);
      box.appendChild(row);
    }
  }

  // ---- menu ----
  try { $('name').value = localStorage.getItem('sah-name') || ''; } catch (e) { /* ignore */ }
  function rememberName(n) {
    try { localStorage.setItem('sah-name', n); } catch (e) { /* ignore */ }
  }
  $('btnCreate').onclick = () => {
    const name = $('name').value.trim() || 'Player';
    rememberName(name);
    socket.emit('createRoom', { name }, (res) => {
      if (!res.ok) return ($('menuError').textContent = res.error);
      $('menuError').textContent = '';
      $('roomCode').textContent = res.code;
      showScreen('lobby');
    });
  };
  $('btnJoin').onclick = () => {
    const name = $('name').value.trim() || 'Player';
    const code = $('code').value.trim().toUpperCase();
    rememberName(name);
    socket.emit('joinRoom', { name, code }, (res) => {
      if (!res.ok) return ($('menuError').textContent = res.error);
      $('menuError').textContent = '';
      $('roomCode').textContent = res.code;
      showScreen('lobby');
    });
  };
  $('btnTeamA').onclick = () => socket.emit('setTeam', { team: 0 });
  $('btnTeamB').onclick = () => socket.emit('setTeam', { team: 1 });
  $('btnStart').onclick = () => socket.emit('startMatch', {}, (res) => {
    if (!res.ok) $('lobbyError').textContent = res.error;
  });
  $('btnShop').onclick = () => { renderShop(); $('shop').classList.remove('hidden'); };
  $('btnShopClose').onclick = () => $('shop').classList.add('hidden');
  $('btnBackLobby').onclick = () => {
    $('matchEnd').classList.add('hidden');
    showScreen('lobby');
    renderLobby();
  };

  // ---- input ----
  window.addEventListener('keydown', (e) => {
    keys[e.key] = true;
    if (e.key.startsWith('Arrow')) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => { keys[e.key] = false; });

  canvas.addEventListener('pointermove', (e) => {
    const p = worldPoint(e);
    mouse.x = p.x;
    mouse.y = p.y;
    mouse.inside = true;
    if (pointerDown && isHider()) target = p;
  });
  canvas.addEventListener('pointerleave', () => { mouse.inside = false; });
  canvas.addEventListener('pointerdown', (e) => {
    pointerDown = true;
    const p = worldPoint(e);
    mouse.x = p.x;
    mouse.y = p.y;
    if (isHider() && roundActive) target = p;
    if (isMyTurn()) fire(p);
  });
  window.addEventListener('pointerup', () => {
    pointerDown = false;
    target = null;
  });

  function fire(p) {
    const now = performance.now();
    if (now - lastFireClick < 400) return;
    lastFireClick = now;
    const spawn = turn.spawn;
    const angle = Math.atan2(p.y - spawn.y, p.x - spawn.x);
    socket.emit('fire', { angle });
  }

  // ---- socket events ----
  socket.on('connect', () => { $('status').textContent = ''; });
  socket.on('disconnect', () => { $('status').textContent = 'Connection lost. Reconnecting...'; });

  socket.on('roomState', (r) => {
    room = r;
    const inGame = $('game').classList.contains('active');
    if (!inGame) renderLobby();
    renderShop();
    if (inGame) $('coins').textContent = (me() || { coins: 0 }).coins;
  });

  socket.on('roundStart', (d) => {
    roundInfo = d;
    roundActive = true;
    turn = null;
    revealed = null;
    tracers = [];
    target = null;
    hiderPos = socket.id === d.hiderId ? { x: W / 2, y: H / 2 } : null;
    showScreen('game');
    $('matchEnd').classList.add('hidden');
    $('roundNo').textContent = d.number;
    $('status').textContent = isHider()
      ? `You are hiding! Shooters start in ${Math.round(d.setupMs / 1000)}s. Move with arrows/WASD or drag.`
      : `${d.hiderName} is hiding. Get ready...`;
    $('help').textContent = d.hidingTeam === (me() || {}).team
      ? 'Your team is hiding. Teammates can see the hider.'
      : 'Click the canvas to fire on your turn. You get 3 bullets (more with upgrades).';
  });

  socket.on('hiderMoved', (pos) => { hiderPos = pos; });

  socket.on('turn', (t) => {
    turn = t;
    myBullets = t.shooterId === socket.id ? t.bullets : 0;
  });

  socket.on('shot', (s) => {
    tracers.push({ from: s.from, to: s.to, result: s.result, t0: performance.now() });
    if (s.result === 'destroyed' && roundInfo && s.obstacleId !== null) {
      const o = roundInfo.obstacles.find((q) => q.id === s.obstacleId);
      if (o) o.alive = false;
    }
    if (s.shooterId === socket.id) myBullets = s.bulletsLeft;
    if (s.result === 'hit') flash = { text: 'HIT!', until: performance.now() + 1200 };
  });

  socket.on('roundEnd', (e) => {
    roundActive = false;
    turn = null;
    revealed = e.hiderPos;
    hiderPos = null;
    const winner = e.winnerTeam === null ? 'No point' : TEAM_NAMES[e.winnerTeam] + ' wins the round';
    $('status').textContent = `${winner}: ${e.reason}. Score ${e.score[0]} - ${e.score[1]}`;
    $('score').textContent = `${e.score[0]} - ${e.score[1]}`;
    $('help').textContent = 'Next round starts shortly...';
  });

  socket.on('matchEnd', (e) => {
    const m = me();
    const earned = e.coins[socket.id] || 0;
    const won = m && m.team === e.winnerTeam;
    $('endTitle').textContent = `${TEAM_NAMES[e.winnerTeam]} wins!`;
    $('endText').textContent = `${e.reason}. Final score ${e.score[0]} - ${e.score[1]}. ` +
      `${won ? 'You won' : 'You earned'} ${earned} coins.`;
    $('matchEnd').classList.remove('hidden');
  });

  // ---- main loop: movement, networking, drawing ----
  let last = performance.now();
  function update(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!isHider() || !roundActive || !hiderPos) return;

    let dx = 0;
    let dy = 0;
    if (keys.ArrowLeft || keys.a || keys.A) dx -= 1;
    if (keys.ArrowRight || keys.d || keys.D) dx += 1;
    if (keys.ArrowUp || keys.w || keys.W) dy -= 1;
    if (keys.ArrowDown || keys.s || keys.S) dy += 1;

    if (target) {
      const tx = target.x - hiderPos.x;
      const ty = target.y - hiderPos.y;
      const d = Math.hypot(tx, ty);
      if (d > 4) { dx = tx / d; dy = ty / d; } else { dx = 0; dy = 0; }
    }

    if (dx || dy) {
      const len = Math.hypot(dx, dy) || 1;
      const nx = hiderPos.x + (dx / len) * HIDER_SPEED * dt;
      const ny = hiderPos.y + (dy / len) * HIDER_SPEED * dt;
      if (validHiderPos(nx, ny)) {
        hiderPos = { x: nx, y: ny };
        if (now - lastSent > 50) {
          socket.emit('hiderMove', hiderPos);
          lastSent = now;
        }
      }
    }
  }

  function drawObstacle(o) {
    ctx.save();
    if (o.type === 'wall') {
      ctx.fillStyle = '#6b7280';
      ctx.fillRect(o.x, o.y, o.w, o.h);
      ctx.strokeStyle = '#4b5563';
      for (let y = o.y; y < o.y + o.h; y += 14) ctx.strokeRect(o.x, y, o.w, 14);
    } else if (o.type === 'crate') {
      ctx.fillStyle = '#8b5a2b';
      ctx.fillRect(o.x, o.y, o.w, o.h);
      ctx.strokeStyle = '#5c3a1b';
      ctx.lineWidth = 3;
      ctx.strokeRect(o.x + 2, o.y + 2, o.w - 4, o.h - 4);
      ctx.beginPath();
      ctx.moveTo(o.x, o.y); ctx.lineTo(o.x + o.w, o.y + o.h);
      ctx.moveTo(o.x + o.w, o.y); ctx.lineTo(o.x, o.y + o.h);
      ctx.stroke();
    } else {
      ctx.fillStyle = '#b91c1c';
      ctx.beginPath();
      ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#7f1d1d';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawArena(now) {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#d9cfb8';
    ctx.fillRect(0, 0, W, H);

    if (!roundInfo) {
      ctx.fillStyle = '#555';
      ctx.font = '24px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for the match to start...', W / 2, H / 2);
      return;
    }

    roundInfo.obstacles.forEach((o) => { if (o.alive) drawObstacle(o); });

    // shooter spawns
    const n = roundInfo.shooterQueue.length;
    const side = roundInfo.shootingTeam === 0 ? 0 : 1;
    roundInfo.shooterQueue.forEach((id, i) => {
      const p = spawnPos(side, n, i);
      const active = turn && turn.shooterId === id;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 16, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#f59e0b' : '#b3412b';
      ctx.fill();
      if (active) { ctx.lineWidth = 3; ctx.strokeStyle = '#111'; ctx.stroke(); }
      ctx.fillStyle = '#111';
      ctx.font = '13px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(nameOf(id), p.x, p.y - 22);
    });

    // hider
    const hp = hiderDrawPos();
    if (hp && canSeeHider()) {
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, HIDER_R, 0, Math.PI * 2);
      ctx.fillStyle = '#2e7d4f';
      ctx.fill();
      ctx.fillStyle = '#111';
      ctx.font = '13px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(nameOf(roundInfo.hiderId), hp.x, hp.y - 24);
    }

    // aim line for the shooter on turn
    if (isMyTurn() && mouse.inside) {
      ctx.save();
      ctx.setLineDash([6, 8]);
      ctx.strokeStyle = 'rgba(17,17,17,0.6)';
      ctx.beginPath();
      ctx.moveTo(turn.spawn.x, turn.spawn.y);
      ctx.lineTo(mouse.x, mouse.y);
      ctx.stroke();
      ctx.restore();
    }

    // tracers
    tracers = tracers.filter((t) => now - t.t0 < 600);
    for (const t of tracers) {
      const age = (now - t.t0) / 600;
      const color = {
        hit: '#facc15', blocked: '#374151', destroyed: '#f97316', miss: '#ffffff',
      }[t.result] || '#fff';
      ctx.save();
      ctx.globalAlpha = 1 - age;
      ctx.strokeStyle = color;
      ctx.lineWidth = t.result === 'hit' ? 4 : 2;
      ctx.beginPath();
      ctx.moveTo(t.from.x, t.from.y);
      ctx.lineTo(t.to.x, t.to.y);
      ctx.stroke();
      ctx.restore();
    }

    if (flash && now < flash.until) {
      ctx.fillStyle = '#b91c1c';
      ctx.font = 'bold 72px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(flash.text, W / 2, H / 2 - 120);
    }
  }

  let lastHudText = '';
  function updateHud() {
    const role = $('role');
    let text = '';
    let cls = 'role';
    if (roundInfo) {
      const m = me();
      if (isHider()) { text = 'HIDING'; cls += ' hider'; }
      else if (roundInfo.shooterQueue.includes(socket.id)) { text = 'SHOOTER'; cls += ' shooter'; }
      else if (m && m.team === roundInfo.hidingTeam) text = 'Hiding team';
      else text = 'Spectator';
    }
    if (role.textContent !== text) { role.textContent = text; role.className = cls; }
    $('bullets').textContent = isMyTurn() ? myBullets : '-';

    if (roundActive && turn && !isHider()) {
      const secs = Math.max(0, Math.ceil((turn.endsAt - Date.now()) / 1000));
      const msg = isMyTurn()
        ? `Your turn: ${myBullets} bullet(s) left. ${secs}s. Click to fire.`
        : `${nameOf(turn.shooterId)} is shooting (${secs}s)`;
      if (msg !== lastHudText) { $('status').textContent = msg; lastHudText = msg; }
    }
    if (room) {
      const s = room.score;
      $('score').textContent = `${s[0]} - ${s[1]}`;
    }
  }

  function frame(now) {
    update(now);
    drawArena(now);
    updateHud();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  showScreen('menu');
})();
