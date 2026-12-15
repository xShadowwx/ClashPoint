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

function lobby(room, note) {
  clearTimeout(room.timer);
  room.state = 'lobby';
  room.players.forEach(p => send(p, { t: 'lobby', code: room.code, you: p.id, host: room.players[0].id, players: list(room), map: room.map, note }));
}
function startRound(room) {
  room.state = 'count';
  room.players.forEach(p => { p.hp = 100; p.healed = false; });
  room.players.forEach(p => send(p, { t: 'round', you: p.id, players: list(room), score: room.score, map: room.map }));
  room.timer = setTimeout(() => {
    room.state = 'fight';
    all(room, { t: 'fight' });
    room.timer = setTimeout(() => endRound(room, -1), 90000);
  }, 3000);
}
function endRound(room, winner) {
  clearTimeout(room.timer);
  room.state = 'over';
  if (winner >= 0) room.score[winner]++;
  all(room, { t: 'end', winner, score: room.score });
  room.timer = setTimeout(() => {
    const champ = room.score.findIndex(s => s >= 5);
    if (champ >= 0) lobby(room, (champ ? 'Red' : 'Blue') + ' team won the match');
    else startRound(room);
  }, 2500);
}
function check(room) {
  if (room.state !== 'fight' && room.state !== 'count') return;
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
      let code = String(m.room || '').toUpperCase().slice(0, 12);
      if (code && !rooms.has(code)) return send(ws, { t: 'error', text: 'No party with that code. Check it, or leave it blank to create one.' });
      while (!code || (!m.room && rooms.has(code))) code = Math.random().toString(36).slice(2, 6).toUpperCase();
      const room = rooms.get(code) || { code, players: [], state: 'lobby', score: [0, 0], map: 0 };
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
    if (room.state === 'lobby') {
      if (m.t === 'team' && count(room, 1 - ws.team) < 4) { ws.team = 1 - ws.team; lobby(room); }
      if (m.t === 'map' && room.players[0] === ws && [0, 1, 2, 3, 4, 5].includes(m.i)) { room.map = m.i; lobby(room); }
      if (m.t === 'start' && room.players[0] === ws) {
        if (!count(room, 0) || !count(room, 1)) return lobby(room, 'Each team needs at least one player');
        room.score = [0, 0];
        startRound(room);
      }
      return;
    }
    if (m.t === 'pos' || m.t === 'shot') room.players.forEach(p => p !== ws && send(p, { ...m, id: ws.id }));
    else if (m.t === 'hit' && ws.hp > 0) {
      const v = room.players.find(p => p.id === m.id);
      if (v && v.team !== ws.team) hurt(room, v, m.d);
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
    else if (!count(room, 0) || !count(room, 1)) lobby(room, 'A team left, so the match ended');
    else check(room);
  });
});
server.listen(process.env.PORT || 3000, () => console.log('Clash Point on port ' + (process.env.PORT || 3000)));
