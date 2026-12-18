// Runs in the page's own JS world (MAIN) of a job tab, injected by background.js before the job's content script.
// A window covered by another one (Alt+Tab) or minimized is reported to the page as hidden, and web apps like Muse
// then pause themselves: they stop polling for the generation result and their requestAnimationFrame work never
// runs. Without asking the user to start Chrome with special flags, the page is told it is always visible:
// - document.hidden / visibilityState always say visible, and visibilitychange events never reach the app;
// - while the page is really hidden, requestAnimationFrame callbacks also run from a timer (Chrome draws no frames).
// The content scripts run in their own world and still see the real visibility.
(() => {
  if (window.__toolKeepActive) return;
  window.__toolKeepActive = true;

  const realVisibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState').get;
  const reallyHidden = () => realVisibility.call(document) === 'hidden';

  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  Object.defineProperty(document, 'webkitVisibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(document, 'webkitHidden', { configurable: true, get: () => false });
  document.hasFocus = () => true;

  // A capturing listener on window runs before every listener on document, including the app's earlier ones
  for (const type of ['visibilitychange', 'webkitvisibilitychange', 'freeze']) {
    window.addEventListener(type, e => e.stopImmediatePropagation(), true);
  }
  window.addEventListener('blur', e => { if (e.target === window) e.stopImmediatePropagation(); }, true);

  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const pending = new Map();
  let nextId = 1;
  window.requestAnimationFrame = callback => {
    const id = nextId++;
    const run = time => {
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      nativeCancel(entry.raf);
      clearTimeout(entry.timer);
      callback(time);
    };
    pending.set(id, {
      raf: nativeRaf(run),
      timer: reallyHidden() ? setTimeout(() => run(performance.now()), 100) : null
    });
    return id;
  };
  window.cancelAnimationFrame = id => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    nativeCancel(entry.raf);
    clearTimeout(entry.timer);
  };
})();
