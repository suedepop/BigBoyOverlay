// setTimeout that keeps time on a page in the background (see timer-worker.js).
// later(fn, ms) runs fn after ms and returns a function that cancels it.
let worker = null;
let nextId = 0;
const waiting = new Map();

function getWorker() {
  if (worker === null) {
    try {
      worker = new Worker(new URL('./timer-worker.js', import.meta.url));
      worker.onmessage = e => {
        const fn = waiting.get(e.data);
        waiting.delete(e.data);
        fn?.();
      };
    } catch { worker = false; } // no workers: plain timers
  }
  return worker;
}

export function later(fn, ms) {
  const w = getWorker();
  if (!w) {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  }
  const id = ++nextId;
  waiting.set(id, fn);
  w.postMessage({ id, ms });
  return () => {
    if (!waiting.delete(id)) return;
    w.postMessage({ id, ms: null });
  };
}
