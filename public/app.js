import { MAX_NAME, MAX_PLAYERS, MODES } from '/shared/rules.js';
import { speedChart } from './chart.js';
import { caret, copyText, h, local, moveCaret, session } from './dom.js';
import { connect } from './net.js';
import { createRace } from './race.js';

const app = document.getElementById('app');
const nav = document.getElementById('nav');
const status = document.getElementById('status');

const ERRORS = {
  'no-room': 'That room isn’t open. Check the code, or create a new room.',
  full: `That room is full. Rooms hold ${MAX_PLAYERS} people.`,
  busy: 'No free rooms right now. Try again in a few minutes.',
  name: 'Enter a name first.',
  token: 'Something went wrong joining. Reload the page and try again.',
};

const state = {
  name: local.get('name') ?? '',
  me: null, // my player id, once in a room
  lan: null, // this machine's network address, when playing from localhost
  room: null, // latest room snapshot from the server
  race: null, // the running race screen
  notice: '',
  code: '', // what was typed in the code field, kept so a typo can be corrected
  entering: null, // the create or join request that has not been answered yet
};

const codeInUrl = () => location.pathname.match(/^\/r\/([^/]+)/)?.[1].toUpperCase() ?? null;

// Identifies this tab to the server, so a refresh picks up where it left off.
function token() {
  let value = session.get('token');
  if (!value) {
    value = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    session.set('token', value);
  }
  return value;
}

// ---------- connection ----------

const net = connect({
  onOpen() {
    if (state.entering) return sendEntry();
    const code = state.room?.code ?? codeInUrl();
    if (code && state.name && session.get('room') === code) join(code);
  },
  onStatus(kind) {
    status.textContent = {
      lost: 'Connection lost. Reconnecting…',
      replaced: 'This room is open in another tab. Reload to play here.',
    }[kind] ?? '';
    status.hidden = !status.textContent;
  },
  onMessage(msg) {
    receive[msg.t]?.(msg);
  },
});

const receive = {
  joined(msg) {
    state.me = msg.you;
    state.lan = msg.lan;
    state.notice = '';
    state.code = '';
    state.entering = null;
    session.set('room', msg.code);
    if (codeInUrl() !== msg.code) history.pushState(null, '', `/r/${msg.code}`);
  },
  room(msg) {
    if (!state.me) return;
    const first = !state.room;
    state.room = msg;
    const mine = msg.players.find((p) => p.id === state.me);
    if (mine) document.documentElement.style.setProperty('--me', `var(--p${mine.color})`);
    if (msg.racing) return first ? undefined : renderNav();
    endRace();
    render();
  },
  race(msg) {
    if (state.race?.id === msg.id) return state.race.resend();
    endRace();
    state.race = createRace({ race: msg, me: state.me, now: net.now, send: net.send });
    renderNav();
    app.className = 'racing';
    app.replaceChildren(state.race.el);
    state.race.mounted();
  },
  tick(msg) {
    if (state.race?.id === msg.race) state.race.tick(msg);
  },
  error(msg) {
    leaveLocally();
    state.notice = ERRORS[msg.code] ?? 'Something went wrong. Try again.';
    if (msg.code === 'no-room') history.replaceState(null, '', '/');
    render();
  },
};

function endRace() {
  state.race?.destroy();
  state.race = null;
}

function leaveLocally() {
  endRace();
  Object.assign(state, { me: null, room: null, entering: null });
  session.set('room', null);
  document.documentElement.style.removeProperty('--me');
}

function leave() {
  net.send({ t: 'leave' });
  leaveLocally();
}

/** Asks for a room. Without a connection the request waits, and onOpen sends it. */
function enter(request) {
  state.entering = request;
  if (sendEntry() || !status.hidden) return;
  status.textContent = 'Connecting…';
  status.hidden = false;
}

const sendEntry = () => net.send({ ...state.entering, name: state.name, token: token() });
const join = (code) => enter({ t: 'join', code });

function saveName(value) {
  state.name = value.trim().slice(0, MAX_NAME);
  local.set('name', state.name);
  return state.name;
}

// ---------- drawing ----------

