import { MAX_EXTRA } from '/shared/rules.js';
import { caret, h, moveCaret } from './dom.js';

const FLUSH_MS = 80;
const PAD = ' '; // a leading space in the hidden field, so backspace on an empty word is noticed

const straighten = (text) =>
  text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u00a0/g, ' ');

/**
 * The race screen: the shared text, everyone's caret in it, and a track per player.
 * `race.mine` is absent for someone who joined midway; they watch.
 */
export function createRace({ race, me, now, send }) {
  const { words, startAt, config } = race;
  const timed = config.mode === 'time';
  const racing = race.racers.some((r) => r.id === me);
  const touchOnly = matchMedia('(hover: none) and (pointer: coarse)').matches;
  let endAt = race.endAt;

  // What I have typed. `at` is the index of the word I am on.
  const typed = (race.mine?.typed ?? []).map((t) => t ?? '');
  let at = race.mine?.at ?? 0;
  let ok = race.mine?.ok ?? 0;
  let bad = race.mine?.bad ?? 0;
  let finishedMs = null;
  let finalSent = false;
  let lastKeyAt = 0;
  const dirty = new Set();
  let needsFlush = false;

  const standing = new Map(race.racers.map((r) => [r.id, { ...r, at: 0, ch: 0, wpm: 0, done: false }]));
  const wordStart = [];
  words.reduce((sum, w, i) => ((wordStart[i] = sum), sum + w.length + 1), 0);
  const totalChars = wordStart.at(-1) + words.at(-1).length;

  // ---------- elements ----------

  const wordEls = words.map((w) => h('span', { class: 'word' }, [...w].map((c) => h('span', {}, c))));
  const mine = racing && caret(standing.get(me).color, 'mine');
  const others = new Map(
    race.racers.filter((r) => r.id !== me).map((r) => [r.id, caret(r.color, 'theirs')]),
  );
  const page = h('div', { class: 'page', 'aria-hidden': 'true' }, wordEls, [...others.values()], mine);
  const input = h('input', {
    class: 'keys', type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off',
    spellcheck: 'false', 'aria-label': 'Type the words here', 'data-gramm': 'false',
  });
  const clock = h('span');
  const speed = h('span', { class: 'speed' }); // racing alone, there is no track to show it on
  const nudge = h('p', { class: 'nudge' },
    touchOnly ? 'Tap here to keep typing' : 'Click here or press any key to keep typing');
  const hint = h('p', { class: 'hint', role: 'status' });
  const spoken = h('p', { class: 'sr-only' }, racing ? words.slice(0, 60).join(' ') : '');

  const tracks = new Map();
  const trackList = h('ul', { class: 'tracks', 'aria-label': 'Players' }, race.racers.map((r) => {
    const marker = h('span', { class: 'run' }, caret(r.color));
    const wpm = h('span', { class: 'wpm' });
    tracks.set(r.id, { marker, wpm });
    return h('li', { color: r.color },
      h('span', { class: 'name' }, r.name), h('span', { class: 'lane' }, marker), wpm);
  }));
  const textBox = h('div', { class: 'text' }, page, racing && input, racing && nudge);
  const el = h('section', { class: 'race' },
    race.racers.length > 1 && trackList, h('p', { class: 'clock' }, clock, speed), textBox, spoken, hint);

  // ---------- drawing ----------

  function drawWord(i) {
    const word = words[i];
    const text = typed[i] ?? '';
    const box = wordEls[i];
    while (box.children.length > Math.max(word.length, text.length)) box.lastChild.remove();
    while (box.children.length < text.length) box.append(h('span', { class: 'extra' }));
    [...box.children].forEach((span, j) => {
      if (j >= word.length) {
        span.textContent = text[j];
        return;
      }
      span.className = j < text.length ? (text[j] === word[j] ? 'hit' : 'miss') : '';
    });
    box.classList.toggle('wrong', i < at && text !== word);
  }

  function place(mark, wordIndex, charIndex) {
    const box = wordEls[Math.min(wordIndex, words.length - 1)];
    const j = wordIndex >= words.length ? box.children.length : charIndex;
    const after = j >= box.children.length;
    moveCaret(mark, after ? box.lastChild : box.children[j], after);
  }

  function leader() {
    return [...standing.values()].reduce((a, b) => (position(b) > position(a) ? b : a));
  }

  function draw() {
    if (mine) place(mine, at, (typed[at] ?? '').length);
    for (const [id, mark] of others) {
      const r = standing.get(id);
      place(mark, r.at, Math.min(r.ch, words[r.at]?.length ?? 0));
    }
    // Keep the active line second of the three visible ones.
    const focus = racing && finishedMs == null ? at : leader().at;
    const top = wordEls[Math.min(focus, words.length - 1)].offsetTop;
    const line = wordEls[0].offsetHeight;
    page.style.transform = `translateY(${-Math.max(0, top - line)}px)`;
  }

  function position(r) {
    return r.at >= words.length ? totalChars : wordStart[r.at] + Math.min(r.ch, words[r.at].length);
  }

  function drawTracks() {
    const elapsed = Math.max(1, now() - startAt);
    const lead = Math.max(1, ...[...standing.values()].map(position));
    // Timed races have no finish line, so the leader's lane fills with the clock
    // and everyone else sits in proportion to them.
    const full = timed ? lead / Math.min(1, elapsed / (endAt - startAt)) : totalChars;
    for (const [id, r] of standing) {
      const { marker, wpm } = tracks.get(id);
      marker.style.transform = `translateX(${Math.min(100, (position(r) / full) * 100)}cqw)`;
      wpm.textContent = r.wpm ? String(r.wpm) : '';
      wpm.classList.toggle('done', r.done);
      if (standing.size === 1) speed.textContent = r.wpm ? `${r.wpm} wpm` : '';
    }
  }

  // ---------- typing ----------

  const live = () => racing && finishedMs == null && now() >= startAt && now() < endAt;

  function setWord(text) {
    const word = words[at];
    const before = typed[at] ?? '';
    const next = text.slice(0, word.length + MAX_EXTRA);
    if (next === before) return;
    let same = 0;
    while (same < before.length && before[same] === next[same]) same++;
    for (let j = same; j < next.length; j++) {
      if (next[j] === word[j]) ok++;
      else bad++;
    }
    typed[at] = next;
    touch(at);
    if (at === words.length - 1 && next === word) advance();
  }

  function advance() {
    if (!typed[at]) return;
    const last = at === words.length - 1;
    if (!last) typed[at] === words[at] ? ok++ : bad++;
    at++;
    touch(at - 1);
    if (last) {
      finishedMs = Math.round(now() - startAt);
      flush();
      input.blur();
    }
  }

  function goBack(wholeWord) {
    // A correct word is locked in. Only mistakes can be reopened.
    if (at === 0 || typed[at - 1] === words[at - 1]) return;
    at--;
    if (wholeWord) typed[at] = '';
    touch(at);
  }

  function touch(i) {
    dirty.add(i);
    needsFlush = true;
    lastKeyAt = Date.now();
    drawWord(i);
  }

  function syncField() {
    const want = PAD + (typed[at] ?? '');
    if (input.value !== want) input.value = want;
    input.setSelectionRange(want.length, want.length);
  }

  function onInput(event) {
    if (live()) {
      const value = straighten(input.value);
      const current = typed[at] ?? '';
      if (value === '') {
        if (current) setWord('');
        else goBack(/Word|Line/.test(event.inputType ?? ''));
      } else {
        const text = value.startsWith(PAD) ? value.slice(1) : value;
        text.split(' ').forEach((part, i) => {
          if (i > 0) advance();
          if (finishedMs == null && (i === 0 || part)) setWord(part);
        });
      }
      draw();
    }
    syncField();
  }

  function flush() {
    if (!racing) return;
    needsFlush = false;
    send({
      t: 'type', race: race.id, at, ok, bad,
      w: [...dirty].map((i) => [i, typed[i] ?? '']),
      ms: finishedMs ?? undefined,
      final: finalSent || undefined,
    });
    dirty.clear();
  }

  input.addEventListener('input', onInput);
  input.addEventListener('beforeinput', (e) => {
    if (/^insertFrom(Paste|Drop)/.test(e.inputType)) e.preventDefault();
  });
  input.addEventListener('keydown', (e) => {
    if (/^(Arrow|Home|End|Page|Enter)/.test(e.key)) e.preventDefault();
  });
  input.addEventListener('focus', () => { textBox.classList.remove('away'); syncField(); });
  input.addEventListener('blur', () => { if (finishedMs == null) textBox.classList.add('away'); });
  input.addEventListener('click', () => {
    // A touch keyboard only opens from a tap, even if the field already has focus.
    if (touchOnly && !lastKeyAt) { input.blur(); input.focus(); }
    syncField();
  });

  const refocus = (e) => {
    if (!racing || finishedMs != null || document.activeElement === input) return;
    if (e.metaKey || e.ctrlKey || e.altKey || /^(Tab|Shift|Escape)$/.test(e.key)) return;
    if (document.activeElement?.closest('a, button') && /^(Enter| )$/.test(e.key)) return;
    input.focus();
  };

  // ---------- clock ----------

  function hintText() {
    if (!racing) return 'Race in progress. You’re in the next one.';
    const finished = [...standing.values()].filter((r) => r.done);
    if (now() < startAt) return touchOnly && !lastKeyAt ? 'Tap the words to open your keyboard.' : '';
    if (!timed && finished.length) {
      const left = Math.max(0, Math.ceil((endAt - now()) / 1000));
      if (finishedMs != null) {
        const others = [...standing.values()].filter((r) => !r.done && r.id !== me).map((r) => r.name);
        return others.length ? `Finished. Waiting for ${others.join(', ')}, ${left} s left.` : '';
      }
      return `${finished[0].name} finished. ${left} s left.`;
    }
    return '';
  }

  function step() {
    const untilStart = startAt - now();
    el.classList.toggle('ready', untilStart > 0);
    if (untilStart > 0) clock.textContent = String(Math.min(3, Math.ceil(untilStart / 1000)));
    else if (timed) clock.textContent = String(Math.max(0, Math.ceil((endAt - now()) / 1000)));
    else clock.textContent = `${Math.min(racing ? at : leader().at, words.length)}/${words.length}`;

    const text = hintText();
    if (hint.textContent !== text) hint.textContent = text;
    mine?.classList.toggle('blink', Date.now() - lastKeyAt > 700);

    if (racing && !finalSent && now() >= endAt) {
      finalSent = true;
      flush();
      input.blur();
      textBox.classList.remove('away');
    } else if (needsFlush && finishedMs == null) {
      flush();
    }
  }

  const timer = setInterval(step, FLUSH_MS);
  const resize = new ResizeObserver(draw);
  document.addEventListener('keydown', refocus);

  return {
    id: race.id,
    el,
    /** Call once the element is in the document, since carets are placed by measuring letters. */
    mounted() {
      typed.forEach((_, i) => drawWord(i));
      if (race.mine?.done) finishedMs = 0;
      resize.observe(textBox);
      document.fonts?.ready.then(draw);
      if (racing && finishedMs == null) input.focus({ preventScroll: true });
      drawTracks();
      step();
    },
    tick(msg) {
      endAt = msg.endAt;
      for (const [id, wordAt, ch, wpm, done] of msg.p) {
        const r = standing.get(id);
        if (r) Object.assign(r, { at: wordAt, ch, wpm, done: Boolean(done) });
      }
      draw();
      drawTracks();
    },
    /** After a dropped connection, send everything again in case some of it was lost. */
    resend() {
      typed.forEach((_, i) => dirty.add(i));
      flush();
    },
    destroy() {
      clearInterval(timer);
      resize.disconnect();
      document.removeEventListener('keydown', refocus);
    },
  };
}
