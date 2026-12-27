import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { MAX_NAME } from '../shared/rules.js';
import { Room } from './room.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words
const MAX_ROOMS = 5000;
const MAX_MESSAGES_PER_SECOND = 80;

// ---------- pages and files ----------

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The tags chat apps read to show a card for a link. A link to an open room says whose race it is. */
function linkPreview(req, room) {
  const secure = req.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https';
  const origin = `${secure ? 'https' : 'http'}://${req.headers.host}`;
  const host = room?.players.get(room.hostId)?.name;
  const tags = {
    'og:site_name': 'typoff',
    'og:type': 'website',
    'og:title': host ? `Join ${host}’s typing race` : 'typoff',
    'og:description': host
      ? 'Same words, same clock. Open the link to race.'
      : 'Typing races with friends. Same words, same clock, everyone’s caret on the page.',
    'og:url': room ? `${origin}/r/${room.code}` : `${origin}/`,
    'og:image': `${origin}/og.png`,
    'og:image:width': '1200',
    'og:image:height': '630',
    'og:image:alt': 'typoff: three carets racing through the same line of text',
  };
  return [
    ...Object.entries(tags).map(([key, value]) => `<meta property="${key}" content="${escapeHtml(value)}">`),
    '<meta name="twitter:card" content="summary_large_image">',
  ].join('\n  ');
}

async function serve(req, res, rooms) {
  const reply = (status, body, headers = {}) => {
    res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, 'Method not allowed');

  let path;
  try {
    path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    return reply(400, 'Bad request');
  }
  if (path === '/healthz') return reply(200, 'ok');
  const code = path.match(/^\/r\/([^/]+)\/?$/)?.[1].toUpperCase();
  if (path === '/' || code) path = '/index.html';

  const shared = path.startsWith('/shared/');
  const base = join(ROOT, shared ? 'shared' : 'public') + sep;
  const file = normalize(join(base, shared ? path.slice('/shared/'.length) : path));
  if (!file.startsWith(base)) return reply(404, 'Not found');
  try {
    let body = await readFile(file);
    if (path === '/index.html') {
      body = String(body).replace('<!-- link preview -->', () => linkPreview(req, rooms.get(code)));
    }
    reply(200, body, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': extname(file) === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  } catch {
    reply(404, 'Not found');
  }
}

// ---------- rooms ----------

function lanAddress() {
  return Object.values(networkInterfaces())
    .flat()
    .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
}

const cleanName = (name) =>
  String(name ?? '').replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, MAX_NAME).trim();

function attach(server, rooms) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

  const newCode = () => {
    for (;;) {
      const code = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
      if (!rooms.has(code)) return code;
    }
  };

  wss.on('connection', (ws, req) => {
    // Only someone on this machine is told its network address, to build an invite link with.
    const local = /^(::1|::ffff:127\.|127\.)/.test(req.socket.remoteAddress ?? '')
      && !req.headers['x-forwarded-for'];
    let room = null;
    let player = null;
    let budget = MAX_MESSAGES_PER_SECOND;
    let budgetAt = Date.now();

    const send = (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };
    const fail = (code) => send({ t: 'error', code });

    const enter = (target, msg) => {
      const name = cleanName(msg.name);
      if (!name) return fail('name');
      if (typeof msg.token !== 'string' || !/^[\w-]{16,64}$/.test(msg.token)) return fail('token');
      const joined = target.join({
        token: msg.token,
        name,
        send,
        close: () => {
          room = player = null;
          ws.close(4001, 'replaced');
        },
      });
      if (!joined) return fail('full');
      room = target;
      player = joined;
      const lan = local && lanAddress();
      send({ t: 'joined', code: room.code, you: player.id, lan: lan ? `${lan}:${server.address().port}` : null });
      room.welcome(player);
    };

    const handlers = {
      ping: (msg) => send({ t: 'pong', c: msg.c, s: Date.now() }),
      create: (msg) => {
        if (room) return;
        if (rooms.size >= MAX_ROOMS) return fail('busy');
        const created = new Room(newCode(), { onEmpty: (r) => rooms.delete(r.code) });
        enter(created, msg);
        if (room) rooms.set(created.code, created);
      },
      join: (msg) => {
        if (room) return;
        const found = rooms.get(String(msg.code ?? '').toUpperCase());
        if (!found) return fail('no-room');
        enter(found, msg);
      },
      leave: () => {
        const [r, p] = [room, player];
        room = player = null;
        r?.remove(p);
      },
      config: (msg) => room?.configure(player, msg.config),
      start: () => room?.start(player),
      type: (msg) => room?.type(player, msg),
    };

    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {});
    ws.on('message', (data) => {
      const now = Date.now();
      budget = Math.min(MAX_MESSAGES_PER_SECOND, budget + ((now - budgetAt) / 1000) * MAX_MESSAGES_PER_SECOND);
      budgetAt = now;
      if (--budget < 0) return ws.close(1008, 'too many messages');
      let msg;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg && Object.hasOwn(handlers, msg.t)) handlers[msg.t](msg);
    });
    ws.on('close', () => {
      if (room) room.disconnect(player);
      room = player = null;
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else {
        ws.alive = false;
        ws.ping();
      }
    }
  }, 20_000);
  wss.on('close', () => clearInterval(heartbeat));
  return wss;
}

export function createApp() {
  const rooms = new Map(); // code -> room
  const server = createServer((req, res) => serve(req, res, rooms));
  return { server, wss: attach(server, rooms) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createApp();
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    console.error(`Port ${port} is already in use. Try: PORT=3001 npm start`);
    process.exit(1);
  });
  server.listen(port, () => {
    const lan = lanAddress();
    console.log(`typoff is running\n  this computer  http://localhost:${port}`);
    if (lan) console.log(`  same network   http://${lan}:${port}`);
  });
}
