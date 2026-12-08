import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { WORDS_CENTER, WORDS_PREMIUMS, wordsBag, wordsLobby, wordsMove, wordsScore, wordsStart, type WordsActivity, type WordsHidden } from '@sisoda/shared';

const dictionary = new Set(readFileSync(new URL('../data/turkish-words.txt', import.meta.url), 'utf8').split('\n'));
const isWord = (w: string) => dictionary.has(w);
const at = (row: number, col: number) => row * 15 + col;
const across = (row: number, col: number, word: string, blanks: number[] = []) =>
  [...word].map((letter, i) => ({ index: at(row, col + i), letter, blank: blanks.includes(i) }));

test('the bag, the premiums and the dictionary', () => {
  assert.equal(wordsBag().length, 101);
  assert.equal(WORDS_PREMIUMS[WORDS_CENTER], undefined);
  // The layout is symmetric both ways.
  for (const [index, kind] of Object.entries(WORDS_PREMIUMS)) {
    const r = Math.floor(Number(index) / 15);
    const c = Number(index) % 15;
    assert.equal(WORDS_PREMIUMS[at(14 - r, c)], kind);
    assert.equal(WORDS_PREMIUMS[at(c, r)], kind);
  }
  for (const word of ['ev', 'kitap', 'ağaç', 'ışık', 'gelmek']) assert.ok(isWord(word), word);
  assert.ok(!isWord('qwz'));
});

test('placements must sit in one line without gaps, cross the centre first and touch the board later', () => {
  const empty = Array<string>(225).fill('');
  assert.equal(wordsScore(empty, [], across(0, 0, 'EV')), 'CENTER');
  assert.equal(wordsScore(empty, [], [{ index: WORDS_CENTER, letter: 'E', blank: false }]), 'LINE');
  assert.equal(wordsScore(empty, [], [...across(7, 7, 'E'), { index: at(8, 8), letter: 'V', blank: false }]), 'LINE');
  assert.equal(wordsScore(empty, [], [...across(7, 7, 'E'), ...across(7, 9, 'V')]), 'GAP');
  const first = wordsScore(empty, [], across(7, 6, 'KİTAP'));
  assert.ok(typeof first !== 'string');
  assert.deepEqual(first.words.map((w) => w.word), ['KİTAP']);

  const board = [...empty];
  across(7, 6, 'KİTAP').forEach((t) => (board[t.index] = t.letter));
  assert.equal(wordsScore(board, [], across(0, 0, 'EV')), 'DETACHED');
  // One E under the K forms KE downwards; the word along its own row is a single letter and doesn't count.
  const hooked = wordsScore(board, [], [{ index: at(8, 6), letter: 'E', blank: false }]);
  assert.ok(typeof hooked !== 'string');
  assert.deepEqual(hooked.words.map((w) => w.word), ['KE']);
});

test('blank tiles score nothing and premiums count only under new tiles', () => {
  const empty = Array<string>(225).fill('');
  const scored = wordsScore(empty, [], across(7, 7, 'EV', [1]));
  assert.ok(typeof scored !== 'string');
  assert.equal(scored.points, 1 * (WORDS_PREMIUMS[WORDS_CENTER] ? 2 : 1));
});

function playing(): { activity: WordsActivity; hidden: WordsHidden } {
  const lobby: WordsActivity = { kind: 'words', channelId: 'c', startedBy: 'a', players: ['a', 'b', null, null], score: [0, 0, 0, 0], round: 1, ...wordsLobby() };
  return wordsStart(lobby, Math.random)!;
}

test('a turn: words are checked, racks refill, and six scoreless turns end the game', () => {
  let { activity, hidden } = playing();
  assert.deepEqual(activity.inGame, [true, true, false, false]);
  hidden.racks[0] = ['K', 'İ', 'T', 'A', 'P', 'E', 'V'];
  const bagBefore = hidden.bag.length;
  const wrong = wordsMove(activity, hidden, { do: 'place', tiles: across(7, 6, 'KTİAP') }, isWord, Math.random);
  assert.deepEqual(wrong, { invalid: ['KTİAP'] });
  assert.equal(wordsMove(activity, hidden, { do: 'place', tiles: across(7, 6, 'KİTAPS') }, isWord, Math.random), 'INVALID_MOVE');
  const ok = wordsMove(activity, hidden, { do: 'place', tiles: across(7, 6, 'KİTAP') }, isWord, Math.random);
  assert.ok(typeof ok !== 'string' && !('invalid' in ok));
  ({ activity, hidden } = ok);
  assert.equal(activity.turn, 1);
  assert.equal(hidden.racks[0]!.length, 7);
  assert.equal(hidden.bag.length, bagBefore - 5);
  assert.ok(activity.points[0]! > 0);
  // Tiles left at the end count against their holder; fixed racks keep the result certain.
  hidden.racks = [['A'], ['J'], [], []];
  for (let i = 0; i < 6; i++) {
    const next = wordsMove(activity, hidden, { do: 'pass' }, isWord, Math.random);
    assert.ok(typeof next !== 'string' && !('invalid' in next));
    ({ activity, hidden } = next);
  }
  assert.equal(activity.phase, 'over');
  assert.deepEqual(activity.result?.winners, [0]);
  assert.deepEqual(activity.score, [1, 0, 0, 0]);
});

test('going out with an empty bag ends the game and takes the others’ tiles', () => {
  const { activity, hidden } = playing();
  hidden.bag = [];
  hidden.racks = [['E', 'V'], ['J', 'Ğ'], [], []];
  const done = wordsMove({ ...activity, bag: 0 }, hidden, { do: 'place', tiles: across(7, 7, 'EV') }, isWord, Math.random);
  assert.ok(typeof done !== 'string' && !('invalid' in done));
  assert.equal(done.activity.phase, 'over');
  // J (10) and Ğ (8) leave the second player's score and go to the first.
  assert.equal(done.activity.points[1], -18);
  assert.ok(done.activity.points[0]! >= 18);
});
