// Rules shared by the server and the browser, so both sides score a race the same way.

export const MODES = {
  time: [15, 30, 60],
  words: [10, 25, 50, 100],
};

export const DEFAULT_CONFIG = { mode: 'time', amount: 30, punctuation: false, numbers: false };

export const MAX_PLAYERS = 6;
export const MAX_NAME = 16;
export const MAX_EXTRA = 8; // letters you can type past the end of a word
export const COUNTDOWN_MS = 3000;

/** Returns a safe config, falling back to `base` for anything invalid. */
export function cleanConfig(input, base = DEFAULT_CONFIG) {
  const src = input && typeof input === 'object' ? input : {};
  const mode = Object.hasOwn(MODES, src.mode) ? src.mode : base.mode;
  let amount = MODES[mode].includes(src.amount) ? src.amount : base.amount;
  if (!MODES[mode].includes(amount)) amount = MODES[mode][1];
  return {
    mode,
    amount,
    punctuation: typeof src.punctuation === 'boolean' ? src.punctuation : base.punctuation,
    numbers: typeof src.numbers === 'boolean' ? src.numbers : base.numbers,
  };
}

/**
 * Only correct words count, plus the space after each one. The word in progress
 * counts while everything typed so far is right.
 *
 * `typed[i]` is what was typed for word i; `at` is the index of the current word.
 */
export function score(words, typed, at, elapsedMs) {
  let correct = 0;
  let raw = 0;
  for (let i = 0; i < Math.min(at, words.length); i++) {
    const t = typed[i] ?? '';
    const space = i < words.length - 1 ? 1 : 0;
    raw += t.length + space;
    if (t === words[i]) correct += t.length + space;
  }
  if (at < words.length) {
    const t = typed[at] ?? '';
    raw += t.length;
    if (words[at].startsWith(t)) correct += t.length;
  }
  const minutes = Math.max(elapsedMs, 1) / 60000;
  return { wpm: correct / 5 / minutes, raw: raw / 5 / minutes };
}

/** Highest wpm wins; accuracy, then finishing time, break ties. */
export function rank(rows) {
  const key = (n) => Math.round(n * 10);
  return [...rows].sort(
    (a, b) => key(b.wpm) - key(a.wpm) || key(b.acc) - key(a.acc) || a.ms - b.ms,
  );
}