function render() {
  // Rebuilding the page would drop keyboard focus, so put it back on the same control.
  const key = document.activeElement?.dataset?.key;
  renderNav();
  app.className = state.room ? 'room' : 'home';
  app.replaceChildren(...(state.room ? roomScreen() : homeScreen()));
  if (key) app.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function renderNav() {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches;
  const next = dark ? 'light' : 'dark';
  nav.replaceChildren(
    ...(state.room ? [
      h('span', { class: 'mono' }, state.room.code),
      h('a', { href: '/', onclick: goHome }, 'Leave'),
    ] : []),
    h('button', {
      type: 'button',
      'aria-label': `Switch to ${next} theme`,
      onclick() {
        document.documentElement.dataset.theme = next;
        local.set('theme', next);
        renderNav();
        nav.lastChild.focus();
      },
    }, dark ? 'Light' : 'Dark'),
  );
}

function goHome(event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  if (state.room) leave();
  state.entering = null;
  state.notice = '';
  if (location.pathname !== '/') history.pushState(null, '', '/');
  render();
}

// ---------- home ----------

const DEMO = 'same words, same clock, may the fastest hands win';
let stopDemo = () => {};

/** A small race that runs by itself, showing what the game is. */
function demo() {
  const letters = [...DEMO].map((c) => h('span', {}, c));
  const runners = [
    { pace: 88, color: 0 }, { pace: 97, color: 1 }, { pace: 112, color: 2 },
  ].map((r) => ({ ...r, at: 0, due: 0, el: caret(r.color, r.color ? 'theirs' : 'mine') }));
  // Later elements draw on top, and the first runner is "you".
  const box = h('p', { class: 'demo' }, letters, runners.toReversed().map((r) => r.el));

  const place = (r) => moveCaret(r.el, letters[r.at] ?? letters.at(-1), r.at === letters.length);
  const paint = () => {
    letters.forEach((l, i) => l.classList.toggle('hit', i < runners[0].at));
    runners.forEach(place);
  };

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    [30, 24, 17].forEach((at, i) => { runners[i].at = at; });
    document.fonts.ready.then(paint);
    return box;
  }

  let restartAt = 0;
  const begin = (t) => runners.forEach((r) => {
    r.at = 0;
    r.pace = 85 + Math.random() * 35;
    r.due = t + 900 + Math.random() * 150;
  });
  begin(performance.now());
  const timer = setInterval(() => {
    const t = performance.now();
    if (runners.every((r) => r.at === letters.length)) {
      restartAt ||= t + 2200;
      if (t < restartAt) return;
      restartAt = 0;
      begin(t);
    }
    for (const r of runners) {
      if (t < r.due || r.at === letters.length) continue;
      r.at += 1;
      const pause = DEMO[r.at] === ' ' ? 1.7 : 1;
      r.due = t + r.pace * pause * (0.6 + Math.random() * 0.8);
    }
    paint();
  }, 30);
  stopDemo = () => clearInterval(timer);
  return box;
}

function homeScreen() {
  stopDemo();
  const invited = codeInUrl();
  const nameField = h('input', {
    id: 'name', class: 'name-field', maxlength: MAX_NAME, autocomplete: 'nickname',
    autocapitalize: 'off', spellcheck: 'false', placeholder: 'your name', 'data-key': 'name',
    oninput: (e) => saveName(e.target.value),
  });
  nameField.value = state.name;
  const error = h('p', { class: 'notice', role: 'alert' }, state.notice);

  const withName = (action) => (event) => {
    event.preventDefault();
    if (!saveName(nameField.value)) {
      error.textContent = ERRORS.name;
      nameField.focus();
      return;
    }
    action();
  };
  const create = withName(() => enter({ t: 'create' }));

  const codeField = h('input', {
    class: 'code-field', maxlength: 4, placeholder: 'code', autocomplete: 'off', autocapitalize: 'characters',
    spellcheck: 'false', 'aria-label': 'Room code', 'data-key': 'code',
    oninput: (e) => { state.code = e.target.value; },
  });
  codeField.value = state.code;
  const joinTyped = withName(() => {
    const code = codeField.value.trim().toUpperCase();
    if (code.length === 4) return join(code);
    error.textContent = 'Room codes are 4 letters.';
    codeField.focus();
  });

  if (!state.name) requestAnimationFrame(() => nameField.focus());

  return [
    demo(),
    h('form', { class: 'name-form', onsubmit: invited ? withName(() => join(invited)) : create },
      h('label', { for: 'name' }, 'Your name'),
      nameField,
      h('button', { class: 'primary', type: 'submit' }, invited ? `Join room ${invited}` : 'Create a room')),
    invited
      ? h('p', { class: 'aside' }, h('button', { type: 'button', class: 'link', onclick: create }, 'Create your own room instead'))
      : h('form', { class: 'aside', onsubmit: joinTyped },
        h('span', {}, 'Have a code?'), codeField, h('button', { type: 'submit', class: 'link' }, 'Join')),
    error,
  ];
}

// ---------- room ----------

const describe = ({ mode, amount, punctuation, numbers }) => [
  mode === 'time' ? `${amount} seconds` : `${amount} words`,
  punctuation && 'punctuation',
  numbers && 'numbers',
].filter(Boolean).join(', ');

function settings(isHost) {
  const { config } = state.room;
  if (!isHost) return h('p', { class: 'settings summary' }, describe(config));

  const option = (label, pressed, change, title) => h('button', {
    type: 'button', 'aria-pressed': String(pressed), 'aria-label': title, 'data-key': `set-${title ?? label}`,
    onclick: () => net.send({ t: 'config', config: change }),
  }, label);
  const group = (label, ...items) => h('div', { role: 'group', 'aria-label': label }, items);

  return h('div', { class: 'settings' },
    group('Race by',
      option('Time', config.mode === 'time', { mode: 'time', amount: 30 }),
      option('Words', config.mode === 'words', { mode: 'words', amount: 25 })),
    group('Length', MODES[config.mode].map((n) =>
      option(String(n), n === config.amount, { amount: n }, `${n} ${config.mode === 'time' ? 'seconds' : 'words'}`))),
    group('Text',
      option('Punctuation', config.punctuation, { punctuation: !config.punctuation }),
      option('Numbers', config.numbers, { numbers: !config.numbers })));
}

