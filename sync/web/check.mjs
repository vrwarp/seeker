/**
 * The whole app in Chrome, with a WAV as its microphone. It needs Playwright and the built `dist`:
 *
 *     node sync/web/check.mjs TALK.wav [--seconds 84] [--on graphics] [--picture FILE]
 *
 * The talk is that of `sync/examples/lost-sheep.said.txt`, read aloud by anybody.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { serve } from './serve.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seconds: { type: 'string', default: '30' },
    on: { type: 'string' },
    picture: { type: 'string' },
  },
});
const { chromium } = createRequire(import.meta.url)('playwright');
const site = await serve({ port: 0, under: '/a/folder/' });
const browser = await chromium.launch({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${resolve(positionals[0])}%noloop`,
    ...(values.on === 'graphics'
      ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-webgpu-adapter=swiftshader']
      : []),
  ],
});
const context = await browser.newContext({
  viewport: { width: 1200, height: 760 },
  deviceScaleFactor: 2,
  permissions: ['microphone'],
});
const page = await context.newPage();
const wrong = [];
page.on('pageerror', (error) => wrong.push(error.message));
page.on('console', (message) => message.type() === 'error' && wrong.push(message.text()));
const ensure = (what, good) => {
  console.log(`${good ? 'ok  ' : 'FAIL'} ${what}`);
  if (!good) process.exitCode = 1;
};
const sound = (text, timeout) =>
  page.waitForFunction((want) => document.getElementById('sound')?.textContent === want, text, { timeout });
const at = () => page.evaluate(() => Number(document.querySelector('.w.at')?.dataset.i ?? -1));
const example = async () => {
  await page.click('#settings');
  await page.click('#example');
  await page.waitForFunction(
    () => document.querySelector('.slide') && !document.getElementById('panel').open,
  );
};

try {
  let began = Date.now();
  await page.goto(site.url + (values.on === 'graphics' ? '?force' : ''));
  if (values.on === 'graphics') {
    // An imitated chip, so this is about the result and not about the time.
    await page.waitForSelector('#where', { state: 'attached' });
  }
  await sound('Start', 1_500_000);
  ensure(
    `the first start, ${((Date.now() - began) / 1000).toFixed(1)} s with a server on this computer`,
    true,
  );
  ensure('threads can be used', await page.evaluate(() => crossOriginIsolated));
  console.log('     ' + (await page.textContent('#speed')));
  await example();
  ensure('the slides are matched to the marks', (await page.locator('.slide').count()) >= 4);
  if (values.on === 'graphics') throw 'enough';
  await page.click('#sound');
  await sound('Stop', 20_000);
  await page.waitForTimeout(1000 * Number(values.seconds));
  if (values.picture) await page.screenshot({ path: values.picture });
  const reached = await at();
  const bad = await page.evaluate(() => document.querySelector('#state.bad')?.textContent);
  // A WAV that is over is silence, and the page is right to say so.
  ensure(`no trouble is shown${bad ? `: ${bad}` : ''}`, !bad || bad === 'No sound is coming in');
  ensure(`followed to word ${reached}: ${await page.textContent('#cue')}`, reached > 30);
  console.log('     ' + (await page.textContent('#speed')));
  await page.click('#sound');
  await sound('Start', 5000);

  await page.waitForTimeout(1000);
  await context.setOffline(true);
  site.close();
  began = Date.now();
  await page.reload();
  await sound('Start', 60_000);
  ensure(`starts again without a server or internet, ${((Date.now() - began) / 1000).toFixed(1)} s`, true);
  await page.waitForTimeout(500);
  ensure(`goes on near the place: word ${await at()}`, Math.abs((await at()) - reached) <= 20);

  await page.setViewportSize({ width: 360, height: 640 });
  ensure('fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1200, height: 760 });

  page.once('dialog', (dialog) => dialog.accept());
  await page.click('#settings');
  await Promise.all([page.waitForEvent('load'), page.click('#forget')]);
  await sound('Start', 60_000);
  ensure('forgets the script when asked', (await page.locator('.w').count()) === 0);
} catch (error) {
  if (error !== 'enough') {
    ensure(String(error.message ?? error).split('\n')[0], false);
    console.log(
      await page
        .evaluate(
          () =>
            `${document.getElementById('sound')?.textContent} | ${document.getElementById('panel-said')?.textContent} | ${document.getElementById('state')?.textContent}`,
        )
        .catch(() => ''),
    );
  }
}
ensure(
  `no errors in the page${wrong.length ? `: ${[...new Set(wrong)].slice(0, 5).join(' | ').slice(0, 900)}` : ''}`,
  wrong.length === 0,
);
await browser.close();
site.close();
