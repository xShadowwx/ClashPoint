const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const page = path.join(__dirname, 'public', 'index.html');
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
});
const rooms = new Map();
const send = (ws, m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

function startRound(room) {
  room.state = 'count';
  room.players.forEach((p, side) => {
    p.hp = 100; p.healed = false;
    send(p, { t: 'round', side, score: [room.score[side], room.score[1 - side]] });
  });
  room.timer = setTimeout(() => {
    room.state = 'fight';
    room.players.forEach(p => send(p, { t: 'fight' }));
  }, 3000);
}
function sendHp(room) {
  room.players.forEach((p, i) => send(p, { t: 'hp', you: p.hp, them: room.players[1 - i].hp }));
}
function damage(room, side, amount) {
  if (room.state !== 'fight' || !(amount > 0)) return;
  const victim = room.players[side];
  victim.hp -= Math.min(amount, 135);
  sendHp(room);
  if (victim.hp > 0) return;
  room.state = 'over';
  const winner = 1 - side;
  room.score[winner]++;
  const over = room.score[winner] >= 5;
  room.players.forEach((p, i) => send(p, { t: 'end', won: i === winner, score: [room.score[i], room.score[1 - i]], over }));
  if (!over) room.timer = setTimeout(() => startRound(room), 2500);
  else { rooms.delete(room.code); room.players.forEach(p => (p.room = null)); }
}

new WebSocketServer({ server, maxPayload: 1024 }).on('connection', ws => {
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.t === 'join' && !ws.room) {
      const code = String(m.room).toUpperCase().slice(0, 12);
      const room = rooms.get(code) || { code, players: [], score: [0, 0], state: 'wait' };
      if (room.players.length >= 2) return send(ws, { t: 'full' });
      rooms.set(code, room);
      room.players.push(ws);
      ws.room = room;
      if (room.players.length === 2) startRound(room); else send(ws, { t: 'wait' });
      return;
    }
    const room = ws.room;
    if (!room || room.players.length < 2) return;
    const me = room.players.indexOf(ws);
    if (m.t === 'pos' || m.t === 'shot') send(room.players[1 - me], m);
    else if (m.t === 'hit') damage(room, 1 - me, m.d);
    else if (m.t === 'self') damage(room, me, m.d);
    else if (m.t === 'heal' && !ws.healed && room.state === 'fight') {
      ws.healed = true; ws.hp = Math.min(100, ws.hp + 50); sendHp(room);
    }
  });
  ws.on('close', () => {
    const room = ws.room;
    if (!room) return;
    clearTimeout(room.timer);
    rooms.delete(room.code);
    room.players.forEach(p => { p.room = null; if (p !== ws) send(p, { t: 'left' }); });
  });
});
server.listen(process.env.PORT || 3000, () => console.log('Clash Point on http://localhost:' + (process.env.PORT || 3000)));
