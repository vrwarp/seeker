/**
 * A page for marking a song by hand: play it, and say when the first word of each slide is sung.
 *
 * The page does not show what the machine found or what the operator did. Marks are only worth comparing with
 * the machine's timing if they were made without seeing it.
 */

import { createReadStream } from 'node:fs';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { type GoldenSong, madeOn, MarksFile } from './dataset.ts';

const PAGE = join(import.meta.dirname, 'marking.html');

export async function startMarking(
  song: GoldenSong,
  port: number,
): Promise<{ url: string; close: () => Promise<void> }> {
  return serve(port, (request, response) => answer(song, request, response));
}

/** A page of this computer's own, for this computer only. */
export async function serve(
  port: number,
  handle: (request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((request, response) => {
    handle(request, response).catch((error: Error) => {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export const jsonTo = (response: http.ServerResponse) => (status: number, body: unknown) => {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
};

/** Only this computer's own page: another site could otherwise point its name here. */
export const fromHere = (request: http.IncomingMessage): boolean =>
  /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '');

async function answer(
  song: GoldenSong,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> {
  const json = jsonTo(response);
  if (!fromHere(request)) return json(421, { error: 'not this host' });

  switch (`${request.method} ${new URL(request.url ?? '/', 'http://localhost').pathname}`) {
    case 'GET /':
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(await readFile(PAGE));
      return;
    case 'GET /song':
      return json(200, { title: song.title, slides: song.slides, marks: song.marks ?? [] });
    case 'GET /audio.wav':
      return sendSound(join(song.dir, 'audio.wav'), request, response);
    case 'PUT /marks': {
      if (request.headers['content-type'] !== 'application/json') return json(415, { error: 'JSON only' });
      let text = '';
      for await (const chunk of request) {
        text += String(chunk);
        if (text.length > 1_000_000) return json(413, { error: 'too much' });
      }
      const parsed = MarksFile.safeParse(JSON.parse(text));
      const known = new Set(song.slides.map((slide) => slide.index));
      if (!parsed.success || parsed.data.marks.some((mark) => mark.slide !== null && !known.has(mark.slide)))
        return json(400, { error: 'those are not marks of this song' });
      const marks = [...parsed.data.marks].sort((a, b) => a.t - b.t);
      const path = join(song.dir, 'marks.json');
      await writeFile(`${path}.partial`, `${JSON.stringify({ marks, madeOn: madeOn(song) }, null, 1)}\n`);
      await rename(`${path}.partial`, path);
      song.marks = marks;
      return json(200, { saved: marks.length });
    }
    default:
      return json(404, { error: 'nothing here' });
  }
}

/** With byte ranges, which is how a browser jumps about in a sound. */
export async function sendSound(
  path: string,
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> {
  const { size } = await stat(path);
  const asked = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  const start = asked ? Number(asked[1]) : 0;
  const end = asked?.[2] ? Math.min(Number(asked[2]), size - 1) : size - 1;
  if (start > end) {
    response.writeHead(416, { 'content-range': `bytes */${size}` });
    response.end();
    return;
  }
  response.writeHead(asked ? 206 : 200, {
    'content-type': 'audio/wav',
    'accept-ranges': 'bytes',
    'content-length': end - start + 1,
    ...(asked ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  });
  createReadStream(path, { start, end })
    .on('error', () => response.destroy())
    .pipe(response);
}
