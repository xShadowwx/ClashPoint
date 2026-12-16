const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const inPublic = path.join(__dirname, 'public', 'index.html');
const page = fs.existsSync(inPublic) ? inPublic : path.join(__dirname, 'index.html');
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
});
const rooms = new Map();
let nextId = 1;
const send = (ws, m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
const all = (room, m) => room.players.forEach(p => send(p, m));
const list = room => room.players.map(p => ({ id: p.id, name: p.name, team: p.team }));
const count = (room, team) => room.players.filter(p => p.team === team).length;
const nameOf = (room, id) => (room.players.find(p => p.id === id) || {}).name || 'Someone';

function lobby(room, note) {
  clearTimeout(room.timer);
  room.state = 'lobby';
  // after a free-for-all match, everybody goes back to their lobby team
  room.players.forEach(p => { if (p.lt !== undefined) { p.team = p.lt; p.lt = undefined; } });
  room.players.forEach(p => send(p, { t: 'lobby', code: room.code, you: p.id, host: room.players[0].id,
    players: list(room), map: room.map, mode: room.mode, note }));
}
function startRound(room) {
  room.state = 'count';
  room.players.forEach(p => { p.hp = 100; p.healed = false; });
  room.players.forEach(p => send(p, { t: 'round', you: p.id, players: list(room), score: room.score,
    scores: room.fscore, map: room.map, mode: room.mode }));
  room.timer = setTimeout(() => {
    room.state = 'fight';
    all(room, { t: 'fight' });
    room.timer = setTimeout(() => endRound(room, -1), 90000);
  }, 3000);
}
function endRound(room, winner) {
  clearTimeout(room.timer);
  room.state = 'over';
  const ffa = room.mode === 'ffa';
  if (winner >= 0) { if (ffa) room.fscore[winner] = (room.fscore[winner] || 0) + 1; else room.score[winner]++; }
  all(room, ffa ? { t: 'end', ffa: 1, winner, scores: room.fscore } : { t: 'end', winner, score: room.score });
  room.timer = setTimeout(() => {
    if (ffa) {
      const champ = Object.keys(room.fscore).find(id => room.fscore[id] >= 5);
      if (champ) return lobby(room, nameOf(room, +champ) + ' won the match');
    } else {
      const champ = room.score.findIndex(s => s >= 5);
      if (champ >= 0) return lobby(room, (champ ? 'Red' : 'Blue') + ' team won the match');
    }
    startRound(room);
  }, 2500);
}
function check(room) {
  if (room.state !== 'fight' && room.state !== 'count') return;
  if (room.mode === 'ffa') {
    const alive = room.players.filter(p => p.hp > 0);
    if (alive.length <= 1) endRound(room, alive.length ? alive[0].id : -1);
    return;
  }
  const alive = [0, 1].map(t => room.players.some(p => p.team === t && p.hp > 0));
  if (!alive[0] || !alive[1]) endRound(room, alive[0] ? 0 : alive[1] ? 1 : -1);
}
function hurt(room, victim, amount) {
  if (room.state !== 'fight' || !(amount > 0) || victim.hp <= 0) return;
  victim.hp -= Math.min(amount, 135);
  all(room, { t: 'hp', id: victim.id, hp: victim.hp });
  check(room);
}

new WebSocketServer({ server, maxPayload: 1024 }).on('connection', ws => {
  ws.id = nextId++;
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.t === 'join' && !ws.room) {
      let code = String(m.room || '').replace(/\D/g, '').slice(0, 6);
      if (code && !rooms.has(code)) return send(ws, { t: 'error', text: 'No party with that code. Check the number, or leave it blank to create one.' });
      while (!code || (!m.room && rooms.has(code))) code = String(Math.floor(1000 + Math.random() * 9000));
      const room = rooms.get(code) || { code, players: [], state: 'lobby', score: [0, 0], fscore: {}, map: 0, mode: 'teams' };
      if (room.state !== 'lobby') return send(ws, { t: 'error', text: 'That match already started. Join when it ends.' });
      if (room.players.length >= 8) return send(ws, { t: 'error', text: 'That party is full.' });
      rooms.set(code, room);
      ws.name = String(m.name || '').slice(0, 14) || 'Player ' + ws.id;
      ws.team = count(room, 0) <= count(room, 1) ? 0 : 1;
      ws.room = room;
      room.players.push(ws);
      return lobby(room);
    }
    const room = ws.room;
    if (!room) return;
    const host = room.players[0] === ws;
    if (room.state === 'lobby') {
      if (m.t === 'team') {
        // anyone can move themselves; only the host can move other players
        const target = m.id && m.id !== ws.id ? room.players.find(p => p.id === m.id) : ws;
        if (!target || (target !== ws && !host)) return;
        if (count(room, 1 - target.team) < 4) { target.team = 1 - target.team; lobby(room); }
      }
      if (m.t === 'map' && host && [0, 1, 2, 3, 4, 5].includes(m.i)) { room.map = m.i; lobby(room); }
      if (m.t === 'mode' && host && (m.m === 'teams' || m.m === 'ffa')) { room.mode = m.m; lobby(room); }
      if (m.t === 'start' && host) {
        if (room.mode === 'ffa') {
          if (room.players.length < 2) return lobby(room, 'Free for all needs at least 2 players');
          room.players.forEach((p, i) => { p.lt = p.team; p.team = i; });
          room.fscore = {};
        } else {
          if (!count(room, 0) || !count(room, 1)) return lobby(room, 'Each team needs at least one player');
          room.score = [0, 0];
        }
        startRound(room);
      }
      return;
    }
    if (m.t === 'pos' || m.t === 'shot') room.players.forEach(p => p !== ws && send(p, { ...m, id: ws.id }));
    else if (m.t === 'hit' && ws.hp > 0) {
      const v = room.players.find(p => p.id === m.id);
      if (v && v !== ws && v.team !== ws.team) hurt(room, v, m.d);
    } else if (m.t === 'self') hurt(room, ws, m.d);
    else if (m.t === 'heal' && !ws.healed && ws.hp > 0 && room.state === 'fight') {
      ws.healed = true; ws.hp = Math.min(100, ws.hp + 50);
      all(room, { t: 'hp', id: ws.id, hp: ws.hp });
    }
  });
  ws.on('close', () => {
    const room = ws.room;
    if (!room) return;
    room.players = room.players.filter(p => p !== ws);
    if (!room.players.length) { clearTimeout(room.timer); return rooms.delete(room.code); }
    all(room, { t: 'gone', id: ws.id });
    if (room.state === 'lobby') lobby(room);
    else if (room.mode === 'ffa' ? room.players.length < 2 : (!count(room, 0) || !count(room, 1))) lobby(room, 'Not enough players left, so the match ended');
    else check(room);
  });
});
server.listen(process.env.PORT || 3000, () => console.log('Clash Point on port ' + (process.env.PORT || 3000)));