function invite() {
  const { hostname, protocol, host } = location;
  const onLocalhost = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  const address = onLocalhost && state.lan ? state.lan : host;
  const link = `${protocol}//${address}/r/${state.room.code}`;
  const button = h('button', { type: 'button', class: 'quiet', 'data-key': 'copy' }, 'Copy invite link');
  let reset;
  button.addEventListener('click', async () => {
    button.textContent = (await copyText(link)) ? 'Copied' : 'Copy the link below';
    clearTimeout(reset);
    reset = setTimeout(() => { button.textContent = 'Copy invite link'; }, 1600);
  });
  return h('div', { class: 'invite' },
    button,
    h('p', {}, link, onLocalhost && h('span', {}, 'Works for anyone on your network.')));
}

function playerRow(p) {
  const tags = [
    p.id === state.me && 'you',
    p.id === state.room.hostId && 'host',
    !p.online && 'offline',
    state.room.result && !state.room.result.rows.some((r) => r.id === p.id) && 'in the next race',
  ].filter(Boolean).join(', ');
  return h('li', { class: p.online ? '' : 'offline' },
    caret(p.color),
    h('span', { class: 'mono' }, p.name),
    h('span', { class: 'tags' }, tags),
    p.wins > 0 && h('span', { class: 'wins' }, `${p.wins} ${p.wins === 1 ? 'win' : 'wins'}`));
}

function results() {
  const { result, players } = state.room;
  const { rows, config } = result;
  const [first, second] = rows;
  const winsOf = (id) => players.find((p) => p.id === id)?.wins;
  const byWords = config.mode === 'words';

  let title = `${Math.round(first.wpm)} wpm`;
  let detail = describe(config);
  if (second && first.wpm > 0) {
    title = first.id === state.me ? 'You win' : `${first.name} wins`;
    const gap = first.wpm - second.wpm;
    const margin = gap >= 1 ? `by ${Math.round(gap)} wpm` : gap > 0 ? 'by less than 1 wpm' : 'on accuracy';
    detail = `${margin} over ${second.id === state.me ? 'you' : second.name}. ${detail}.`;
  } else if (second) title = 'Nobody typed';

  const cell = (value, unit) => h('td', {}, value, unit && h('small', {}, unit));
  return h('section', { class: 'results' },
    h('h1', { class: 'mono' }, caret(first.color), title),
    h('p', { class: 'detail' }, detail),
    h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, 'Player'), h('th', { scope: 'col' }, 'wpm'), h('th', { scope: 'col' }, 'Accuracy'),
        h('th', { scope: 'col' }, 'Raw'), byWords && h('th', { scope: 'col' }, 'Time'),
        second && h('th', { scope: 'col' }, 'Wins'))),
      h('tbody', {}, rows.map((r) => h('tr', { class: r.id === state.me ? 'me' : '' },
        h('th', { scope: 'row' }, caret(r.color), h('span', { class: 'mono' }, r.name)),
        h('td', { class: 'big' }, String(Math.round(r.wpm))),
        cell(String(Math.round(r.acc)), '%'),
        cell(String(Math.round(r.raw))),
        byWords && (r.finished ? cell((r.ms / 1000).toFixed(1), ' s') : cell('Not finished')),
        second && cell(String(winsOf(r.id) ?? ''))))))));
}

function roomScreen() {
  stopDemo();
  const { players, hostId, result } = state.room;
  const isHost = hostId === state.me;
  const host = players.find((p) => p.id === hostId);
  const alone = players.length === 1;

  const start = h('button', {
    type: 'button', class: 'primary', 'data-key': 'start', onclick: () => net.send({ t: 'start' }),
  }, result ? 'Race again' : alone ? 'Practice alone' : 'Start race');

  // After a race people are still mid-word, so hold off before Enter or space can trigger this.
  if (isHost && result) {
    setTimeout(() => {
      if (start.isConnected && document.activeElement === document.body) start.focus({ preventScroll: true });
    }, 1200);
  }

  const seen = new Set(result?.rows.map((r) => r.id));
  const listed = result ? players.filter((p) => !seen.has(p.id) || !p.online) : players;

  return [
    result && results(),
    !result && h('h1', { class: 'code mono' }, state.room.code),
    !result && invite(),
    listed.length > 0 && h('ul', { class: 'players', 'aria-label': 'Players' }, listed.map(playerRow)),
    h('div', { class: 'controls' },
      settings(isHost),
      isHost ? start : h('p', { class: 'waiting' }, `Waiting for ${host?.name ?? 'the host'} to start`)),
    result && speedChart(result.rows),
    result && invite(),
  ].filter(Boolean);
}

// ---------- start ----------

document.querySelector('.brand').addEventListener('click', goHome);
addEventListener('popstate', () => {
  if (!state.room) state.entering = null;
  else if (codeInUrl() !== state.room.code) leave();
  render();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderNav);
render();
