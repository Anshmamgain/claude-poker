'use strict';
// Standard 5-card poker evaluation, best-of-7 for Hold'em, exactly-2-plus-3 for Omaha.
const { rankOf, suitOf, combinations, RANK_NAME, RANK_PLURAL } = require('./cards');

const CAT = ['High Card', 'Pair', 'Two Pair', 'Three of a Kind', 'Straight', 'Flush', 'Full House', 'Four of a Kind', 'Straight Flush'];
const B = 15;

function eval5(cards) {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const flush = cards.every((c) => suitOf(c) === suitOf(cards[0]));
  const uniq = [...new Set(ranks)];
  let straightHigh = 0;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (uniq[0] === 14 && uniq[1] === 5) straightHigh = 5; // wheel A-2-3-4-5
  }
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts)
    .map(([r, n]) => [Number(r), n])
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);

  let cat; let tb;
  if (straightHigh && flush) { cat = 8; tb = [straightHigh]; }
  else if (groups[0][1] === 4) { cat = 7; tb = [groups[0][0], groups[1][0]]; }
  else if (groups[0][1] === 3 && groups[1][1] === 2) { cat = 6; tb = [groups[0][0], groups[1][0]]; }
  else if (flush) { cat = 5; tb = ranks; }
  else if (straightHigh) { cat = 4; tb = [straightHigh]; }
  else if (groups[0][1] === 3) { cat = 3; tb = groups.map((g) => g[0]); }
  else if (groups[0][1] === 2 && groups[1][1] === 2) { cat = 2; tb = groups.map((g) => g[0]); }
  else if (groups[0][1] === 2) { cat = 1; tb = groups.map((g) => g[0]); }
  else { cat = 0; tb = ranks; }

  let score = cat * B ** 5;
  tb.forEach((r, i) => { score += r * B ** (4 - i); });
  return { score, cat, tb, cards };
}

function nameOf(h) {
  const [a, b] = h.tb;
  switch (h.cat) {
    case 8: return a === 14 ? 'Royal Flush' : `Straight Flush, ${RANK_NAME[a]} high`;
    case 7: return `Four ${RANK_PLURAL[a]}`;
    case 6: return `Full House, ${RANK_PLURAL[a]} over ${RANK_PLURAL[b]}`;
    case 5: return `Flush, ${RANK_NAME[a]} high`;
    case 4: return `Straight, ${RANK_NAME[a]} high`;
    case 3: return `Three ${RANK_PLURAL[a]}`;
    case 2: return `Two Pair, ${RANK_PLURAL[a]} and ${RANK_PLURAL[b]}`;
    case 1: return `Pair of ${RANK_PLURAL[a]}`;
    default: return `${RANK_NAME[a]} high`;
  }
}

function bestOf(fives) {
  let best = null;
  for (const f of fives) {
    const h = eval5(f);
    if (!best || h.score > best.score) best = h;
  }
  best.name = nameOf(best);
  return best;
}

function bestHoldem(hole, board) {
  const all = hole.concat(board);
  if (all.length < 5) return partial(all);
  return bestOf(combinations(all, 5));
}

function bestOmaha(hole, board) {
  if (board.length < 3) return partial(hole);
  const fives = [];
  for (const h of combinations(hole, 2)) for (const b of combinations(board, 3)) fives.push(h.concat(b));
  return bestOf(fives);
}

// Fewer than five cards (pre-flop): just pairs/trips/high card, for the "you have" label.
function partial(cards) {
  const ranks = cards.map(rankOf).sort((a, b) => b - a);
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  const groups = Object.entries(counts).map(([r, n]) => [Number(r), n]).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  let name;
  if (groups[0][1] >= 3) name = `Three ${RANK_PLURAL[groups[0][0]]}`;
  else if (groups[0][1] === 2 && groups[1] && groups[1][1] === 2) name = `Two Pair, ${RANK_PLURAL[groups[0][0]]} and ${RANK_PLURAL[groups[1][0]]}`;
  else if (groups[0][1] === 2) name = `Pair of ${RANK_PLURAL[groups[0][0]]}`;
  else name = `${RANK_NAME[ranks[0]]} high`;
  return { score: 0, cat: -1, tb: [], cards: [], name };
}

module.exports = { eval5, bestHoldem, bestOmaha, nameOf, CAT };
