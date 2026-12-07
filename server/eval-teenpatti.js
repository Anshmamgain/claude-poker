'use strict';
// Teen Patti 3-card rankings: Trail > Pure Sequence > Sequence > Color > Pair > High Card.
// Sequences: A-K-Q is highest, A-2-3 second, then K-Q-J down to 4-3-2.
const { rankOf, suitOf, RANKS, SUITS, RANK_NAME, RANK_PLURAL, shortRank } = require('./cards');

const B = 16;
const CAT_NAME = ['High Card', 'Pair', 'Color', 'Sequence', 'Pure Sequence', 'Trail'];

function seqValue(r) { // r sorted desc, distinct
  if (r[0] === 14 && r[1] === 13 && r[2] === 12) return 15;
  if (r[0] === 14 && r[1] === 3 && r[2] === 2) return 14;
  if (r[0] - r[1] === 1 && r[1] - r[2] === 1) return r[0];
  return 0;
}

function eval3(cards) {
  const r = cards.map(rankOf).sort((a, b) => b - a);
  const color = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const distinct = r[0] !== r[1] && r[1] !== r[2];
  const seq = distinct ? seqValue(r) : 0;
  let cat; let tb;
  if (r[0] === r[1] && r[1] === r[2]) { cat = 5; tb = [r[0]]; }
  else if (seq && color) { cat = 4; tb = [seq]; }
  else if (seq) { cat = 3; tb = [seq]; }
  else if (color) { cat = 2; tb = r; }
  else if (r[0] === r[1] || r[1] === r[2]) {
    cat = 1;
    const pair = r[1];
    const kicker = r[0] === r[1] ? r[2] : r[0];
    tb = [pair, kicker];
  } else { cat = 0; tb = r; }
  let score = cat * B ** 3;
  tb.forEach((v, i) => { score += v * B ** (2 - i); });
  return { score, cat, tb, cards };
}

function seqLabel(v) {
  if (v === 15) return 'A-K-Q';
  if (v === 14) return 'A-2-3';
  return `${shortRank(v)}-${shortRank(v - 1)}-${shortRank(v - 2)}`;
}

function nameOf(h) {
  const a = h.tb[0];
  switch (h.cat) {
    case 5: return `Trail of ${RANK_PLURAL[a]}`;
    case 4: return `Pure Sequence ${seqLabel(a)}`;
    case 3: return `Sequence ${seqLabel(a)}`;
    case 2: return `Color, ${RANK_NAME[a]} high`;
    case 1: return `Pair of ${RANK_PLURAL[a]}`;
    default: return `${RANK_NAME[a]} high`;
  }
}

const AK47_WILD = new Set(['A', 'K', '4', '7']);
const ALL_CARDS = [];
for (const rr of RANKS) for (const s of SUITS) ALL_CARDS.push(rr + s);

// Best hand when some cards are wild (AK47: every A, K, 4 and 7 is a joker).
function evalWild(cards, isWild) {
  const fixed = cards.filter((c) => !isWild(c));
  const nWild = cards.length - fixed.length;
  if (nWild === 0) return eval3(cards);
  if (nWild === 3) return { ...eval3(['As', 'Ah', 'Ad']), cards, jokers: 3 };
  // Two jokers always make a trail of the third card's rank.
  if (nWild === 2) { const r = fixed[0][0]; return { ...eval3([`${r}s`, `${r}h`, `${r}d`]), cards, jokers: 2 }; }
  let best = null;
  const rec = (acc, left) => {
    if (left === 0) {
      const h = eval3(acc);
      if (!best || h.score > best.score) best = h;
      return;
    }
    for (const c of ALL_CARDS) rec(acc.concat([c]), left - 1);
  };
  rec(fixed, nWild);
  return { ...best, cards, jokers: nWild };
}

// variant: 'teenpatti' | 'muflis' | 'ak47'. Returns a hand with `power` (higher always wins).
function evaluate(cards, variant) {
  let h;
  if (variant === 'ak47') h = evalWild(cards, (c) => AK47_WILD.has(c[0]));
  else h = eval3(cards);
  h.name = nameOf(h) + (h.jokers ? ' (with jokers)' : '');
  h.power = variant === 'muflis' ? -h.score : h.score;
  return h;
}

// Teen Patti Poker: best 3 of your 5 cards, where every card whose rank is in wildRanks is a joker.
function bestTeenPatti(cards, wildRanks) {
  let best = null;
  for (let a = 0; a < cards.length; a++) for (let b = a + 1; b < cards.length; b++) for (let c = b + 1; c < cards.length; c++) {
    const h = evalWild([cards[a], cards[b], cards[c]], (x) => wildRanks.has(rankOf(x)));
    if (!best || h.score > best.score) best = h;
  }
  best.name = nameOf(best) + (best.jokers ? ' (with jokers)' : '');
  best.power = best.score;
  return best;
}

// The turn card's rank and the ranks either side of it (A sits next to both K and 2).
function jokerRanks(card) {
  const r = rankOf(card);
  const up = r === 14 ? 2 : r + 1;
  const down = r === 2 ? 14 : r - 1;
  return new Set([down, r, up]);
}

module.exports = { eval3, evaluate, nameOf, CAT_NAME, AK47_WILD, bestTeenPatti, jokerRanks };
