import assert from 'node:assert/strict';
import test from 'node:test';
import { makeWords } from '../server/words.js';
import { DEFAULT_CONFIG, cleanConfig, rank, score } from '../shared/rules.js';

const words = ['one', 'two', 'three'];

test('correct words and their spaces count, five characters to a word', () => {
  // "one two " is 8 characters, "th" is 2 more: 10 characters in 60 seconds is 2 wpm.
  assert.equal(score(words, ['one', 'two', 'th'], 2, 60_000).wpm, 2);
});

test('a wrong word earns nothing but still shows in raw', () => {
  const s = score(words, ['onx', 'two', ''], 2, 60_000);
  assert.equal(s.wpm, 4 / 5);
  assert.equal(s.raw, 8 / 5);
});

test('the word in progress stops counting once it has a mistake', () => {
  assert.equal(score(words, ['on'], 0, 60_000).wpm, 2 / 5);
  assert.equal(score(words, ['ox'], 0, 60_000).wpm, 0);
});

test('the last word has no trailing space', () => {
  assert.equal(score(words, ['one', 'two', 'three'], 3, 60_000).wpm, 13 / 5);
});

test('ranking goes by wpm, then accuracy, then time', () => {
  const rows = [
    { id: 'a', wpm: 80, acc: 90, ms: 10 },
    { id: 'b', wpm: 90, acc: 80, ms: 10 },
    { id: 'c', wpm: 80, acc: 95, ms: 10 },
    { id: 'd', wpm: 80, acc: 90, ms: 5 },
  ];
  assert.deepEqual(rank(rows).map((r) => r.id), ['b', 'c', 'd', 'a']);
});

test('config ignores anything it does not recognise', () => {
  assert.deepEqual(cleanConfig({ mode: 'constructor', amount: 9e9, numbers: 'yes' }), DEFAULT_CONFIG);
  assert.deepEqual(cleanConfig(null), DEFAULT_CONFIG);
  assert.equal(cleanConfig({ mode: 'words' }).amount, 25);
});

test('word lists have the requested length and no blanks', () => {
  for (const flag of [true, false]) {
    const list = makeWords(300, { punctuation: flag, numbers: flag });
    assert.equal(list.length, 300);
    assert.ok(list.every((w) => /^\S+$/.test(w)));
  }
});
