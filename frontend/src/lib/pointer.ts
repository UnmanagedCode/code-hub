// Whether a finger or a mouse button is down, so that nothing changes under it.

const down = new Set<number>();
let waiting: (() => void)[] = [];

const flush = () => {
  if (down.size) return; // Pressed again meanwhile: the next release does it.
  const ready = waiting;
  waiting = [];
  for (const go of ready) go();
};
/** Lets what waits go on in a task of its own, after the click that a release makes. */
const release = () => setTimeout(flush);
const lift = (e: PointerEvent) => { if (down.delete(e.pointerId)) release(); };
const liftAll = () => {
  if (!down.size) return;
  down.clear();
  release();
};

const early = { capture: true, passive: true };
window.addEventListener('pointerdown', (e) => { down.add(e.pointerId); }, early);
window.addEventListener('pointerup', lift, early);
window.addEventListener('pointercancel', lift, early);
// A release can be missed: outside the window, or in another one. It must not hold the page up for good.
window.addEventListener('pointermove', (e) => { if (e.buttons === 0) lift(e); }, early);
window.addEventListener('blur', liftAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') liftAll(); });

/** Resolves once no pointer is down: at once, or after the release and its click. */
export const pointerUp = (): Promise<void> => (down.size ? new Promise((resolve) => { waiting.push(resolve); }) : Promise.resolve());
