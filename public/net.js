/** WebSocket that reconnects by itself and keeps an estimate of the server's clock. */
export function connect({ onOpen, onMessage, onStatus }) {
  let ws;
  let attempts = 0;
  let stopped = false;
  let offset = 0;
  let bestTrip = Infinity;

  /** Returns false if there was no open connection to send it on. */
  const send = (msg) => {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  };
  const ping = () => send({ t: 'ping', c: Date.now() });

  function open() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => {
      attempts = 0;
      bestTrip = Infinity;
      for (let i = 0; i < 4; i++) setTimeout(ping, i * 120);
      onStatus('open');
      onOpen();
    };
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.t !== 'pong') return onMessage(msg);
      // The quickest round trip gives the most trustworthy clock reading.
      const trip = Date.now() - msg.c;
      if (trip <= bestTrip) {
        bestTrip = trip;
        offset = msg.s - (msg.c + trip / 2);
      }
    };
    ws.onclose = (event) => {
      if (event.code === 4001) {
        stopped = true;
        return onStatus('replaced');
      }
      if (stopped) return;
      onStatus('lost');
      setTimeout(open, Math.min(5000, 300 * 2 ** attempts++));
    };
  }

  open();
  setInterval(ping, 10_000);
  return { send, now: () => Date.now() + offset };
}
