// Chrome says early, and once, that the page can be installed. It is asked for in Settings: see `install.js`.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  window.installOffer = event;
});

/** First the service worker, which threads need where the host sends no headers for them, and then the app. */
const frame = async () => {
  if ('serviceWorker' in navigator) {
    const url = new URL('sw.js', import.meta.url).href;
    const mine = () => navigator.serviceWorker.controller?.scriptURL === url;
    /** Another one is there when the app was in the folder above before. */
    const other = navigator.serviceWorker.controller && !mine();
    const registered = await navigator.serviceWorker.register(url).catch(() => null);
    const once = `reloaded ${url}`;
    if (crossOriginIsolated && !other) sessionStorage.removeItem(once);
    else if (registered && !sessionStorage.getItem(once)) {
      await Promise.race([
        new Promise((done) => {
          const look = () => mine() && done();
          navigator.serviceWorker.addEventListener('controllerchange', look);
          look();
        }),
        new Promise((done) => setTimeout(done, 30_000)),
      ]);
      sessionStorage.setItem(once, 'yes'); // once only, whatever comes of it
      location.reload();
      await new Promise(() => undefined);
    }
  }
  if (!Promise.withResolvers || !self.DecompressionStream || !self.AudioWorkletNode) {
    document.getElementById('cue').textContent = 'Seeker Sync needs a newer browser';
    return;
  }
  // In this order: the page asks at once, and the engine has to be there to answer.
  await import('./engine.js');
  await import('./app.js');
  await import('./panel.js');
  await import('./update.js');
  await import('./install.js').catch(() => undefined); // the page is as good without
};
void frame();
