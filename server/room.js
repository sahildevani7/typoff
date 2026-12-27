import { randomBytes } from 'node:crypto';
import {
  COUNTDOWN_MS, DEFAULT_CONFIG, MAX_EXTRA, MAX_PLAYERS, cleanConfig, rank, score,
} from '../shared/rules.js';
import { makeWords } from './words.js';

const TICK_MS = 100;
const FINAL_GRACE_MS = 700; // time for the last keystrokes to arrive once the clock runs out
const AWAY_MS = 10_000; // offline this long: stop waiting for them, pass host on
const REMOVE_MS = 60_000; // offline this long: drop them from the room
const SLOWEST_WPM = 8; // sets the hard limit on word-count races
const FASTEST_WPM = 400; // beyond the quickest typists, so anything above this was not typed
const HEAD_START_MS = 500; // forgives clocks that disagree a little, and phones that enter whole words

const isCount = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;

export class Room {
  constructor(code, { onEmpty = () => {} } = {}) {
    this.code = code;
    this.onEmpty = onEmpty;
    this.players = new Map(); // id -> player, in join order
    this.hostId = null;
    this.config = { ...DEFAULT_CONFIG };
    this.race = null;
    this.result = null;
  }

  // ---------- people ----------

  /** Adds a player, or reattaches one whose token we already know. Null when full. */
  join({ token, name, send, close }) {
    const known = [...this.players.values()].find((p) => p.token === token);
    if (known) {
      known.close?.('replaced');
      known.timers.forEach(clearTimeout);
      Object.assign(known, { name, send, close, timers: [], online: true, away: false });
      return known;
    }
    if (this.players.size >= MAX_PLAYERS) return null;

    const player = {
      id: randomBytes(4).toString('hex'),
      token, name, send, close,
      color: this.freeColor(),
      wins: 0,
      online: true,
      away: false,
      timers: [],
    };
    this.players.set(player.id, player);
    this.hostId ??= player.id;
    return player;
  }

  freeColor() {
    const taken = new Set([...this.players.values()].map((p) => p.color));
    const onChart = new Set(this.result?.rows.map((r) => r.color));
    const free = [...Array(MAX_PLAYERS).keys()].filter((c) => !taken.has(c));
    return free.find((c) => !onChart.has(c)) ?? free[0];
  }

  /** Everything a client needs after connecting, including a race already under way. */
  welcome(player) {
    this.sendState();
    if (!this.race) return;
    const { id, words, startAt, endAt, config, racers } = this.race;
    const me = racers.get(player.id);
    player.send({
      t: 'race', id, words, startAt, endAt, config,
      racers: this.racerList(),
      mine: me && { typed: me.typed, at: me.at, ok: me.ok, bad: me.bad, done: me.done },
    });
    player.send(this.tickMessage());
  }

  disconnect(player) {
    player.online = false;
    player.send = () => {};
    player.close = null;
    player.timers = [
      setTimeout(() => {
        player.away = true;
        this.passHost();
        this.sendState();
        this.finishIfSettled();
      }, AWAY_MS),
      setTimeout(() => this.remove(player), REMOVE_MS),
    ];
    player.timers.forEach((timer) => timer.unref()); // never hold up a shutdown
    this.sendState();
  }

  remove(player) {
    player.timers.forEach(clearTimeout);
    if (!this.players.delete(player.id)) return;
    if (this.players.size === 0) {
      this.stopRace();
      this.onEmpty(this);
      return;
    }
    this.passHost();
    this.sendState();
    this.finishIfSettled();
  }

  passHost() {
    const host = this.players.get(this.hostId);
    if (host && !host.away) return;
    const next = [...this.players.values()].find((p) => p.online);
    if (next) this.hostId = next.id;
    else if (!host) this.hostId = this.players.keys().next().value;
  }

  // ---------- lobby ----------

  configure(player, config) {
    if (player.id !== this.hostId || this.race) return;
    this.config = cleanConfig(config, this.config);
    this.sendState();
  }

  start(player) {
    if (player.id !== this.hostId || this.race) return;
    const { mode, amount } = this.config;
    const count = mode === 'words' ? amount : amount * 5; // enough for 300 wpm
    const startAt = Date.now() + COUNTDOWN_MS;
    const limit = mode === 'time' ? amount * 1000 : (amount / SLOWEST_WPM) * 60_000;

    const racers = new Map();
    for (const p of this.players.values()) {
      if (!p.online) continue;
      racers.set(p.id, {
        id: p.id, name: p.name, color: p.color,
        typed: [], at: 0, ok: 0, bad: 0,
        done: false, final: false, ms: null, history: [],
      });
    }

    this.result = null;
    this.race = {
      id: randomBytes(4).toString('hex'),
      config: { ...this.config },
      words: makeWords(count, this.config),
      startAt,
      endAt: startAt + limit,
      racers,
      sampled: 0,
      changed: true,
    };
    this.sendState();
    for (const p of this.players.values()) this.sendRace(p);
    this.race.timer = setInterval(() => this.tick(), TICK_MS).unref();
  }

  sendRace(player) {
    const { id, words, startAt, endAt, config } = this.race;
    player.send({ t: 'race', id, words, startAt, endAt, config, racers: this.racerList() });
  }

  racerList() {
    return [...this.race.racers.values()].map(({ id, name, color }) => ({ id, name, color }));
  }

