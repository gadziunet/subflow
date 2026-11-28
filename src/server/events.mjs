// Server-Sent Events: the server only tells the browser that something changed;
// the browser then reads the current state from the normal authenticated REST endpoints.
export function createEvents({heartbeat = 25000, throttle = 400} = {}) {
  const clients = new Set();

  function subscribe(uid, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write('retry: 5000\n\n');
    const client = {uid, res, pending: new Map(), timer: null};
    const beat = setInterval(() => res.write(': ping\n\n'), heartbeat);
    beat.unref();
    clients.add(client);
    res.on('close', () => {
      clearInterval(beat);
      clearTimeout(client.timer);
      clients.delete(client);
    });
    return client;
  }

  function flush(client) {
    client.timer = null;
    for (const [topic, data] of client.pending) client.res.write(`event: ${topic}\ndata: ${JSON.stringify(data)}\n\n`);
    client.pending.clear();
  }

  function emit(uid, topic, data = {}) {
    for (const client of clients) {
      if (uid !== null && client.uid !== uid) continue;
      client.pending.set(topic, data);
      if (!client.timer) client.timer = setTimeout(() => flush(client), throttle);
    }
  }

  return {subscribe, emit, size: () => clients.size};
}
