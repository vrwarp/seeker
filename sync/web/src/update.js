/** A newer version of the page: taken at once while nobody listens, and otherwise when a person says so. */
import * as engine from './engine.js';

/** Held while this page listens, so that another tab does not change the files under it. */
const BUSY = 'seeker-sync-listens';
let letGo = null;
engine.on((event) => {
  if (event.type !== 'sound') return;
  letGo?.();
  letGo = null;
  if (event.what !== null)
    void navigator.locks?.request(BUSY, { mode: 'shared' }, () => new Promise((done) => (letGo = done)));
});
const busy = async () =>
  engine.isOn() || Boolean((await navigator.locks?.query())?.held.some(({ name }) => name === BUSY));

const button = Object.assign(document.createElement('button'), {
  id: 'update',
  type: 'button',
  textContent: 'Update',
  title: 'A newer version is ready. The script and the place in it stay.',
  hidden: true,
});
document.querySelector('header .tools').append(button);

let reloads = false;
/** The script, the slides and the place are kept, so the page comes back as it was. */
function take(worker) {
  reloads = true;
  worker.postMessage('take over');
}
navigator.serviceWorker?.addEventListener('controllerchange', () => reloads && location.reload());

async function ready(worker) {
  button.onclick = async () => {
    if (
      (await busy()) &&
      !confirm(
        'Seeker Sync is listening. Updating stops it until you press Start listening again. Update now?',
      )
    )
      return;
    take(worker);
  };
  // Somebody who types in a window would lose it.
  if ((await busy()) || document.querySelector('dialog[open]')) button.hidden = false;
  else take(worker);
}

const registration = await navigator.serviceWorker?.getRegistration();
if (registration && navigator.serviceWorker.controller) {
  const watch = (worker) =>
    worker?.addEventListener('statechange', () => worker.state === 'installed' && void ready(worker));
  registration.addEventListener('updatefound', () => watch(registration.installing));
  if (registration.waiting) void ready(registration.waiting);
  else watch(registration.installing);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void registration.update().catch(() => undefined);
  });
}
