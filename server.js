'use strict';
// Сервер игры: комнаты, ходы, боты и таймеры живут здесь. Без внешних библиотек.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const engine = new Function('crypto', fs.readFileSync(path.join(__dirname, 'engine.js'), 'utf8') + ';return { createGame, act, viewFor }')(crypto.webcrypto);
const { createGame, act, viewFor } = engine;

const PORT = process.env.PORT || 3000;
const BETS = [100, 250, 500, 1000, 2500, 5000];
const FACES = 12, RANKS = 7, MAX_ROOMS = 300;
const EMOTES = 11;
const BOT_NAMES = ['Бот Вася', 'Бот Маша', 'Бот Петя', 'Бот Оля', 'Бот Гоша'];

const rooms = new Map();
const tokens = new Map(); // token -> { room, id }
const hits = new Map();   // ip -> [время запросов]

const pick = (v, list, def) => (list.includes(v) ? v : def);
const cleanName = (n) => String(n || 'Игрок').trim().slice(0, 33) || 'Игрок';
const cleanPhoto = (u) => (typeof u === 'string' && u.startsWith('https://t.me/') ? u.slice(0, 300) : '');
const cleanMember = (id, m = {}) => ({
  id, name: cleanName(m.name), photo: cleanPhoto(m.photo), bot: false,
  avatar: Number.isInteger(m.avatar) && m.avatar >= 0 && m.avatar < FACES ? m.avatar : 0,
  rank: Number.isInteger(m.rank) && m.rank >= 0 && m.rank < RANKS ? m.rank : 0,
});

