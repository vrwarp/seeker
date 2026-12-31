import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildLookBack, buildPieces, communionToday, earsArguments } from '../app/build.ts';
import { ConfigError, loadConfig, parseConfig, substituteEnv } from './config.ts';

const env = { GEMINI_API_KEY: 'key-123', ORDO_PIN: '246810' };
const minimal = { brain: { kind: 'duplex1', apiKey: '${GEMINI_API_KEY}' } };

describe('parseConfig', () => {
  it('fills in every default from a minimal file', () => {
    const config = parseConfig(minimal, '/srv/seeker', env);
    expect(config).toEqual({
      audio: { kind: 'device' },
      brain: {
        kind: 'duplex1',
        apiKey: 'key-123',
        model: 'gemini-live-duplex-1',
        thinkingLevel: 'low',
        profile: { style: 'callout', backchannel: 'default', interruption: 'default' },
        stallSeconds: 45,
      },
      follower: 'tracker',
      timekeeper: 'at-slide-end',
      sync: { port: 8585 },
      presenter: { kind: 'propresenter', host: '127.0.0.1', protocol: 'http', timeoutMs: 2000 },
      engine: {
        armed: false,
        yieldMs: 5000,
        maxJump: null,
        reconcileMs: 1000,
        trackerAutofire: true,
        trackerConfidence: 0.9,
        trackerMargin: 0.08,
        advanceAtSlideEnd: true,
        nextSong: true,
        followPresenter: true,
        maxSessionMinutes: 180,
      },
      copilot: { model: null },
      console: { enabled: true, host: '127.0.0.1', port: 8484, token: '' },
      journal: { verbose: false, recordAudio: false },
      data: '/srv/seeker/.seeker',
    });
  });

  it('swaps every piece by name', () => {
    const config = parseConfig(
      {
        plan: 'sunday.yaml',
        audio: { kind: 'file', path: 'rec/service.wav', pace: 'fast' },
        brain: { kind: 'scripted', script: 'timeline.yaml' },
        presenter: { kind: 'ordo', url: 'http://op.localhost:8080', pin: '${ORDO_PIN}' },
        copilot: { model: 'google/gemini-flash-latest' },
        engine: { armed: true, maxJump: 2 },
        data: '/var/seeker',
      },
      '/srv/seeker',
      env,
    );
    expect(config.plan).toBe('/srv/seeker/sunday.yaml');
    expect(config.audio).toEqual({
      kind: 'file',
      path: '/srv/seeker/rec/service.wav',
      pace: 'fast',
      loop: false,
      startMs: 0,
    });
    expect(config.brain).toEqual({ kind: 'scripted', script: '/srv/seeker/timeline.yaml' });
    expect(config.presenter).toEqual({ kind: 'ordo', url: 'http://op.localhost:8080', pin: '246810' });
    expect(config.copilot.model).toBe('google/gemini-flash-latest');
    expect(config.engine).toMatchObject({ armed: true, maxJump: 2, yieldMs: 5000 });
    expect(config.data).toBe('/var/seeker');
  });

  it('rejects a misspelt key, naming it', () => {
    expect(() => parseConfig({ ...minimal, engine: { armd: true } }, '/x', env)).toThrow(/engine: .*armd/s);
    expect(() => parseConfig({ ...minimal, presentr: {} }, '/x', env)).toThrow(/presentr/);
  });

  it('rejects a piece that does not exist, and a missing brain', () => {
    expect(() => parseConfig({ brain: { kind: 'gpt-live' } }, '/x', env)).toThrow(ConfigError);
    expect(() => parseConfig({}, '/x', env)).toThrow(/brain/);
    expect(() => parseConfig(null, '/x', env)).toThrow(/brain/);
  });

  it('names the followers and timekeepers there are when asked for one there is not', () => {
    expect(() => parseConfig({ ...minimal, follower: 'crystal-ball' }, '/x', env)).toThrow(
      'follower: there is no follower "crystal-ball"; there is tracker',
    );
    expect(() => parseConfig({ ...minimal, timekeeper: 'metronome' }, '/x', env)).toThrow(
      'timekeeper: there is no timekeeper "metronome"; there is at-slide-end',
    );
  });

  it('says which environment variable is missing and where it was asked for', () => {
    expect(() => parseConfig(minimal, '/x', {})).toThrow(
      'brain.apiKey refers to ${GEMINI_API_KEY}, but that environment variable is not set',
    );
  });

  it('refuses to open the console to the network without a token', () => {
    const open = { ...minimal, console: { host: '0.0.0.0' } };
    expect(() => parseConfig(open, '/x', env)).toThrow(/console\.token/);
    expect(
      parseConfig({ ...minimal, console: { host: '0.0.0.0', token: 's3cret' } }, '/x', env).console.host,
    ).toBe('0.0.0.0');
    expect(
      parseConfig({ ...minimal, console: { host: '0.0.0.0', enabled: false } }, '/x', env).console.enabled,
    ).toBe(false);
  });
});

