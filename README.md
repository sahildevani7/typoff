# typoff

Like Monkeytype, but you race your friends.

Play it at https://typoff.sahildevani.com

Make a room, send the link, and everyone types the same words at the same time. You can see each other's carets move as you go. Rooms hold up to 6 people.

Highest wpm wins, and only words you typed correctly count.

## Running it locally

You need Node 20 or newer.

```sh
npm install
npm start
```

Then open http://localhost:3000. Run the tests with `npm test`.

## How it's built

Plain JavaScript, no framework and no build step. A Node server runs the races over WebSockets and keeps rooms in memory, so restarting it closes any open rooms.