  // ---------- race ----------

  type(player, msg) {
    const race = this.race;
    const racer = race?.racers.get(player.id);
    if (!racer || racer.done || racer.final || msg.race !== race.id) return;
    const elapsed = Date.now() - race.startAt;
    if (elapsed < -200) return;

    if (msg.final === true) racer.final = true;
    this.progress(race, racer, msg, elapsed);
    this.finishIfSettled();
  }

  /** Takes in what a racer has typed so far, or none of it if nobody could have typed it by now. */
  progress(race, racer, msg, elapsed) {
    const { words } = race;
    const typed = [...racer.typed];
    if (Array.isArray(msg.w)) {
      for (const entry of msg.w.slice(0, words.length)) {
        const [i, text] = Array.isArray(entry) ? entry : [];
        if (!isCount(i, words.length - 1) || typeof text !== 'string') continue;
        typed[i] = text.slice(0, words[i].length + MAX_EXTRA);
      }
    }
    const at = isCount(msg.at, words.length) ? msg.at : racer.at;
    const ok = isCount(msg.ok, 1e5) ? msg.ok : racer.ok;
    const bad = isCount(msg.bad, 1e5) ? msg.bad : racer.bad;

    const keys = Math.max(ok + bad, score(words, typed, at, 60_000).raw * 5);
    const quickest = (keys / 5 / FASTEST_WPM) * 60_000;
    if (quickest > elapsed + HEAD_START_MS) return;
    Object.assign(racer, { typed, at, ok, bad });
    race.changed = true;

    if (racer.at === words.length) {
      const claimed = Number.isFinite(msg.ms) ? msg.ms : elapsed;
      racer.ms = Math.ceil(Math.max(1, quickest, Math.min(elapsed, Math.max(claimed, elapsed - 1000))));
      racer.done = true;
      if (race.config.mode === 'words') this.closeSoon(racer.ms);
    }
  }

  /** Once someone finishes, everyone else gets as long again (at least 10 more seconds). */
  closeSoon(ms) {
    const race = this.race;
    race.endAt = Math.min(race.endAt, race.startAt + Math.max(ms * 2, ms + 10_000));
  }

  tick() {
    const race = this.race;
    const elapsed = Date.now() - race.startAt;
    const second = Math.floor(elapsed / 1000);
    if (second > race.sampled) {
      race.sampled = second;
      for (const r of race.racers.values()) {
        if (!r.done) r.history.push([second, this.wpm(r, second * 1000)]);
      }
      race.changed = true; // live wpm drifts even when nobody types
    }
    if (race.changed) {
      race.changed = false;
      this.broadcast(this.tickMessage());
    }
    if (Date.now() >= race.endAt + FINAL_GRACE_MS) this.finish();
  }

  tickMessage() {
    const race = this.race;
    const elapsed = Date.now() - race.startAt;
    return {
      t: 'tick',
      race: race.id,
      endAt: race.endAt,
      p: [...race.racers.values()].map((r) => [
        r.id,
        r.at,
        (r.typed[r.at] ?? '').length,
        elapsed > 1500 ? Math.round(this.wpm(r, r.ms ?? elapsed)) : 0,
        r.done ? 1 : 0,
      ]),
    };
  }

  wpm(racer, ms) {
    return score(this.race.words, racer.typed, racer.at, ms).wpm;
  }

  finishIfSettled() {
    if (!this.race) return;
    const settled = [...this.race.racers.values()].every((r) => {
      const p = this.players.get(r.id);
      return r.done || r.final || !p || p.away;
    });
    if (settled) this.finish();
  }

  finish() {
    const race = this.race;
    this.stopRace();

    const limit = Math.max(1, Math.min(Date.now(), race.endAt) - race.startAt);
    const full = race.config.mode === 'time' ? race.config.amount * 1000 : limit;
    const round = (n) => Math.round(n * 10) / 10;
    const rows = [...race.racers.values()].map((r) => {
      const ms = r.ms ?? full;
      const { wpm, raw } = score(race.words, r.typed, r.at, ms);
      const strokes = r.ok + r.bad;
      const seconds = ms / 1000;
      return {
        id: r.id, name: r.name, color: r.color,
        wpm: round(wpm),
        raw: round(raw),
        acc: strokes ? round((r.ok / strokes) * 100) : 0,
        ms,
        finished: r.done || race.config.mode === 'time',
        history: [
          ...r.history.filter(([t]) => t < seconds - 0.25).map(([t, w]) => [t, round(w)]),
          [round(seconds), round(wpm)],
        ],
      };
    });

    this.result = { id: race.id, config: race.config, rows: rank(rows) };
    const [first, second] = this.result.rows;
    if (second && first.wpm > 0) {
      const winner = this.players.get(first.id);
      if (winner) winner.wins += 1;
    }
    this.sendState();
  }

  stopRace() {
    if (this.race) clearInterval(this.race.timer);
    this.race = null;
  }

  // ---------- messages ----------

  sendState() {
    this.broadcast({
      t: 'room',
      code: this.code,
      hostId: this.hostId,
      config: this.config,
      racing: Boolean(this.race),
      players: [...this.players.values()].map(({ id, name, color, wins, online }) => ({
        id, name, color, wins, online,
      })),
      result: this.result,
    });
  }

  broadcast(msg) {
    for (const p of this.players.values()) p.send(msg);
  }
}