describe('the Duplex 1 brain settings', () => {
  const brain = (extra: Record<string, unknown>) => ({ brain: { ...minimal.brain, ...extra } });

  it('offers the quiet steering blocks and not the ones that ask the model to chime in', () => {
    const quiet = parseConfig(brain({ profile: { backchannel: 'low', interruption: 'low' } }), '/x', env);
    expect(quiet.brain).toMatchObject({
      profile: { style: 'callout', backchannel: 'low', interruption: 'low' },
    });
    // Seeker's instruction tells the model to say nothing but slide numbers; `high` would contradict it.
    expect(() => parseConfig(brain({ profile: { backchannel: 'high' } }), '/x', env)).toThrow(
      /brain\.profile\.backchannel/,
    );
    expect(() => parseConfig(brain({ profile: { interruption: 'high' } }), '/x', env)).toThrow(
      /brain\.profile\.interruption/,
    );
  });

  it('takes extra generation_config fields and the stall check as given', () => {
    const config = parseConfig(
      brain({ stallSeconds: 0, generationConfig: { transcription_config: { language_codes: ['en-US'] } } }),
      '/x',
      env,
    );
    expect(config.brain).toMatchObject({
      stallSeconds: 0,
      generationConfig: { transcription_config: { language_codes: ['en-US'] } },
    });
    expect(() => parseConfig(brain({ stallSeconds: -1 }), '/x', env)).toThrow(/brain\.stallSeconds/);
  });
});

describe('substituteEnv', () => {
  it('replaces variables inside strings, at any depth, and leaves everything else alone', () => {
    expect(
      substituteEnv(
        { a: ['x-${ONE}-y', 2, null], b: { c: '${TWO}${ONE}' }, d: true },
        { ONE: '1', TWO: '2' },
      ),
    ).toEqual({
      a: ['x-1-y', 2, null],
      b: { c: '21' },
      d: true,
    });
    expect(substituteEnv('$NOT_A_REFERENCE ${also not}', {})).toBe('$NOT_A_REFERENCE ${also not}');
  });
});

