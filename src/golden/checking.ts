/**
 * A page for the lines of a song the machine was unsure of, and only those: play each, tap when its first word is
 * sung, and then say what is true of it.
 *
 * Seeing the machine's time first would sway the ear. So the page is not told it until there is a tap, and the
 * place it plays from is not always the same distance ahead.
 */

import { readFile, rename, writeFile } from 'node:fs/promises';
import type http from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { type Check, type Checks, checkOf, type GoldenSong, madeOn, unsure } from './dataset.ts';
import { fromHere, jsonTo, sendSound, serve } from './marking.ts';

const PAGE = join(import.meta.dirname, 'checking.html');

/** What the page may ask for. `line` is a place in the list of uncertain lines. */
const Act = z.discriminatedUnion('act', [
  z.strictObject({ act: z.literal('tap'), line: z.number().int(), t: z.number().nonnegative() }),
  /** The machine's time and slide are right. */
  z.strictObject({ act: z.literal('right'), line: z.number().int() }),
  z.strictObject({
    act: z.literal('move'),
    line: z.number().int(),
    t: z.number().nonnegative(),
    slide: z.number().int(),
  }),
  z.strictObject({ act: z.literal('not-sung'), line: z.number().int() }),
  /** Start the line over. */
  z.strictObject({ act: z.literal('undo'), line: z.number().int() }),
  z.strictObject({ act: z.literal('add'), t: z.number().nonnegative(), slide: z.number().int() }),
  z.strictObject({ act: z.literal('remove'), added: z.number().int() }),
]);

export function startChecking(
  song: GoldenSong,
  port: number,
): Promise<{ url: string; close: () => Promise<void> }> {
  const lines = song.sung.flatMap((passage, place) => (unsure(passage) ? [{ passage, place }] : []));
  const checks = lines.map(
    ({ passage }): Check => checkOf(song.checks, passage) ?? { slide: passage.slide!, at: passage.startMs },
  );
  const added = [...(song.checks?.added ?? [])];

  const state = () => ({
    title: song.title,
    slides: song.slides.map(({ index, text }) => ({ index, text })),
    lines: lines.map(({ passage, place }, at) => {
      const { tapped, answer } = checks[at]!;
      const before = song.sung.slice(0, place).findLast((other) => other.slide !== null);
      return {
        slide: passage.slide,
        before: before?.slide ?? null,
        // Four to seven seconds ahead, by turns: a fixed lead would give the machine's time away.
        playFrom: Math.max(0, Math.round(passage.startMs - 4000 - ((place * 1370) % 3000))),
        ...(tapped === undefined ? {} : { tapped, machine: passage.startMs }),
        ...(answer === undefined ? {} : { answer }),
      };
    }),
    added,
  });

  /** Null when done, or why not. Nothing is changed then. */
  const apply = (act: z.infer<typeof Act>): string | null => {
    if ('slide' in act && !song.slides.some((slide) => slide.index === act.slide)) return 'no such slide';
    if (act.act === 'add') {
      added.push({ t: Math.round(act.t), slide: act.slide });
      added.sort((a, b) => a.t - b.t);
      return null;
    }
    if (act.act === 'remove') return added.splice(act.added, 1).length > 0 ? null : 'no such line';
    const check = checks[act.line];
    if (!check) return 'no such line';
    switch (act.act) {
      case 'tap':
        // The first tap was made without seeing the machine's time. It is the one worth keeping.
        check.tapped ??= Math.round(act.t);
        return null;
      case 'right':
        if (check.tapped === undefined) return 'tap first';
        check.answer = { t: check.at, slide: check.slide };
        return null;
      case 'move':
        if (check.tapped === undefined) return 'tap first';
        check.answer = { t: Math.round(act.t), slide: act.slide };
        return null;
      case 'not-sung':
        check.answer = null;
        return null;
      case 'undo':
        delete check.answer;
        return null;
    }
  };

  let saving: Promise<unknown> = Promise.resolve();
  const save = () => {
    const path = join(song.dir, 'checks.json');
    const kept: Checks = {
      checks: checks.filter((check) => check.tapped !== undefined || check.answer !== undefined),
      added,
    };
    const text = `${JSON.stringify({ ...kept, madeOn: madeOn(song) }, null, 1)}\n`;
    const done = saving.then(async () => {
      await writeFile(`${path}.partial`, text);
      await rename(`${path}.partial`, path);
    });
    saving = done.catch(() => {});
    return done;
  };

  return serve(port, async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const json = jsonTo(response);
    if (!fromHere(request)) return json(421, { error: 'not this host' });
    switch (`${request.method} ${new URL(request.url ?? '/', 'http://localhost').pathname}`) {
      case 'GET /':
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(await readFile(PAGE));
        return;
      case 'GET /lines':
        return json(200, state());
      case 'GET /audio.wav':
        return sendSound(join(song.dir, 'audio.wav'), request, response);
      case 'POST /act': {
        if (request.headers['content-type'] !== 'application/json') return json(415, { error: 'JSON only' });
        let text = '';
        for await (const chunk of request) {
          text += String(chunk);
          if (text.length > 10_000) return json(413, { error: 'too much' });
        }
        const act = Act.safeParse(JSON.parse(text));
        const problem = act.success ? apply(act.data) : 'not something to do here';
        if (problem) return json(400, { error: problem });
        await save();
        return json(200, state());
      }
      default:
        return json(404, { error: 'nothing here' });
    }
  });
}
