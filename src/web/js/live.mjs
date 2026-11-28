// Live updates over Server-Sent Events. The stream only says "something changed";
// views then read the state from the REST API. Without SSE the views keep polling.
const listeners = new Map();
let source = null;
let connected = false;

function connect() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource('/api/events');
  source.onopen = () => { connected = true; };
  source.onerror = () => {
    connected = false;
    if (source.readyState === EventSource.CLOSED) {
      source = null;
      setTimeout(connect, 10000);
    }
  };
  for (const topic of ['jobs', 'scan']) {
    source.addEventListener(topic, e => {
      let data = {};
      try {
        data = JSON.parse(e.data);
      } catch {
        data = {};
      }
      for (const fn of listeners.get(topic) || []) fn(data);
    });
  }
}

export function disconnect() {
  source?.close();
  source = null;
  connected = false;
}

export const isLive = () => connected;

export function on(topic, fn) {
  connect();
  if (!listeners.has(topic)) listeners.set(topic, new Set());
  listeners.get(topic).add(fn);
  return () => listeners.get(topic).delete(fn);
}

// Calls fn now, on every event of the topic (at most every 500 ms) and on a timer:
// fast while active() is true and SSE is down, slow otherwise.
export function watch(topic, fn, {active = () => false} = {}) {
  let timer = null;
  let stopped = false;
  let running = false;
  let again = false;
  async function run() {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    clearTimeout(timer);
    try {
      await fn();
    } catch {
      // the view shows its own error
    } finally {
      running = false;
    }
    if (stopped) return;
    if (again) {
      again = false;
      setTimeout(run, 500);
      return;
    }
    timer = setTimeout(run, active() ? (isLive() ? 10000 : 2000) : 30000);
  }
  const off = on(topic, () => run());
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    off();
  };
}
