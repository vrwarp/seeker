/** Installing the page as an app: a button in Settings, and never a window of its own accord in the middle of a talk. */
const row = document.getElementById('install-row');
const ROOT = new URL('./', import.meta.url);

let steps = null;
/** Where the browser has no question of its own, as on an iPhone: https://github.com/khmyznikov/pwa-install shows what to press. */
async function stepsFor() {
  await import(new URL('pwa-install.js', ROOT));
  const dialog = document.createElement('pwa-install');
  for (const name of ['manual-apple', 'manual-chrome', 'disable-screenshots']) dialog.setAttribute(name, '');
  dialog.setAttribute('manifest-url', new URL('app.webmanifest', ROOT).href);
  dialog.setAttribute('install-description', 'It starts from its own icon, also without internet.');
  document.body.append(dialog);
  await dialog.updateComplete;
  return dialog;
}

const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
async function look() {
  if (installed()) return;
  if (!window.installOffer) steps ??= await stepsFor();
  row.hidden = !(
    window.installOffer ||
    steps?.isAppleMobilePlatform ||
    steps?.isAppleDesktopPlatform ||
    steps?.isAndroidFallback
  );
}
window.addEventListener('beforeinstallprompt', () => void look());
window.addEventListener('appinstalled', () => {
  window.installOffer = null;
  row.hidden = true;
});
document.getElementById('settings').addEventListener('click', () => void look().catch(() => undefined));
document.getElementById('install').addEventListener('click', async () => {
  const offer = window.installOffer; // see `main.js`
  document.getElementById('panel').close(); // it would lie over the other window
  if (!offer) return steps.showDialog(true);
  window.installOffer = null; // it can be used once; Chrome makes another offer when the answer was no
  row.hidden = true;
  await offer.prompt();
});
