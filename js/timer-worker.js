// Timers for js/timer.js. Browsers hold back timers on pages in the background (by up to a
// minute), and an OBS dock or the control panel tab often is; a worker's timers keep time.
const timers = new Map();

onmessage = e => {
  const { id, ms } = e.data;
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (ms == null) return; // cancelled
  timers.set(id, setTimeout(() => { timers.delete(id); postMessage(id); }, ms));
};
