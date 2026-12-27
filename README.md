# typoff

Typing races with friends. Everyone gets the same words and the same clock, and you see each other's carets move through the text as you type.

## Run it

Needs Node 20 or newer.

```sh
npm install
npm start
```

Open http://localhost:3000, create a room and send the invite link. Up to 6 people fit in a room. Set `PORT` to use a different port. `npm run dev` restarts the server when its code changes, and `npm test` runs the tests.

## Playing with people elsewhere

When you open the site from `localhost`, the invite link uses your computer's local network address, so it only works for people on the same network. For friends elsewhere, put typoff on a host that keeps a Node process running and supports WebSockets, such as Render, Railway, Fly.io or a small VPS. The start command is `npm start`, and `/healthz` answers health checks.

Rooms live in memory. That means restarting the server closes them, and the app must run as a single instance. Serverless hosts won't work.

## Scoring

- **wpm** counts correctly typed words and the space after each, at five characters per word. A word with a mistake earns nothing.
- **Raw** counts everything you typed, right or wrong.
- **Accuracy** is the share of keystrokes that were right, including ones you later fixed.
- The highest wpm wins, then accuracy, then finishing time.
- In a word-count race, once the first person finishes, everyone else gets as long again to finish, and at least 10 more seconds.

The server keeps the clock and works out wpm from the words each browser sends. It trusts browsers to send what was really typed, which is fine among friends but would not hold up on a public leaderboard.

## Where things are

| | |
|---|---|
| `shared/rules.js` | Modes, limits, scoring and ranking, used by server and browser |
| `server/room.js` | Players, the race itself, results |
| `server/index.js` | File serving and WebSocket messages |
| `server/words.js` | Word list, punctuation and numbers |
| `public/race.js` | The race screen and all typing behaviour |
| `public/app.js` | Home, room and results screens |
| `public/style.css` | Colours and layout, light and dark |
