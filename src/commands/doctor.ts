/** `seeker doctor`: check every piece before the service, without changing a slide or opening a billed session. */

import { execFile } from 'node:child_process';
import { access, constants, mkdir } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { buildEars, buildPlan, buildPresenter, buildSermon, buildSpeaker, deckItems } from '../app/build.ts';
import { getModel } from '../brain/live/http.ts';
import { probeLiveSocket } from '../brain/live/reach.ts';
import type { Io } from '../cli.ts';
import { loadConfig } from '../config/config.ts';
import { checkScreen } from '../core/screen.ts';
import type { Cue, Deck, Presenter, SpeakerFollower } from '../core/types.ts';
import type { PlanDraft } from '../plan/index.ts';
import { describeOrder, itemForDeck, runningOrder } from '../plan/running-order.ts';

/**
 * Hold the words on screen against the slide the presenter says is showing. A presenter that counts its slides
 * differently from the list it hands out (ProPresenter with an arrangement selected) is found here, before a
 * service, as long as a slide with words is up.
 */
export async function slideNumbers(
  presenter: Presenter,
  deck: Deck,
): Promise<{ level: 'ok' | 'FAIL' | 'note'; detail: string } | null> {
  if (!presenter.screenText) return null;
  const index = deck.currentIndex;
  if (index === null) {
    return {
      level: 'note',
      detail:
        'not checked, because no slide of the live deck is on screen. Show a slide with words and run this again',
    };
  }
  const cues: Cue[] = deck.slides
    .filter((slide) => slide.text.trim() !== '')
    .map((slide) => ({ index: slide.index, label: slide.label, text: slide.text, match: 'verbatim' }));
  const result = checkScreen(cues, index, (await presenter.screenText()) ?? '');
  if (result.verdict === 'match') {
    return { level: 'ok', detail: `the words on screen are those of slide ${index + 1}, as reported` };
  }
  if (result.verdict === 'mismatch') {
    return {
      level: 'FAIL',
      detail:
        `the presenter reports slide ${index + 1}, but the words on screen are those of slide ${result.shows + 1} in its ` +
        'list. Its slide numbers do not match its list (an arrangement or a hidden slide can do this), so Seeker would ' +
        'show wrong slides in this deck',
    };
  }
  return {
    level: 'note',
    detail:
      'could not be checked on this slide (few or no words on screen). Show a slide with words and run this again',
  };
}

export async function doctorCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseArgs({ args: [...argv], options: { config: { type: 'string', short: 'c' } } });
  let failures = 0;
  const pass = (what: string, detail: string) => io.out(`  ok    ${what}: ${detail}`);
  const fail = (what: string, detail: string) => {
    failures += 1;
    io.out(`  FAIL  ${what}: ${detail}`);
  };

  const config = await loadConfig(values.config ?? 'seeker.config.yaml');
  pass('configuration', 'valid');

  const draft = await buildPlan(config).catch((error: Error) => {
    fail('plan', error.message);
    return null;
  });
  if (draft) {
    const ready = draft.plan.items.filter((item) => item.cues.length > 0).length;
    pass(
      'plan',
      draft.plan.items.length === 0
        ? 'none: following whatever the presenter has live'
        : `"${draft.plan.title}", ${draft.plan.items.length} items (${ready} with slides, ${draft.pending.length} taking theirs from the presenter)`,
    );
    for (const warning of draft.warnings ?? []) io.out(`  note  plan: ${warning}`);
  }

  try {
    await mkdir(config.data, { recursive: true });
    await access(config.data, constants.W_OK);
    pass('data folder', config.data);
  } catch (error) {
    fail('data folder', `${config.data} is not writable: ${(error as Error).message}`);
  }

  const needsFfmpeg =
    config.audio.kind === 'device' ||
    config.audio.kind === 'url' ||
    (config.audio.kind === 'file' && !/\.(pcm|raw|wave?)$/i.test(config.audio.path));
  if (needsFfmpeg) {
    const version = await new Promise<string | null>((resolve) => {
      execFile('ffmpeg', ['-version'], (error, stdout) =>
        resolve(error ? null : (stdout.split('\n')[0] ?? 'found')),
      );
    });
    if (version) pass('ffmpeg', version);
    else fail('ffmpeg', 'not found on the PATH; it is needed to capture or decode this audio');
  }
  if (config.audio.kind === 'file') {
    try {
      await access(config.audio.path, constants.R_OK);
      pass('audio file', config.audio.path);
    } catch {
      fail('audio file', `${config.audio.path} cannot be read`);
    }
  } else {
    pass(
      'audio',
      config.audio.kind === 'device'
        ? `device ${config.audio.device ?? '(system default)'}`
        : config.audio.kind,
    );
  }

  if (config.brain.kind === 'duplex1') {
    const endpoint = {
      apiKey: config.brain.apiKey,
      ...(config.brain.baseUrl ? { baseUrl: config.brain.baseUrl } : {}),
    };
    try {
      const model = await getModel(endpoint, config.brain.model);
      const name = typeof model['displayName'] === 'string' ? model['displayName'] : config.brain.model;
      pass('Gemini API', `the key is accepted and ${name} is offered to it`);
    } catch (error) {
      fail('Gemini API', (error as Error).message);
    }
    // The key working over HTTPS does not mean a WebSocket gets through: a proxy may drop the upgrade. The
    // socket is opened and closed again with nothing sent, so no session is created or billed.
    try {
      await probeLiveSocket(endpoint);
      pass('Live API WebSocket', 'a WebSocket reaches the live endpoint');
    } catch (error) {
      fail('Live API WebSocket', (error as Error).message);
    }
  } else if (config.brain.kind === 'ears') {
    const ears = buildEars(config.brain);
    try {
      const { device, loadMs } = await ears.ready();
      pass(
        'listener',
        `runs on this computer (${device}); the model loads in ${(loadMs / 1000).toFixed(1)} s${config.brain.wholeService ? ', the word recognizer with it' : ''}`,
      );
      if (device === 'cpu')
        io.out('  note  listener: without a graphics chip it is too slow to follow a song');
    } catch (error) {
      fail('listener', `${(error as Error).message}. See ears/README.md`);
    }
    ears.close();
  } else {
    pass('brain', 'scripted (no model)');
  }

  if (draft) {
    try {
      const presenter = buildPresenter(config.presenter, draft.plan);
      const info = await presenter.connect();
      const deck = await presenter.activeDeck();
      pass(
        'presenter',
        `${info.description}; ${deck ? `live deck "${deck.title}" with ${deck.slides.length} slides${deck.currentIndex === null ? '' : `, showing slide ${deck.currentIndex + 1}`}` : 'no deck is live'}`,
      );
      // The in-memory presenter shows Seeker's own list, so its numbers cannot differ from it.
      const numbers = deck && presenter.driver !== 'memory' ? await slideNumbers(presenter, deck) : null;
      if (numbers?.level === 'ok') pass('slide numbers', numbers.detail);
      else if (numbers?.level === 'FAIL') fail('slide numbers', numbers.detail);
      else if (numbers) io.out(`  note  slide numbers: ${numbers.detail}`);
      if (config.brain.kind === 'ears' && config.brain.wholeService) {
        const whole = await wholeService(presenter, draft);
        if (whole.level === 'ok') pass('whole service', whole.detail);
        else fail('whole service', whole.detail);
        for (const note of whole.notes) io.out(`  note  whole service: ${note}`);
        if (config.brain.announcements) {
          const speaker = buildSpeaker(config.brain.announcements, presenter, config.data);
          const slides = await announcementSlides(presenter, draft, speaker);
          if (slides.level === 'ok') pass('announcement slides', slides.detail);
          else if (slides.level === 'FAIL') fail('announcement slides', slides.detail);
          else io.out(`  note  announcement slides: ${slides.detail}`);
        }
        if (config.brain.sermon) {
          const slides = await sermonSlides(
            presenter,
            draft,
            buildSermon(config.brain.sermon, presenter, config.data),
          );
          if (slides.level === 'ok') pass('sermon slides', slides.detail);
          else fail('sermon slides', slides.detail);
        }
      }
      await presenter.close();
    } catch (error) {
      fail('presenter', (error as Error).message);
    }
  }

  io.out(
    failures === 0 ? '\nEverything checks out.' : `\n${failures} problem${failures === 1 ? '' : 's'} to fix.`,
  );
  return failures === 0 ? 0 : 1;
}