// Таблица лидеров: в памяти, с копией на диск (на бесплатном Render диск может сбрасываться).
const SCORES = path.join(__dirname, 'scores.json');
const scores = new Map();
try { for (const r of JSON.parse(fs.readFileSync(SCORES, 'utf8'))) scores.set(r.id, r); } catch {}
let saveTimer = 0;
const flushScores = () => { saveTimer = 0; try { fs.writeFileSync(SCORES, JSON.stringify([...scores.values()])); } catch {} };
const num = (v, max) => Math.max(0, Math.min(Math.floor(Number(v)) || 0, max));
function score(body) {
  const id = String(body.id || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (id.length < 6) throw new Error('Нет id');
  if (!scores.has(id) && scores.size >= 5000) throw new Error('Таблица заполнена');
  const m = cleanMember(id, body);
  scores.set(id, { id, name: m.name, photo: m.photo, avatar: m.avatar, rating: num(body.rating, 100000),
    games: num(body.games, 1e6), wins: num(body.wins, 1e6), best: num(body.best, 1e4), at: Date.now() });
  if (!saveTimer) saveTimer = setTimeout(flushScores, 5000).unref();
  return { ok: true };
}
function top(id) {
  const all = [...scores.values()].sort((a, b) => b.rating - a.rating || b.wins - a.wins || a.at - b.at);
  const place = id ? all.findIndex((r) => r.id === id) + 1 : 0;
  return { total: all.length, place, list: all.slice(0, 50).map(({ at, ...r }) => r) };
}

function newRoom(o, open, bots) {
  const deck = pick(Number(o.deck), [24, 36, 52], 36);
  const max = Math.max(2, Math.min(Number(o.max) || 2, 6, deck / 6));
  let code;
  do code = Array.from(crypto.randomBytes(6), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join(''); while (rooms.has(code));
  const room = {
    code, open, bots, deck, max, bet: pick(Number(o.bet), BETS, 100), mode: pick(o.mode, ['podkidnoy', 'perevodnoy'], 'podkidnoy'),
    throwers: pick(o.throwers, ['all', 'near'], 'all'), time: pick(Number(o.time), [15, 30, 60], 30),
    members: [], game: null, gid: '', deadline: 0, timer: 0, botTimer: 0, autoTimer: 0, touched: Date.now(), emoted: new Map(),
    streams: new Map(), // res -> id
  };
  rooms.set(code, room);
  return room;
}

const humans = (room) => room.members.filter((m) => !m.bot);
const running = (room) => !!(room.game && !room.game.over);

function activeIds(g) {
  if (!g || g.over) return [];
  if (!g.table.length) return [g.players[g.attacker].id];
  const defender = g.players[g.defender].id;
  if (viewFor(g, defender).moves.take) return [defender];
  return g.players.filter((p) => viewFor(g, p.id).moves.pass).map((p) => p.id);
}

function snapshot(room, id) {
  return {
    type: 'state', you: id, hostId: room.members[0] && room.members[0].id, code: room.code, open: room.open, bet: room.bet,
    mode: room.mode, deck: room.deck, max: room.max, throwers: room.throwers, time: room.time, members: room.members, gid: room.gid,
    left: Math.max(0, room.deadline - Date.now()), active: activeIds(room.game), game: room.game ? viewFor(room.game, id) : null,
  };
}

function sendTo(room, id, obj) {
  const line = `data: ${JSON.stringify(obj)}\n\n`;
  for (const [res, who] of room.streams) if (who === id) res.write(line);
}

function broadcast(room) {
  room.touched = Date.now();
  for (const [res, id] of room.streams) res.write(`data: ${JSON.stringify(snapshot(room, id))}\n\n`);
}

const clearTimers = (room) => { clearTimeout(room.timer); clearTimeout(room.botTimer); clearTimeout(room.autoTimer); };

function closeRoom(room) {
  clearTimers(room);
  for (const res of room.streams.keys()) res.end();
  rooms.delete(room.code);
}

// Бот и «время вышло»
const weight = (g, c) => parseInt(c, 10) + (c.slice(-1) === g.trump ? 20 : 0);
const cheapest = (g, cards) => [...cards].sort((a, b) => weight(g, a) - weight(g, b))[0];

function botMove(g, id) {
  const m = viewFor(g, id).moves;
  const transfer = cheapest(g, m.transfer);
  if (transfer && weight(g, transfer) < 20) return { type: 'transfer', card: transfer };
  const defend = cheapest(g, Object.keys(m.defend).filter((c) => m.defend[c].length));
  if (defend && !(m.take && weight(g, defend) > 31 && g.deck.length > 6 && g.table.length < 2)) {
    return { type: 'defend', card: defend, target: m.defend[defend][0] };
  }
  if (m.take) return { type: 'take' };
  const attack = cheapest(g, m.attack);
  if (attack && (!g.table.length || weight(g, attack) < 13 || !g.deck.length)) return { type: 'attack', card: attack };
  return m.pass ? { type: 'pass' } : null;
}

function scheduleBot(room) {
  clearTimeout(room.botTimer);
  const g = room.game;
  if (!g || g.over) return;
  const bot = room.members.find((m) => m.bot && botMove(g, m.id));
  if (!bot) return;
  room.botTimer = setTimeout(() => {
    const move = rooms.get(room.code) === room && room.game === g && botMove(g, bot.id);
    if (move) play(room, bot.id, move);
  }, 700 + Math.random() * 600);
}

function onTimeout(room) {
  const g = room.game;
  if (!g || g.over) return;
  const id = (i) => g.players[i].id;
  if (!g.table.length) {
    play(room, id(g.attacker), { type: 'attack', card: cheapest(g, viewFor(g, id(g.attacker)).moves.attack) });
  } else if (viewFor(g, id(g.defender)).moves.take) {
    play(room, id(g.defender), { type: 'take' });
  } else {
    const bout = g.bouts;
    for (const p of g.players) if (room.game === g && g.bouts === bout && viewFor(g, p.id).moves.pass) play(room, p.id, { type: 'pass' });
  }
}

// Один ход или старт партии.
function play(room, id, action) {
  if (action.type === 'start') {
    if (running(room) || room.members.length < 2) return;
    clearTimeout(room.autoTimer);
    room.game = createGame(room.members.map((m) => m.id), room);
    room.gid = crypto.randomUUID();
  } else {
    if (!room.game) throw new Error('Игра не началась');
    act(room.game, id, action);
  }
  clearTimeout(room.timer);
  if (!room.game.over) {
    room.deadline = Date.now() + room.time * 1000;
    room.timer = setTimeout(() => onTimeout(room), room.time * 1000);
  }
  broadcast(room);
  scheduleBot(room);
}

function drop(room, id) {
  const idx = room.members.findIndex((m) => m.id === id);
  if (idx < 0) return;
  const wasRunning = running(room);
  const before = humans(room).length;
  room.members.splice(idx, 1);
  for (const [res, who] of room.streams) if (who === id) { room.streams.delete(res); res.end(); }
  for (const [t, v] of tokens) if (v.room === room.code && v.id === id) tokens.delete(t);
  clearTimeout(room.autoTimer);
  if (!humans(room).length) return closeRoom(room);
  if (wasRunning) {
    clearTimers(room);
    room.game = null;
    const share = Math.floor(room.bet / Math.max(1, before - 1));
    for (const m of humans(room)) sendTo(room, m.id, { type: 'aborted', share });
  } else if (room.game) {
    room.game = null;
  }
  broadcast(room);
}

// ───── HTTP ─────
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function limited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  const now = Date.now(), list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now); hits.set(ip, list);
  return list.length > (Number(process.env.RATE_LIMIT) || 1500);
}

