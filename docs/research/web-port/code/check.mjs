/** Plays a WAV into Chrome as its microphone and says what the page made of it: `node check.mjs talk.wav [seconds]`. */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { chromium } = createRequire('/')('playwright');
const [wav, seconds = '30'] = process.argv.slice(2);
const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${resolve(wav)}%noloop`],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
page.on('pageerror', (error) => console.log('page:', error.message));
await page.goto(`http://localhost:${process.env.PORT ?? 8686}/`);
await page.click('#port-example');
await page.waitForSelector('.cue-word', { timeout: 60_000 });
await page.click('#port-mic');
await page.waitForTimeout(1000 * Number(seconds));
await page.screenshot({ path: process.env.SHOT ?? 'web-port.png' });
const { log, asrMs, stepMs, readyMs } = await page.evaluate(() => window.seekerTiming);
const spread = (list) => { list.sort((a, b) => a - b); return { n: list.length, median: +list[list.length >> 1]?.toFixed(1), worst: +list.at(-1)?.toFixed(1) }; };
console.log(JSON.stringify({ readyMs: Math.round(readyMs), words: spread(asrMs), follower: spread(stepMs) }));
console.log(log.map((line) => line.join(' | ')).join('\n'));
await browser.close();
