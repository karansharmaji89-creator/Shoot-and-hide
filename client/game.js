/* Shoot and Hide - client.
   The server is authoritative: this file draws the game, reads input and sends requests. */
(() => {
  const W = 1200;
  const H = 700;
  const HIDER_R = 16;
  const HIDER_SPEED = 240;      // px per second
  const SCOPE_R = 150;
  const SCOPE_ZOOM = 2.2;
  const TEAM_NAMES = ['Team A', 'Team B'];
  const TEAM_COLORS = ['#3fa9f5', '#ff6b5b'];

  const socket = io(window.SERVER_URL || undefined, { transports: ['websocket', 'polling'] });
  const $ = (id) => document.getElementById(id);
  const canvas = $('arena');
  const ctx = canvas.getContext('2d');

  // ---- state ----
  let room = null;
  let roundInfo = null;   // from 'roundStart'
  let turn = null;        // from 'turn'
  let roundActive = false;
  let revealed = null;    // hider position shown after the round ends
  let hiderPos = null;    // own position (hider) or last position sent to teammates
  let myBullets = 0;
  let tracers = [];
  let banner = null;      // { title, sub, until, color }
  let hitPopup = null;    // { text, until }
  let lastRoundEnd = null;
  let target = null;      // pointer target for hider
  let pointerDown = false;
  let lastFireClick = 0;
  let lastSent = 0;
  let matchReward = null;
  const mouse = { x: W / 2, y: H / 2, inside: false };
  const keys = {};

  // Sprites (SVG files in client/assets)
  const sprites = {};
  ['crate', 'drum', 'wall', 'hider', 'shooter'].forEach((name) => {
    const img = new Image();
    img.src = 'assets/' + name + '.svg';
    sprites[name] = img;
  });
  function ready(img) {
    return img && img.complete && img.naturalWidth > 0;
  }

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
    return !!roundInfo && socket.id === roundInfo.hiderId;
  }
  function isMyTurn() {
    return !!turn && roundActive && turn.shooterId === socket.id;
  }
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
  function circleHitsRect(cx, cy, r, o) {
    if (!o.alive) return false;
    const nx = Math.max(o.x, Math.min(cx, o.x + o.w));
    const ny = Math.max(o.y, Math.min(cy, o.y + o.h));
    return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
  }
  function validHiderPos(x, y) {
    if (x < HIDER_R || y < HIDER_R || x > W - HIDER_R || y > H - HIDER_R) return false;
    if (!roundInfo) return false;
    return !roundInfo.obstacles.some((o) => circleHitsRect(x, y, HIDER_R, o));
  }
  function worldPoint(evt) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((evt.clientX - rect.left) * W) / rect.width,
      y: ((evt.clientY - rect.top) * H) / rect.height,
    };
  }
  function showBanner(title, sub, ms, color) {
    banner = { title, sub, until: performance.now() + ms, color: color || '#ffffff' };
  }
  function showHit(text, ms) {
    hitPopup = { text, until: performance.now() + ms };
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
        const left = document.createElement('span');
        left.textContent = p.name;
        const right = document.createElement('span');
        right.textContent = '🏆 ' + p.trophies;
        li.append(left, right);
        ul.appendChild(li);
      });
    }
    const m = me();
    if (m) {
      $('lobbyTrophies').textContent = m.trophies;
      $('lobbyCoins').textContent = m.coins;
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
    const m = me();
    if (!room || !m) return;
    $('shopCoins').textContent = m.coins;
    $('coins').textContent = m.coins;
    $('trophies').textContent = m.trophies;
    const box = $('shopItems');
    box.innerHTML = '';
    for (const [key, item] of Object.entries(room.shop || {})) {
      const level = (m.upgrades && m.upgrades[key]) || 0;
      const row = document.createElement('div');
      row.className = 'shop-item';
      const info = document.createElement('div');
      info.innerHTML = '<b></b><br><small></small>';
      info.querySelector('b').textContent = item.name;
      info.querySelector('small').textContent = `Level ${level}/${item.maxLevel} · ${item.cost} coins`;
      const btn = document.createElement('button');
      btn.textContent = level >= item.maxLevel ? 'MAX' : 'BUY';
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
  $('btnShopLobby').onclick = () => { renderShop(); $('shop').classList.remove('hidden'); };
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
    mouse.inside = true;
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
    socket.emit('fire', { angle: Math.atan2(p.y - spawn.y, p.x - spawn.x) });
  }

  // ---- socket events ----
  socket.on('connect', () => { $('status').textContent = ''; });
  socket.on('disconnect', () => { $('status').textContent = 'Connection lost. Reconnecting...'; });

  socket.on('roomState', (r) => {
    room = r;
    if (!$('game').classList.contains('active')) renderLobby();
    renderShop();
    const m = me();
    if (m) {
      $('trophies').textContent = m.trophies;
      $('coins').textContent = m.coins;
    }
    if (room.score) {
      $('scoreA').textContent = room.score[0];
      $('scoreB').textContent = room.score[1];
    }
  });

  socket.on('roundStart', (d) => {
    roundInfo = d;
    roundInfo.setupUntil = Date.now() + d.setupMs;
    roundActive = true;
    turn = null;
    revealed = null;
    tracers = [];
    target = null;
    hiderPos = socket.id === d.hiderId ? { x: W / 2, y: H / 2 } : null;
    showScreen('game');
    $('matchEnd').classList.add('hidden');

    // Match intro card on the first round
    if (d.number === 1) {
      const a = room.players.filter((p) => p.team === 0);
      const b = room.players.filter((p) => p.team === 1);
      $('vsA').innerHTML = a.map((p) => `<li>${escapeHtml(p.name)}</li>`).join('');
      $('vsB').innerHTML = b.map((p) => `<li>${escapeHtml(p.name)}</li>`).join('');
      $('versus').classList.remove('hidden');
      setTimeout(() => $('versus').classList.add('hidden'), 2500);
    }

    showBanner(
      `ROUND ${d.number}`,
      isHider() ? 'You hide. Shooters start soon.' : `${d.hiderName} is hiding`,
      2200,
    );
    $('help').textContent = d.hidingTeam === (me() || {}).team
      ? 'Your team hides. Teammates can see the hider.'
      : 'Click to aim and fire on your turn. Each shooter gets 3 bullets.';
  });

  socket.on('hiderMoved', (pos) => { hiderPos = pos; });

  socket.on('turn', (t) => {
    turn = t;
    myBullets = t.shooterId === socket.id ? t.bullets : 0;
    if (t.shooterId === socket.id) {
      showBanner('YOUR TURN', `${t.bullets} bullets. Aim with the mouse and click.`, 1800, '#d7ff4a');
    }
  });

  socket.on('shot', (s) => {
    tracers.push({ from: s.from, to: s.to, result: s.result, t0: performance.now() });
    if (s.result === 'destroyed' && roundInfo && s.obstacleId !== null) {
      const o = roundInfo.obstacles.find((q) => q.id === s.obstacleId);
      if (o) o.alive = false;
    }
    if (s.shooterId === socket.id) myBullets = s.bulletsLeft;
  });

  socket.on('roundEnd', (e) => {
    roundActive = false;
    turn = null;
    revealed = e.hiderPos;
    hiderPos = null;
    lastRoundEnd = e;
    if (e.hitterId) {
      showHit('BODY SHOT', 1600);
    }
    const title = e.winnerTeam === null
      ? 'NO POINT'
      : `${TEAM_NAMES[e.winnerTeam].toUpperCase()} WINS THE ROUND`;
    showBanner(title, e.reason, 2800, e.winnerTeam === null ? '#ffffff' : TEAM_COLORS[e.winnerTeam]);
    $('scoreA').textContent = e.score[0];
    $('scoreB').textContent = e.score[1];
    $('status').textContent = `Next round starts shortly... ${e.score[0]} - ${e.score[1]}`;
    $('help').textContent = '';
  });

  socket.on('matchEnd', (e) => {
    const m = me();
    const won = !!m && m.team === e.winnerTeam;
    const reward = e.rewards[socket.id] || { coins: 0, trophies: 0 };
    matchReward = reward;
    $('matchEnd').querySelector('.results').classList.toggle('lose', !won);
    $('resultTitle').textContent = won ? 'VICTORY' : 'DEFEAT';
    $('resultReason').textContent = `${TEAM_NAMES[e.winnerTeam]} wins: ${e.reason}`;
    $('resA').textContent = e.score[0];
    $('resB').textContent = e.score[1];
    $('rwCoins').textContent = '+' + reward.coins;
    $('rwTrophies').textContent = '+' + reward.trophies;
    $('matchEnd').classList.remove('hidden');
  });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  // ---- movement ----
  function updateHider(now, dt) {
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

  // ---- drawing ----
  function drawFloor() {
    ctx.fillStyle = '#f2d08a';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(120, 95, 60, 0.12)';
    ctx.lineWidth = 2;
    for (let x = 0; x < W; x += 60) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 60) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  }

  function drawObstacle(o) {
    if (ready(sprites[o.type])) {
      ctx.drawImage(sprites[o.type], o.x, o.y, o.w, o.h);
      return;
    }
    ctx.save();
    if (o.type === 'wall') {
      ctx.fillStyle = '#8a8f99';
      ctx.fillRect(o.x, o.y, o.w, o.h);
      ctx.strokeStyle = '#5d626c';
      ctx.lineWidth = 2;
      for (let y = o.y; y < o.y + o.h; y += 16) ctx.strokeRect(o.x, y, o.w, 16);
    } else if (o.type === 'crate') {
      ctx.fillStyle = '#b07a43';
      ctx.fillRect(o.x, o.y, o.w, o.h);
      ctx.strokeStyle = '#6e4a24';
      ctx.lineWidth = 4;
      ctx.strokeRect(o.x + 3, o.y + 3, o.w - 6, o.h - 6);
      ctx.beginPath();
      ctx.moveTo(o.x + 6, o.y + 6); ctx.lineTo(o.x + o.w - 6, o.y + o.h - 6);
      ctx.moveTo(o.x + o.w - 6, o.y + 6); ctx.lineTo(o.x + 6, o.y + o.h - 6);
      ctx.stroke();
    } else {
      // drum
      ctx.fillStyle = '#d9412f';
      ctx.beginPath();
      ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#7d1d12';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#f5d23a';
      ctx.fillRect(o.x + 4, o.y + o.h / 2 - 4, o.w - 8, 8);
    }
    ctx.restore();
  }

  function drawWorld(now) {
    drawFloor();
    if (!roundInfo) {
      ctx.fillStyle = '#555';
      ctx.font = 'bold 26px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for the match to start...', W / 2, H / 2);
      return;
    }

    roundInfo.obstacles.forEach((o) => { if (o.alive) drawObstacle(o); });

    // shooters
    const n = roundInfo.shooterQueue.length;
    const side = roundInfo.shootingTeam === 0 ? 0 : 1;
    const teamColor = TEAM_COLORS[roundInfo.shootingTeam];
    roundInfo.shooterQueue.forEach((id, i) => {
      const p = spawnPos(side, n, i);
      const active = turn && turn.shooterId === id;
      if (active) {
        ctx.beginPath();
        ctx.ellipse(p.x, p.y + 18, 26, 7, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(215,255,74,0.8)';
        ctx.fill();
      }
      if (ready(sprites.shooter)) {
        ctx.drawImage(sprites.shooter, p.x - 35, p.y - 82, 70, 100);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 18, 0, Math.PI * 2);
        ctx.fillStyle = teamColor;
        ctx.fill();
      }
      ctx.fillStyle = '#1b1f24';
      ctx.font = 'bold 13px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(nameOf(id), p.x, p.y - 90);
    });

    // hider
    const hp = revealed || hiderPos;
    if (hp && canSeeHider()) {
      if (ready(sprites.hider)) {
        ctx.drawImage(sprites.hider, hp.x - 19, hp.y - 82, 38, 100);
      } else {
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, HIDER_R, 0, Math.PI * 2);
        ctx.fillStyle = '#2e7d4f';
        ctx.fill();
      }
      ctx.fillStyle = '#1b1f24';
      ctx.font = 'bold 13px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(nameOf(roundInfo.hiderId), hp.x, hp.y - 90);
    }

    // aim line for the shooter on turn
    if (isMyTurn() && mouse.inside) {
      ctx.save();
      ctx.setLineDash([6, 8]);
      ctx.strokeStyle = 'rgba(20,24,29,0.55)';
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
      const color = { hit: '#ffd23f', blocked: '#2b2f36', destroyed: '#ff8a1f', miss: '#ffffff' }[t.result] || '#fff';
      ctx.save();
      ctx.globalAlpha = 1 - age;
      ctx.strokeStyle = color;
      ctx.lineWidth = t.result === 'hit' ? 5 : 3;
      ctx.beginPath();
      ctx.moveTo(t.from.x, t.from.y);
      ctx.lineTo(t.to.x, t.to.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawBullet(x, y, used) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = used ? '#2b2f36' : '#d7ff4a';
    ctx.strokeStyle = used ? '#14171c' : '#5a7a00';
    ctx.lineWidth = 2;
    ctx.fillRect(-7, -4, 14, 26);
    ctx.beginPath();
    ctx.moveTo(-7, -4);
    ctx.quadraticCurveTo(0, -22, 7, -4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawHud(now) {
    // phase label (top centre)
    let label = null;
    if (roundInfo && roundActive) {
      if (!turn && Date.now() < roundInfo.setupUntil) {
        const secs = Math.max(0, Math.ceil((roundInfo.setupUntil - Date.now()) / 1000));
        label = { text: 'HIDE!', sub: String(secs) };
      } else if (turn) {
        if (isMyTurn()) label = { text: 'YOUR TURN', sub: '' };
        else if (isHider()) label = { text: 'ENEMY IS SHOOTING', sub: '' };
        else if (roundInfo.hidingTeam === (me() || {}).team) label = { text: 'ENEMY IS SHOOTING', sub: '' };
        else label = { text: `${nameOf(turn.shooterId)} IS SHOOTING`, sub: '' };
      }
    }
    if (roundInfo && roundActive && !turn && !label) {
      label = { text: isHider() ? 'HIDE!' : 'ENEMY IS HIDING', sub: '' };
    }
    if (label) {
      ctx.save();
      ctx.fillStyle = 'rgba(20,24,29,0.85)';
      roundRect(W / 2 - 200, 24, 400, label.sub ? 110 : 60, 14);
      ctx.fill();
      ctx.fillStyle = '#eef2f6';
      ctx.textAlign = 'center';
      ctx.font = '900 30px system-ui';
      ctx.fillText(label.text, W / 2, 64);
      if (label.sub) {
        ctx.font = '900 56px system-ui';
        ctx.fillStyle = '#d7ff4a';
        ctx.fillText(label.sub, W / 2, 130);
      }
      ctx.restore();
    }

    // bullets for the current shooter
    if (isMyTurn() && turn) {
      const total = turn.bullets;
      for (let i = 0; i < total; i++) {
        drawBullet(W - 40 - i * 26, 56, i >= myBullets);
      }
    }

    // banner (round start, round end, your turn)
    if (banner && now < banner.until) {
      const left = banner.until - now;
      const a = Math.min(1, left / 350);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = 'rgba(20,24,29,0.9)';
      roundRect(W / 2 - 320, H / 2 - 90, 640, 150, 18);
      ctx.fill();
      ctx.fillStyle = banner.color;
      ctx.textAlign = 'center';
      ctx.font = '900 50px system-ui';
      ctx.fillText(banner.title, W / 2, H / 2 - 22);
      ctx.fillStyle = '#eef2f6';
      ctx.font = '600 22px system-ui';
      ctx.fillText(banner.sub, W / 2, H / 2 + 26);
      ctx.restore();
    }

    // hit popup
    if (hitPopup && now < hitPopup.until) {
      const a = Math.min(1, (hitPopup.until - now) / 400);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(W / 2, H / 2 - 170);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = 'rgba(20,24,29,0.9)';
      ctx.strokeStyle = '#ff3b3b';
      ctx.lineWidth = 6;
      ctx.fillRect(-90, -90, 180, 180);
      ctx.strokeRect(-90, -90, 180, 180);
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = a;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.font = '900 40px system-ui';
      ctx.fillText(hitPopup.text, W / 2, H / 2 - 150);
      ctx.restore();
    }
  }

  function drawScope(now) {
    if (!isMyTurn() || !mouse.inside) return;
    const mx = mouse.x;
    const my = mouse.y;
    ctx.save();
    ctx.beginPath();
    ctx.arc(mx, my, SCOPE_R, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(mx, my);
    ctx.scale(SCOPE_ZOOM, SCOPE_ZOOM);
    ctx.translate(-mx, -my);
    drawWorld(now);
    ctx.restore();

    // scope frame and crosshair
    ctx.save();
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(mx, my, SCOPE_R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(mx - SCOPE_R, my); ctx.lineTo(mx - 10, my);
    ctx.moveTo(mx + 10, my); ctx.lineTo(mx + SCOPE_R, my);
    ctx.moveTo(mx, my - SCOPE_R); ctx.lineTo(mx, my - 10);
    ctx.moveTo(mx, my + 10); ctx.lineTo(mx, my + SCOPE_R);
    ctx.stroke();
    ctx.restore();
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---- main loop ----
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    updateHider(now, dt);

    ctx.clearRect(0, 0, W, H);
    drawWorld(now);
    drawScope(now);
    drawHud(now);

    // status line
    if (roundActive && turn && !isHider()) {
      const secs = Math.max(0, Math.ceil((turn.endsAt - Date.now()) / 1000));
      $('status').textContent = isMyTurn()
        ? `Your turn: ${myBullets} bullet(s), ${secs}s`
        : `${nameOf(turn.shooterId)} is shooting (${secs}s)`;
    } else if (roundActive && isHider()) {
      $('status').textContent = turn ? 'Hide! Shooters are coming.' : 'Hide!';
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  showScreen('menu');
})();