describe('loadConfig', () => {
  it('reads a YAML file and resolves paths against its folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'seeker-config-'));
    try {
      const path = join(dir, 'seeker.config.yaml');
      await writeFile(
        path,
        'plan: plans/sunday.yaml\nbrain:\n  kind: duplex1\n  apiKey: ${GEMINI_API_KEY}\n',
      );
      const config = await loadConfig(path, env);
      expect(config.plan).toBe(join(dir, 'plans/sunday.yaml'));
      expect(config.data).toBe(join(dir, '.seeker'));

      await writeFile(path, 'brain: [unclosed');
      await expect(loadConfig(path, env)).rejects.toThrow(/not valid YAML/);
      await expect(loadConfig(join(dir, 'missing.yaml'), env)).rejects.toThrow(
        /There is no configuration file/,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('the example files', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));

  it('seeker.config.example.yaml is a valid configuration that spells out the defaults', async () => {
    const example = await loadConfig(join(root, 'seeker.config.example.yaml'), env);
    const defaults = parseConfig(minimal, root, env);
    expect(example).toEqual({
      ...defaults,
      plan: join(root, 'service.yaml'),
      presenter: { ...defaults.presenter, port: 50001 },
    });
  });

  it('the rehearsal example is a valid configuration', async () => {
    const config = await loadConfig(join(root, 'examples/rehearsal/seeker.config.yaml'), {});
    expect(config).toMatchObject({
      brain: { kind: 'scripted' },
      presenter: { kind: 'memory' },
      audio: { kind: 'synthetic' },
    });
  });
});

describe('listening on this computer', () => {
  it('needs no key and nothing else', () => {
    const config = parseConfig({ brain: { kind: 'ears' } }, '/etc/seeker', {});
    expect(config.brain).toEqual({ kind: 'ears' });
  });

  it('remembers songs unless told not to', () => {
    const config = parseConfig({ brain: { kind: 'ears', remember: false } }, '/etc/seeker', {});
    expect(config.brain).toEqual({ kind: 'ears', remember: false });
  });

  it('takes paths from the configuration file, and a bare python from the PATH', () => {
    const paths = (python: string, model: string) =>
      parseConfig({ brain: { kind: 'ears', python, model } }, '/etc/seeker', {}).brain;
    expect(paths('venv/bin/python', 'model')).toMatchObject({
      python: '/etc/seeker/venv/bin/python',
      model: '/etc/seeker/model',
    });
    expect(paths('python3', '~/model')).toMatchObject({ python: 'python3', model: '~/model' });
  });

  it('takes a second look at the slide unless told not to', () => {
    const args = (more: object) => {
      const config = parseConfig({ brain: { kind: 'ears', ...more } }, '/etc/seeker', {}).brain;
      return config.kind === 'ears' ? earsArguments(config) : [];
    };
    expect(args({ wholeService: true })).toContain('--service');
    expect(args({ wholeService: true })).not.toContain('--no-watcher');
    expect(args({ wholeService: true, watcher: true })).not.toContain('--no-watcher');
    expect(args({ wholeService: true, watcher: false })).toContain('--no-watcher');
    expect(args({ watcher: false })).not.toContain('--no-watcher');
    expect(args({ wholeService: true })).not.toContain('--second-ear');
    expect(args({ secondEar: true })).not.toContain('--second-ear');
    expect(args({ wholeService: true, secondEar: true })).toContain('--second-ear');
  });

  describe('the slides of the announcements', () => {
    const brain = (announcements: object, more: object = { wholeService: true }) =>
      parseConfig({ brain: { kind: 'ears', ...more, announcements } }, '/etc/seeker', {}).brain;

    it('are followed only when the file says so, with a key from elsewhere and little money', () => {
      const without = parseConfig({ brain: { kind: 'ears', wholeService: true } }, '/etc/seeker', {});
      expect(without.brain).toEqual({ kind: 'ears', wholeService: true });
      expect(brain({})).toMatchObject({
        announcements: { keyEnv: 'ANTHROPIC_API_KEY', maxUsd: 0.25, withoutPictures: 'leave' },
      });
    });

    it('take paths from the configuration file', () => {
      expect(brain({ keyFile: 'key', pictures: 'slides' })).toMatchObject({
        announcements: { keyFile: '/etc/seeker/key', pictures: '/etc/seeker/slides' },
      });
    });

    it('do not take the key itself, and do not repeat it', () => {
      const pasted = () => brain({ keyEnv: 'made-up-key-0' });
      expect(pasted).toThrow('the name of an environment variable, not the key itself');
      expect(pasted).not.toThrow('made-up-key-0');
    });

    it('need the whole service', () => {
      expect(() => brain({}, {})).toThrow('needs brain.wholeService: true');
    });

    it('are given to the engine only then', async () => {
      const presenter = { presenter: { kind: 'ordo', url: 'http://op.localhost:1', pin: '1' } };
      const pieces = (more: object) =>
        buildPieces(
          parseConfig(
            { ...presenter, brain: { kind: 'ears', python: '/no/python', wholeService: true, ...more } },
            '/etc/seeker',
            {},
          ),
        );
      expect((await pieces({})).speaker).toBeUndefined();
      const { speaker } = await pieces({ announcements: { maxUsd: 0.1 } });
      expect(speaker?.follows('announcements')).toBe(true);
      expect(speaker?.follows('sermon')).toBe(false);
    });
  });

  describe('looking back at songs', () => {
    const presenter = { kind: 'ordo', url: 'http://op.localhost:1', pin: '1' };
    const parse = (more: object) =>
      parseConfig({ presenter, brain: { kind: 'ears', python: '/no/python', ...more } }, '/etc/seeker', {});

    it('is off unless the file says so, and has a key and money of its own', () => {
      expect(parse({ wholeService: true }).brain).not.toHaveProperty('lookBack');
      expect(parse({ wholeService: true, lookBack: { keyFile: 'key' } }).brain).toMatchObject({
        lookBack: { keyFile: '/etc/seeker/key', maxUsd: 0.25 },
      });
    });

    it('needs the whole service, and what is kept of the songs', () => {
      expect(() => parse({ lookBack: {} })).toThrow('needs brain.wholeService');
      expect(() => parse({ wholeService: true, remember: false, lookBack: {} })).toThrow('remember');
    });

    it('leaves an order alone that is written in the plan file', () => {
      const config = { keyEnv: 'KEY', maxUsd: 0.25 };
      const item = (id: string, more: object = {}) => ({
        ...{ id, kind: 'song' as const, title: id, cues: [] },
        ...more,
      });
      const items = [item('a'), item('b'), item('c', { arrangement: ['Verse 1'] })];
      const pending = [{ itemId: 'a' }, { itemId: 'b', arrangement: ['Verse 1', 'Chorus'] }];
      const lookBack = buildLookBack(config, { plan: { id: 'p', title: 'p', items }, pending }, '/data');
      expect(['a', 'b', 'c', 'from-the-presenter'].map((id) => lookBack.wants(id))).toEqual([
        ...[true, false],
        ...[false, true],
      ]);
    });
  });

  describe('the slides of the sermon', () => {
    const presenter = { kind: 'ordo', url: 'http://op.localhost:1', pin: '1' };
    const parse = (sermon: object, more: object = { wholeService: true }) =>
      parseConfig(
        { presenter, brain: { kind: 'ears', python: '/no/python', ...more, sermon } },
        '/etc/seeker',
        {},
      );

    it('are followed only when the file says so, apart from the announcements', async () => {
      const { speaker } = await buildPieces(parse({}));
      expect(speaker?.follows('sermon')).toBe(true);
      expect(speaker?.follows('announcements')).toBe(false);
      const both = await buildPieces(parse({}, { wholeService: true, announcements: {} }));
      expect(both.speaker?.follows('sermon')).toBe(true);
      expect(both.speaker?.follows('announcements')).toBe(true);
    });

    it('have a key and money of their own, and need the whole service', () => {
      expect(parse({ keyFile: 'key', pictures: 'slides', maxUsd: 0.1 }).brain).toMatchObject({
        sermon: { keyFile: '/etc/seeker/key', pictures: '/etc/seeker/slides', maxUsd: 0.1 },
      });
      expect(() => parse({}, {})).toThrow('brain.sermon needs brain.wholeService: true');
    });
  });

  it('follows whole services when asked, with communion on first Sundays', () => {
    const brain = (more: object) =>
      parseConfig({ brain: { kind: 'ears', ...more } }, '/etc/seeker', {}).brain;
    const both = brain({ wholeService: true, communionOnFirstSundays: true });
    expect(both).toMatchObject({ wholeService: true, communionOnFirstSundays: true });
    expect(communionToday(both, new Date(2026, 11, 6))).toBe(true);
    expect(communionToday(both, new Date(2026, 11, 13))).toBe(false);
    expect(communionToday(both, new Date(2026, 11, 7))).toBe(false); // a Monday
    expect(communionToday(brain({}), new Date(2026, 11, 6))).toBe(false);
  });
});
