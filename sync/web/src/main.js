/** First the service worker, which threads need where the host sends no headers for them, and then the app. */
const frame = async () => {
  if ('serviceWorker' in navigator) {
    const registered = await navigator.serviceWorker
      .register(new URL('sw.js', import.meta.url))
      .catch(() => null);
    if (registered && !crossOriginIsolated && !sessionStorage.getItem('reloaded')) {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller)
        await new Promise((done) => {
          navigator.serviceWorker.addEventListener('controllerchange', done, { once: true });
        });
      sessionStorage.setItem('reloaded', 'yes'); // once only, whatever comes of it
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
};
void frame();
