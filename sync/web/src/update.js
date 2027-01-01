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

// In Settings: which version this is, and a way out when the browser holds on to an old one.
const ROOT = new URL('./', import.meta.url);
const read = async (name) => {
  const answer = await fetch(new URL(name, ROOT), { cache: 'no-store' });
  if (!answer.ok) throw new Error(`${name}: ${answer.status}`);
  return (await answer.text()).trim();
};
const note = document.getElementById('version');
document.getElementById('settings').addEventListener('click', async () => {
  const mine = await read('version.txt').catch(() => 'unknown');
  note.textContent = `Version ${mine}`;
  const newest = navigator.onLine ? await read('version.txt?newest').catch(() => null) : null;
  note.textContent +=
    newest === null ? '' : newest === mine ? ', the newest' : `. There is a newer one: ${newest}`;
});
/** The newest version, or every file of this one once more. The script, what was learned and the speech model stay. */
async function renew() {
  await registration?.update();
  const worker = registration?.installing ?? registration?.waiting;
  if (worker) {
    if (worker.state === 'installing')
      await new Promise((done) => worker.addEventListener('statechange', done, { once: true }));
    if (worker.state === 'redundant') throw new Error('The newest version did not arrive whole.');
    take(worker);
    return;
  }
  for (const name of (await caches.keys()).filter((each) => each.startsWith('seeker-sync-app-'))) {
    const cache = await caches.open(name);
    const fresh = await Promise.all(
      (await cache.keys()).map(async ({ url }) => [url, await fetch(`${url}?newest`, { cache: 'reload' })]),
    );
    if (fresh.some(([, answer]) => !answer.ok)) throw new Error('Not every file of the app arrived.');
    for (const [url, answer] of fresh) await cache.put(url, answer);
  }
  location.reload();
}
const force = document.getElementById('force');
force.addEventListener('click', async () => {
  if ((await busy()) && !confirm('Seeker Sync is listening. Updating stops it. Update now?')) return;
  force.disabled = true;
  note.textContent = 'Updating';
  try {
    await renew();
  } catch (error) {
    note.textContent = navigator.onLine
      ? `That did not work: ${error.message}`
      : 'There is no internet to update from.';
    force.disabled = false;
  }
});