function join(body) {
  const me = cleanMember('', body.me);
  const chips = Number(body.chips) || 0;
  let room;
  if (body.room) {
    room = rooms.get(String(body.room).toUpperCase().slice(0, 6));
    if (!room) throw new Error('Стол не найден');
    if (running(room)) throw new Error('Игра уже идёт');
    if (room.members.length >= room.max) throw new Error('Мест нет');
  } else {
    if (rooms.size >= MAX_ROOMS) throw new Error('Сервер перегружен, попробуйте позже');
    const c = body.create || {};
    room = newRoom(c, !!c.open && !body.bots, Math.max(0, Math.min(Number(body.bots) || 0, 5)));
  }
  if (chips < room.bet) { if (!room.members.length) rooms.delete(room.code); throw new Error(`Нужно ${room.bet} фишек`); }
  me.id = 'u' + crypto.randomBytes(5).toString('hex');
  me.seen = Date.now();
  room.members.push(me);
  room.game = null;
  if (room.bots) {
    for (let i = 0; i < Math.min(room.bots, room.max - 1); i++) {
      room.members.push({ id: 'bot' + (i + 1), name: BOT_NAMES[i], photo: '', avatar: 0, rank: 0, bot: true });
    }
  }
  const token = crypto.randomUUID();
  tokens.set(token, { room: room.code, id: me.id });
  if (room.bots) play(room, me.id, { type: 'start' });
  else {
    if (room.members.length === room.max) room.autoTimer = setTimeout(() => { if (rooms.get(room.code) === room && !room.game) try { play(room, me.id, { type: 'start' }); } catch {} }, 2500);
    broadcast(room);
  }
  return { token, room: room.code, id: me.id };
}

function action(body) {
  const t = tokens.get(body.token), room = t && rooms.get(t.room);
  if (!room || !room.members.some((m) => m.id === t.id)) throw new Error('Сессия устарела, зайдите заново');
  room.members.find((m) => m.id === t.id).seen = Date.now();
  const a = body.action || {};
  if (a.type === 'leave') { drop(room, t.id); return { ok: true }; }
  if (a.type === 'emote') {
    const i = a.i;
    if (!Number.isInteger(i) || i < 0 || i >= EMOTES || Date.now() - (room.emoted.get(t.id) || 0) < 1500) return { ok: true };
    room.emoted.set(t.id, Date.now());
    for (const m of humans(room)) sendTo(room, m.id, { type: 'emote', from: t.id, i });
    return { ok: true };
  }
  if (a.type === 'start' && room.members[0].id !== t.id) throw new Error('Начать может только создатель стола');
  play(room, t.id, a);
  return { ok: true };
}

function tables() {
  return [...rooms.values()].filter((r) => r.open).map((r) => ({
    code: r.code, bet: r.bet, deck: r.deck, mode: r.mode, max: r.max, throwers: r.throwers, running: running(r),
    members: r.members.map((m) => ({ name: m.name, photo: m.photo, avatar: m.avatar, rank: m.rank })),
  }));
}

const PAGE = path.join(__dirname, 'public', 'index.html');
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(fs.readFileSync(PAGE));
  }
  if (url.pathname === '/health') return json(res, 200, { ok: true, rooms: rooms.size });
  if (limited(req)) return json(res, 429, { error: 'Слишком много запросов, подождите минуту' });
  if (req.method === 'GET' && url.pathname === '/api/tables') return json(res, 200, tables());
  if (req.method === 'GET' && url.pathname === '/api/top') return json(res, 200, top(String(url.searchParams.get('id') || '').slice(0, 40)));
  if (req.method === 'GET' && url.pathname === '/events') {
    const t = tokens.get(url.searchParams.get('token')), room = t && rooms.get(t.room);
    const member = room && room.members.find((m) => m.id === t.id);
    if (!member) return json(res, 403, { error: 'Нет доступа' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    room.streams.set(res, t.id); member.seen = Date.now();
    res.write(`retry: 1500\ndata: ${JSON.stringify(snapshot(room, t.id))}\n\n`);
    return req.on('close', () => { room.streams.delete(res); member.seen = Date.now(); });
  }
  const handler = req.method === 'POST' && { '/api/join': join, '/api/action': action, '/api/score': score }[url.pathname];
  if (!handler) return json(res, 404, { error: 'Не найдено' });
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 10000) req.destroy(); });
  req.on('end', () => {
    try { json(res, 200, handler(JSON.parse(raw || '{}'))); } catch (e) { json(res, 400, { error: e.message }); }
  });
});

// Раз в несколько секунд: поддерживаем потоки и убираем пропавших игроков.
setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    for (const res of room.streams.keys()) res.write(': ping\n\n');
    for (const m of [...humans(room)]) {
      const online = [...room.streams.values()].includes(m.id);
      if (online) m.seen = now;
      else if (now - m.seen > 20000) drop(room, m.id);
    }
    if (rooms.get(room.code) === room && !room.streams.size && now - room.touched > 600000) closeRoom(room);
  }
  for (const [ip, list] of hits) if (!list.some((t) => now - t < 60000)) hits.delete(ip);
}, 5000).unref();

// Чтобы бесплатный Render не засыпал, раз в 10 минут обращаемся к своему публичному адресу.
if (process.env.RENDER_EXTERNAL_URL && process.env.KEEP_ALIVE !== '0') {
  const ping = () => require('https').get(process.env.RENDER_EXTERNAL_URL + '/health', (r) => r.resume()).on('error', () => {});
  setInterval(ping, 10 * 60 * 1000).unref();
}

if (require.main === module) server.listen(PORT, () => console.log('Сервер запущен на порту ' + PORT));
module.exports = { server };