/** Whether the running order says enough to follow the whole service, and how Seeker reads it. */
export async function wholeService(
  presenter: Presenter,
  draft: PlanDraft,
): Promise<{ level: 'ok' | 'FAIL'; detail: string; notes: string[] }> {
  if (!presenter.runningOrder) {
    const detail = `${presenter.driver} does not tell Seeker its running order: only the song that is open will be followed`;
    return { level: 'FAIL', detail, notes: [] };
  }
  const items = deckItems(draft);
  const order = runningOrder(await presenter.runningOrder(), (deck) =>
    itemForDeck(draft.plan, deck, items, true),
  );
  if (order.songs.length === 0)
    return { level: 'FAIL', detail: 'the running order has no songs Seeker can follow', notes: order.notes };
  return { level: 'ok', detail: describeOrder(order), notes: order.notes };
}

/** Whether the slides of the sermon can be followed: a key, and pictures. Nothing is sent. */
export async function sermonSlides(
  presenter: Presenter,
  draft: PlanDraft,
  speaker: Pick<SpeakerFollower, 'check'>,
): Promise<{ level: 'ok' | 'FAIL'; detail: string }> {
  const items = deckItems(draft);
  const order = runningOrder((await presenter.runningOrder?.()) ?? [], (deck) =>
    itemForDeck(draft.plan, deck, items, true),
  );
  const deck = order.parts.get('sermon');
  if (!deck) return { level: 'FAIL', detail: 'the running order has no sermon to follow' };
  try {
    const has = await speaker.check(deck);
    const detail = `"${deck.title}": ${has}. An experiment that is often wrong. The slides and the sermon are sent to Anthropic; the key was not tried`;
    return { level: 'ok', detail };
  } catch (error) {
    return { level: 'FAIL', detail: (error as Error).message };
  }
}

/** Whether the slides of the announcements can be followed: a key, and pictures. Nothing is sent. */
export async function announcementSlides(
  presenter: Presenter,
  draft: PlanDraft,
  speaker: Pick<SpeakerFollower, 'check'>,
): Promise<{ level: 'ok' | 'FAIL' | 'note'; detail: string }> {
  const items = deckItems(draft);
  const order = runningOrder((await presenter.runningOrder?.()) ?? [], (deck) =>
    itemForDeck(draft.plan, deck, items, true),
  );
  const deck = order.parts.get('announcements');
  if (!deck) return { level: 'note', detail: 'the running order has no announcements to follow' };
  try {
    const has = await speaker.check(deck, order.parts.get('sermon'));
    const detail = `"${deck.title}": ${has}. The slides and what is said then are sent to Anthropic; the key was not tried`;
    return { level: 'ok', detail };
  } catch (error) {
    return { level: 'FAIL', detail: (error as Error).message };
  }
}
