/** What the page keeps in this browser, so that it goes on where it was: in IndexedDB, and nowhere else. */

const open = () =>
  new Promise((done, failed) => {
    const asked = indexedDB.open('seeker-sync', 1);
    asked.onupgradeneeded = () => asked.result.createObjectStore('kept');
    asked.onsuccess = () => done(asked.result);
    asked.onerror = () => failed(asked.error);
  });
let base;

async function ask(mode, what) {
  base ??= open();
  const store = (await base).transaction('kept', mode).objectStore('kept');
  const asked = what(store);
  return new Promise((done, failed) => {
    asked.onsuccess = () => done(asked.result);
    asked.onerror = () => failed(asked.error);
  });
}

export const kept = {
  get: (name) => ask('readonly', (store) => store.get(name)),
  set: (name, value) => ask('readwrite', (store) => store.put(value, name)),
  clear: () => ask('readwrite', (store) => store.clear()),
};
