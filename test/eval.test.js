'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { eval5, bestHoldem, bestOmaha } = require('../server/eval-poker');
const { evaluate } = require('../server/eval-teenpatti');

const s = (str) => str.split(' ');
const beats = (a, b) => assert.ok(eval5(s(a)).score > eval5(s(b)).score, `${a} should beat ${b}`);

test('poker hand order', () => {
  beats('As Ks Qs Js Ts', '9h 9d 9s 9c 2h');
  beats('9h 9d 9s 9c 2h', '8h 8d 8s Kc Kh');
  beats('8h 8d 8s Kc Kh', '2h 7h 9h Jh Kh');
  beats('2h 7h 9h Jh Kh', 'Th Jd Qs Kc Ah');
  beats('6h 5d 4s 3c 2h', 'Ah 2d 3s 4c 5h'); // six-high straight beats the wheel
  beats('Ah 2d 3s 4c 5h', 'Ah Ad As Kc Qh');
  beats('Kh Kd 5s 5c 2h', 'Kh Kd 4s 4c Ah');
  beats('Ah Ad 9s 8c 2h', 'Ah Ad 9s 7c 6h');
  beats('Ah Qd 9s 8c 2h', 'Ah Jd Ts 8c 7h');
  assert.strictEqual(eval5(s('Ah Kd 9s 8c 2h')).score, eval5(s('Ad Kh 9c 8s 2d')).score);
});

test('hold\'em and omaha best hand', () => {
  assert.strictEqual(bestHoldem(s('Ah Ad'), s('As Kc Kd 2h 3s')).name, 'Full House, Aces over Kings');
  // Omaha must use exactly two hole cards: four hearts on board + one heart in hand is not a flush.
  assert.notStrictEqual(bestOmaha(s('Ah Kc Qd Js'), s('2h 5h 8h 9h Tc')).name.startsWith('Flush'), true);
  assert.ok(bestOmaha(s('Ah Kh Qd Js'), s('2h 5h 8h 9c Tc')).name.startsWith('Flush'));
  assert.strictEqual(bestHoldem(s('7c 2d'), []).name, 'Seven high');
  assert.strictEqual(bestHoldem(s('Qc Qd'), []).name, 'Pair of Queens');
});

const tp = (str, v = 'teenpatti') => evaluate(s(str), v);
const tpBeats = (a, b, v) => assert.ok(tp(a, v).power > tp(b, v).power, `${a} should beat ${b} in ${v || 'teenpatti'}`);

test('teen patti order', () => {
  tpBeats('Ah Ad As', 'Kh Kd Ks');
  tpBeats('2h 2d 2s', 'Ah Kh Qh');
  tpBeats('Ah Kh Qh', 'Ah 2h 3h');
  tpBeats('Ah 2h 3h', 'Kh Qh Jh');
  tpBeats('4h 3h 2h', 'Ah Kd Qc'); // pure sequence beats sequence
  tpBeats('Ah Kd Qc', 'Ad 2c 3h');
  tpBeats('4c 3d 2h', 'Ah Kh 9h'); // sequence beats color
  tpBeats('5h 3h 2h', 'Ac Ad Ks'); // color beats pair
  tpBeats('Ac Ad 2s', 'Kc Kd As');
  tpBeats('2c 2d 3s', 'Ac Kd Js');
  tpBeats('Ac Kd Js', 'Ac Qd Js');
  assert.strictEqual(tp('Ah Kh Qh').name, 'Pure Sequence A-K-Q');
  assert.strictEqual(tp('Ad 2c 3h').name, 'Sequence A-2-3');
});

test('muflis reverses the order', () => {
  tpBeats('5c 3d 2h', 'Ac Ad As', 'muflis');
  tpBeats('5c 3d 2h', '6c 3d 2h', 'muflis');
  tpBeats('Kc Qd 9h', 'Kc Kd 2h', 'muflis');
});

test('AK47 jokers', () => {
  assert.strictEqual(tp('Ac Kd 7h', 'ak47').name, 'Trail of Aces (with jokers)');
  assert.strictEqual(tp('9c 4d 7h', 'ak47').name, 'Trail of Nines (with jokers)');
  assert.strictEqual(tp('9c Td 4h', 'ak47').name, 'Sequence J-10-9 (with jokers)');
  tpBeats('9c 9d 4h', '9c 8d 4h', 'ak47');
  // 4 is wild, so 9c Td + joker becomes a pure sequence at best (J-T-9 of mixed suits = sequence, or a pair of tens)
  assert.ok(tp('9c Tc 4h', 'ak47').name.startsWith('Pure Sequence'));
});
