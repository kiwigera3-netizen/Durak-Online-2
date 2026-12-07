const SUITS = ['S', 'H', 'D', 'C'];
const LOWEST = { 24: 9, 36: 6, 52: 2 };
const parse = (c) => ({ suit: c.slice(-1), rank: parseInt(c, 10) });
const randomInt = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;

function createGame(ids, { mode = 'podkidnoy', deck: size = 36, throwers = 'all' } = {}) {
  if (ids.length < 2 || ids.length > 6 || ids.length * 6 > size) throw new Error('Неверное число игроков для этой колоды');
  const low = LOWEST[size];
  const deck = SUITS.flatMap((s) => Array.from({ length: 15 - low }, (_, i) => low + i + s));
  for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  const g = {
    mode, throwers, deck, trumpCard: deck[0], trump: parse(deck[0]).suit, bouts: 0, discard: 0,
    players: ids.map((id) => ({ id, hand: deck.splice(-6), took: false })),
    table: [], taking: false, passed: new Set(), over: false, fool: null, attacker: 0, defender: 1,
  };
  let best = 99;
  g.players.forEach((p, i) => p.hand.forEach((c) => {
    const { suit, rank } = parse(c);
    if (suit === g.trump && rank < best) { best = rank; g.attacker = i; }
  }));
  g.defender = nextActive(g, g.attacker);
  return g;
}

function nextActive(g, from) {
  const n = g.players.length;
  for (let k = 1; k <= n; k++) { const i = (from + k) % n; if (g.players[i].hand.length) return i; }
  return from;
}

function beats(g, attack, defense) {
  const a = parse(attack), d = parse(defense);
  if (a.suit === d.suit) return d.rank > a.rank;
  return d.suit === g.trump;
}

const uncovered = (g) => g.table.filter((p) => !p.d).length;
// В первом отбое не больше пяти карт.
const limit = (g) => (g.bouts === 0 ? 5 : 6);
const tableRanks = (g) => new Set(g.table.flatMap((p) => [p.a, p.d]).filter(Boolean).map((c) => parse(c).rank));

// Может ли игрок вообще подкидывать защищающемуся.
function eligible(g, i) {
  if (i === g.defender || !g.players[i].hand.length) return false;
  return g.throwers === 'all' || i === g.attacker || i === nextActive(g, g.defender);
}

function canAttack(g, i, card) {
  if (g.over || i < 0 || i === g.defender || !g.players[i].hand.includes(card)) return false;
  if (!g.table.length) return i === g.attacker;
  if (!eligible(g, i) || g.table.length >= limit(g)) return false;
  if (uncovered(g) + 1 > g.players[g.defender].hand.length) return false;
  return tableRanks(g).has(parse(card).rank);
}

function canDefend(g, i, card, target) {
  const pair = g.table[target];
  return !g.over && i === g.defender && !g.taking && !!pair && !pair.d && g.players[i].hand.includes(card) && beats(g, pair.a, card);
}

function canTransfer(g, i, card) {
  if (g.over || g.mode !== 'perevodnoy' || i !== g.defender || g.taking) return false;
  if (!g.table.length || g.table.length >= limit(g) || g.table.some((p) => p.d)) return false;
  if (!g.players[i].hand.includes(card) || parse(card).rank !== parse(g.table[0].a).rank) return false;
  const next = nextActive(g, i);
  return next !== i && g.players[next].hand.length >= g.table.length + 1;
}

const canTake = (g, i) => !g.over && i === g.defender && !g.taking && uncovered(g) > 0;
const canPass = (g, i) => !g.over && i >= 0 && g.table.length > 0 && eligible(g, i) &&
  (g.taking || uncovered(g) === 0) && !g.passed.has(i);

function act(g, id, action) {
  const i = g.players.findIndex((p) => p.id === id);
  if (i < 0) throw new Error('Вы не в этой игре');
  const { type, card, target } = action;
  const hand = g.players[i].hand;
  const drop = () => hand.splice(hand.indexOf(card), 1);
  if (type === 'attack' && canAttack(g, i, card)) {
    drop(); g.table.push({ a: card, d: null }); g.passed.clear();
  } else if (type === 'defend' && canDefend(g, i, card, target)) {
    drop(); g.table[target].d = card; g.passed.clear();
  } else if (type === 'transfer' && canTransfer(g, i, card)) {
    const next = nextActive(g, i);
    drop(); g.table.push({ a: card, d: null }); g.passed.clear();
    g.attacker = i; g.defender = next;
  } else if (type === 'take' && canTake(g, i)) {
    g.taking = true; g.passed.clear();
  } else if (type === 'pass' && canPass(g, i)) {
    g.passed.add(i);
  } else {
    throw new Error('Так ходить нельзя');
  }
  settle(g);
}

function settle(g) {
  if (!g.table.length) return;
  const def = g.players[g.defender];
  const allCovered = uncovered(g) === 0;
  const everyonePassed = g.players.every((p, i) => !eligible(g, i) || g.passed.has(i));
  const defenderDone = allCovered && !g.taking && (!def.hand.length || g.table.length >= limit(g));
  if (!defenderDone && !((g.taking || allCovered) && everyonePassed)) return;

  const took = g.taking;
  const cards = g.table.flatMap((p) => [p.a, p.d]).filter(Boolean);
  if (took) { def.hand.push(...cards); def.took = true; } else g.discard += cards.length;
  const oldDefender = g.defender, n = g.players.length, order = [];
  for (let k = 0; k < n; k++) { const i = (g.attacker + k) % n; if (i !== oldDefender) order.push(i); }
  order.push(oldDefender);
  for (const i of order) while (g.players[i].hand.length < 6 && g.deck.length) g.players[i].hand.push(g.deck.pop());
  g.table = []; g.taking = false; g.passed.clear(); g.bouts++;

  const left = g.players.filter((p) => p.hand.length);
  if (left.length <= 1) { g.over = true; g.fool = left[0] ? left[0].id : null; return; }
  g.attacker = !took && g.players[oldDefender].hand.length ? oldDefender : nextActive(g, oldDefender);
  g.defender = nextActive(g, g.attacker);
}

function viewFor(g, id) {
  const me = g.players.findIndex((p) => p.id === id);
  const hand = me < 0 ? [] : g.players[me].hand;
  return {
    mode: g.mode, trump: g.trump, trumpCard: g.trumpCard, deckSize: g.deck.length, discard: g.discard,
    table: g.table, taking: g.taking, over: g.over, fool: g.fool, me, hand, attacker: g.attacker, defender: g.defender,
    players: g.players.map((p, i) => ({ id: p.id, count: p.hand.length, passed: g.passed.has(i), took: p.took })),
    moves: {
      attack: hand.filter((c) => canAttack(g, me, c)),
      transfer: hand.filter((c) => canTransfer(g, me, c)),
      defend: Object.fromEntries(hand.map((c) => [c, g.table.map((_, t) => t).filter((t) => canDefend(g, me, c, t))])),
      take: canTake(g, me), pass: canPass(g, me),
    },
  };
}
