// Checks for scene requests from other devices (see relay.js). It runs in a worker
// because browsers slow down timers on pages in the background, and an OBS dock
// often is.
let last = '';
let ms = 300;
let running = false;

onmessage = e => {
  last = e.data.last || '';
  ms = e.data.ms || ms;
  if (!running) { running = true; loop(); }
};

async function loop() {
  try {
    const res = await fetch('/api/obs/command', { cache: 'no-store' });
    if (res.ok) {
      const { value } = await res.json();
      if (value?.id && value.id !== last) {
        last = value.id;
        postMessage(value);
      }
    }
  } catch { /* try again next time */ }
  setTimeout(loop, ms);
}
