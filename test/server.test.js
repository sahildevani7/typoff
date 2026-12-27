import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import WebSocket from 'ws';
import { createApp } from '../server/index.js';

let app;
let port;
const clients = [];

before(async () => {
  app = createApp();
  app.server.listen(0);
  await once(app.server, 'listening');
  port = app.server.address().port;
});
after(() => {
  clients.forEach((c) => c.ws.terminate());
  app.wss.close();
  app.server.close();
});

const newToken = () => Math.random().toString(36).slice(2).padEnd(20, 'x');

async function client(token = newToken()) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`);
  const log = [];
  const waiting = new Set();
  ws.on('message', (data) => {
    log.push(JSON.parse(data));
    waiting.forEach((check) => check());
  });
  const c = {
    ws, token, log,
    send: (msg) => ws.send(JSON.stringify(msg)),
    /** Resolves with the first message, past or future, that matches. */
    wait: (match, ms = 6000) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(check); reject(new Error(`timed out: ${match}`)); }, ms);
      const check = () => {
        const found = log.find(match);
        if (!found) return;
        clearTimeout(timer);
        waiting.delete(check);
        resolve(found);
      };
      waiting.add(check);
      check();
    }),
  };
  clients.push(c);
  await once(ws, 'open');
  return c;
}

async function pair() {
  const a = await client();
  a.send({ t: 'create', name: 'ana', token: a.token });
  const { code, you } = await a.wait((m) => m.t === 'joined');
  a.id = you;
  const b = await client();
  b.send({ t: 'join', code: code.toLowerCase(), name: 'ben', token: b.token });
  b.id = (await b.wait((m) => m.t === 'joined')).you;
  await a.wait((m) => m.t === 'room' && m.players.length === 2);
  return { a, b, code };
}

const finishText = (race, typed = race.words) => ({
  t: 'type', race: race.id, w: typed.map((w, i) => [i, w]), at: race.words.length, ok: 50, bad: 0,
});
/** Waits until `ms` into the race. */
const into = (race, ms = 700) => new Promise((r) => { setTimeout(r, race.startAt - Date.now() + ms); });

// Races wait out a real countdown, so run these side by side.
describe('server', { concurrency: true }, () => {
  test('two friends race the same words and the cleaner run wins', async () => {
    const { a, b } = await pair();
    a.send({ t: 'config', config: { mode: 'words', amount: 10 } });
    a.send({ t: 'start' });
    const race = await a.wait((m) => m.t === 'race');
    assert.deepEqual((await b.wait((m) => m.t === 'race')).words, race.words);
    assert.equal(race.words.length, 10);

    // Typing before the countdown ends is ignored.
    a.send(finishText(race));
    await into(race, 3000);
    assert.ok(!a.log.some((m) => m.t === 'room' && m.result));

    // Ana finishes first but gets most words wrong. Ben is clean.
    a.send(finishText(race, race.words.map((w, i) => (i < 7 ? 'zz' : w))));
    await b.wait((m) => m.t === 'tick' && m.p.some(([id, , , , done]) => id === a.id && done));
    b.send(finishText(race));

    const { result, players } = await a.wait((m) => m.t === 'room' && m.result);
    assert.deepEqual(result.rows.map((r) => r.name), ['ben', 'ana']);
    assert.ok(result.rows.every((r) => r.finished));
    assert.equal(players.find((p) => p.id === b.id).wins, 1);
    assert.equal(players.find((p) => p.id === a.id).wins, 0);
  });

  test('text that arrives faster than anyone can type is refused', async () => {
    const { a, b } = await pair();
    a.send({ t: 'config', config: { mode: 'words', amount: 25 } });
    a.send({ t: 'start' });
    const race = await a.wait((m) => m.t === 'race');
    await into(race, 300);
    a.send({ ...finishText(race), ms: 1 });
    // An ordinary start is still accepted, and shows the server has moved past the message above.
    a.send({ t: 'type', race: race.id, w: [[0, race.words[0][0]]], at: 0, ok: 1, bad: 0 });
    const tick = await b.wait((m) => m.t === 'tick' && m.p.some(([id, , ch]) => id === a.id && ch === 1));
    const [, at, , , done] = tick.p.find(([id]) => id === a.id);
    assert.deepEqual([at, done], [0, 0]);
    assert.ok(!b.log.some((m) => m.t === 'tick' && m.p.some(([, , , wpm, isDone]) => isDone || wpm > 400)));
  });

  test('a finishing time cannot be claimed below what the text would take', async () => {
    const a = await client();
    a.send({ t: 'create', name: 'solo', token: a.token });
    await a.wait((m) => m.t === 'joined');
    a.send({ t: 'config', config: { mode: 'words', amount: 10 } });
    a.send({ t: 'start' });
    const race = await a.wait((m) => m.t === 'race');
    await into(race, 3000);
    a.send({ ...finishText(race), ms: 1 });
    const { result } = await a.wait((m) => m.t === 'room' && m.result);
    assert.ok(result.rows[0].wpm > 0 && result.rows[0].wpm <= 400, `${result.rows[0].wpm} wpm`);
  });

  test('a link to an open room previews as an invitation from its host', async () => {
    const page = (path, headers) => new Promise((resolve, reject) => {
      http.get({ port, path, headers }, async (res) => {
        let body = '';
        for await (const chunk of res) body += chunk;
        resolve(body);
      }).on('error', reject);
    });
    const a = await client();
    a.send({ t: 'create', name: '"><b>$&', token: a.token });
    const { code } = await a.wait((m) => m.t === 'joined');

    const room = await page(`/r/${code.toLowerCase()}`, { host: 'typoff.test', 'x-forwarded-proto': 'https' });
    assert.ok(room.includes('content="Join &#34;&#62;&#60;b&#62;$&#38;’s typing race"'));
    assert.ok(room.includes(`content="https://typoff.test/r/${code}"`));
    assert.ok(room.includes('content="https://typoff.test/og.png"'));
    for (const path of ['/', '/r/ZZZZZ']) {
      const plain = await page(path);
      assert.ok(plain.includes('<meta property="og:title" content="typoff">'), path);
      assert.ok(!plain.includes('<!-- link preview -->'), path);
    }
  });

  test('only the host can change settings or start', async () => {
    const { a, b } = await pair();
    b.send({ t: 'config', config: { amount: 60 } });
    b.send({ t: 'start' });
    b.send({ t: 'ping', c: 1 });
    await b.wait((m) => m.t === 'pong');
    assert.ok(!b.log.some((m) => m.t === 'race'));
    assert.ok(b.log.filter((m) => m.t === 'room').every((m) => m.config.amount === 30));

    a.send({ t: 'leave' });
    await b.wait((m) => m.t === 'room' && m.players.length === 1 && m.hostId === b.id);
  });

  test('a refresh mid-race restores what was typed', async () => {
    const { a, b, code } = await pair();
    a.send({ t: 'start' });
    const race = await b.wait((m) => m.t === 'race');
    await into(race);
    b.send({ t: 'type', race: race.id, w: [[0, race.words[0]], [1, 'x']], at: 1, ok: 5, bad: 1 });
    await a.wait((m) => m.t === 'tick' && m.p.some(([id, at]) => id === b.id && at === 1));
    b.ws.terminate();
    await a.wait((m) => m.t === 'room' && m.players.some((p) => p.id === b.id && !p.online));

    const again = await client(b.token);
    again.send({ t: 'join', code, name: 'ben', token: b.token });
    assert.equal((await again.wait((m) => m.t === 'joined')).you, b.id);
    const restored = await again.wait((m) => m.t === 'race');
    assert.deepEqual(restored.mine, { typed: [race.words[0], 'x'], at: 1, ok: 5, bad: 1, done: false });
  });

  test('bad input is refused without taking the server down', async () => {
    const { a, code } = await pair();
    const c = await client();
    for (const junk of ['not json', 'null', '[]', '{"t":"constructor"}', '{"t":"type","w":5}']) c.ws.send(junk);
    c.send({ t: 'join', code: 'ZZZZZ', name: 'x', token: c.token });
    assert.equal((await c.wait((m) => m.t === 'error')).code, 'no-room');
    c.send({ t: 'join', code, name: ' \u0000 ', token: c.token });
    await c.wait((m) => m.t === 'error' && m.code === 'name');
    a.send({ t: 'type', race: 'nope', w: [[-1, 'x']], at: 'many' });
    a.send({ t: 'ping', c: 1 });
    await a.wait((m) => m.t === 'pong');
  });

  test('a room turns away a seventh player', async () => {
    const { code } = await pair();
    for (let i = 0; i < 4; i++) {
      const c = await client();
      c.send({ t: 'join', code, name: `p${i}`, token: c.token });
      await c.wait((m) => m.t === 'joined');
    }
    const extra = await client();
    extra.send({ t: 'join', code, name: 'late', token: extra.token });
    assert.equal((await extra.wait((m) => m.t === 'error')).code, 'full');
  });

  test('files outside public and shared are not served', async () => {
    const status = (path) => new Promise((resolve, reject) => {
      http.get({ port, path }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(await status('/'), 200);
    assert.equal(await status('/r/ABCD'), 200);
    assert.equal(await status('/og.png'), 200);
    assert.equal(await status('/shared/rules.js'), 200);
    for (const path of ['/package.json', '/shared/..%2Fpackage.json', '/..%2Fserver%2Findex.js', '/shared/%2e%2e%2fserver/index.js', '/%00']) {
      assert.equal(await status(path), 404, path);
    }
  });
});
