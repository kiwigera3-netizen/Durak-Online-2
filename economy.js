// Прогресс игрока: фишки (только игровые), рейтинг, ранги, задания, оформление.
const RANKS = [
  { at: 0, name: 'Новичок', icon: '🌱', reward: 0 },
  { at: 100, name: 'Любитель', icon: '🥉', reward: 500 },
  { at: 250, name: 'Игрок', icon: '🥈', reward: 1000 },
  { at: 500, name: 'Знаток', icon: '🥇', reward: 2000 },
  { at: 900, name: 'Мастер', icon: '💎', reward: 4000, back: 'ruby' },
  { at: 1500, name: 'Гроссмейстер', icon: '👑', reward: 8000, felt: 'royal' },
  { at: 2500, name: 'Легенда', icon: '🔥', reward: 20000, back: 'gold' },
];
const BETS = [100, 250, 500, 1000, 2500, 5000];
const BACKS = {
  violet: { name: 'Аметист', price: 0, a: '#6c5ce7', b: '#4130a8' },
  emerald: { name: 'Изумруд', price: 1500, a: '#00b894', b: '#00695c' },
  ocean: { name: 'Океан', price: 3000, a: '#2e9bff', b: '#1450a3' },
  ruby: { name: 'Рубин', rank: 'Мастер', a: '#ff5c77', b: '#9c1c3c' },
  gold: { name: 'Золото', rank: 'Легенда', a: '#ffd35c', b: '#b7791f' },
};
const FELTS = {
  green: { name: 'Классика', price: 0, a: '#13774b', b: '#06301f' },
  blue: { name: 'Ночь', price: 2000, a: '#1f5aa8', b: '#0a1f45' },
  red: { name: 'Бордо', price: 4000, a: '#8e2f45', b: '#35101b' },
  royal: { name: 'Королевский', rank: 'Гроссмейстер', a: '#5b35a8', b: '#1d0f45' },
};
const TASKS = [
  { id: 'play', title: 'Сыграйте 3 партии', goal: 3, reward: 300 },
  { id: 'win', title: 'Победите 2 раза', goal: 2, reward: 500 },
  { id: 'clean', title: 'Победите, ни разу не взяв карты', goal: 1, reward: 700 },
];
const DAILY = 500;

const freshSave = () => ({
  chips: 3000, rating: 0, peak: 0, games: 0, wins: 0, losses: 0, draws: 0, streak: 0, best: 0,
  claimed: [], bonusDay: '', day: '', progress: {}, done: [], owned: ['b:violet', 'f:green'],
  back: 'violet', felt: 'green', nick: '', avatar: 0, pending: null,
});

const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const rankIndex = (rating) => RANKS.reduce((best, r, i) => (rating >= r.at ? i : best), 0);

function newDay(s) {
  if (s.day !== today()) { s.day = today(); s.progress = {}; s.done = []; }
}

// Списывает ставку в начале партии.
function startStake(s, gid, bet) {
  if (s.pending && s.pending.gid === gid) return false;
  s.chips = Math.max(0, s.chips - bet);
  s.pending = { gid, bet };
  return true;
}

// Итог партии. fool === null означает ничью.
function finishGame(s, { gid, fool, you, players, took, bot }) {
  if (!s.pending || s.pending.gid !== gid) return null;
  const { bet } = s.pending;
  s.pending = null;
  newDay(s);
  const result = fool === null ? 'draw' : fool === you ? 'loss' : 'win';
  const payout = result === 'draw' ? bet : result === 'win' ? Math.floor((bet * players) / (players - 1)) : 0;
  const delta = { win: bot ? 10 : 25, loss: bot ? -5 : -15, draw: bot ? 2 : 5 }[result];
  const before = s.rating;
  s.chips += payout;
  s.rating = Math.max(0, s.rating + delta);
  s.peak = Math.max(s.peak, s.rating);
  s.games++;
  s[{ win: 'wins', loss: 'losses', draw: 'draws' }[result]]++;
  s.streak = result === 'win' ? s.streak + 1 : 0;
  s.best = Math.max(s.best, s.streak);
  s.progress.play = (s.progress.play || 0) + 1;
  if (result === 'win') {
    s.progress.win = (s.progress.win || 0) + 1;
    if (!took) s.progress.clean = 1;
  }
  return { result, net: payout - bet, rating: s.rating - before };
}

// Партия прервана. leftByMe — вышел сам игрок: ставка сгорает.
function abortGame(s, { leftByMe, share = 0 }) {
  if (!s.pending) return 0;
  const { bet } = s.pending;
  s.pending = null;
  if (leftByMe) {
    s.rating = Math.max(0, s.rating - 15); s.games++; s.losses++; s.streak = 0;
    return -bet;
  }
  s.chips += bet + share;
  return share;
}

function claimRank(s, i) {
  const r = RANKS[i];
  if (!r || !r.reward || s.claimed.includes(i) || s.peak < r.at) return 0;
  s.claimed.push(i);
  s.chips += r.reward;
  if (r.back) s.owned.push('b:' + r.back);
  if (r.felt) s.owned.push('f:' + r.felt);
  return r.reward;
}

function claimTask(s, id) {
  newDay(s);
  const t = TASKS.find((x) => x.id === id);
  if (!t || s.done.includes(id) || (s.progress[id] || 0) < t.goal) return 0;
  s.done.push(id); s.chips += t.reward;
  return t.reward;
}

function claimDaily(s) {
  if (s.bonusDay === today()) return 0;
  s.bonusDay = today(); s.chips += DAILY;
  return DAILY;
}

function buy(s, kind, key) {
  const item = (kind === 'b' ? BACKS : FELTS)[key];
  const tag = `${kind}:${key}`;
  if (!item) return false;
  if (!s.owned.includes(tag)) {
    if (item.rank || s.chips < item.price) return false;
    s.chips -= item.price; s.owned.push(tag);
  }
  s[kind === 'b' ? 'back' : 'felt'] = key;
  return true;
}
