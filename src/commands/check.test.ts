import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../cli.ts';

/** Run `seeker check` with this `brain`; the "Python" is a script that repeats what it was asked. */
async function check(
  brain: string,
  kept = false,
): Promise<{ code: number; out: string; err: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'seeker-check-'));
  if (kept) await mkdir(join(dir, '.seeker', 'songs'), { recursive: true });
  await writeFile(join(dir, 'python'), '#!/bin/sh\necho "asked: $*"\n', { mode: 0o755 });
  const path = join(dir, 'seeker.config.yaml');
  await writeFile(path, `presenter:\n  kind: memory\naudio:\n  kind: device\nbrain:\n${brain}\n`);
  const out: string[] = [];
  const err: string[] = [];
  const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
  return { code: await main(['check', '--config', path], io), out: out.join('\n'), err: err.join('\n'), dir };
}

describe('seeker check', () => {
  it('reads the songs in the data folder', async () => {
    const { code, out, err, dir } = await check('  kind: ears\n  python: ./python');
    expect(err).toBe('');
    expect(code).toBe(0);
    expect(out).toBe(`asked: -m seeker_ears.check ${join(dir, '.seeker', 'songs')}`);
  });

  it('says so when nothing is kept, and still reads what was kept before', async () => {
    const nothing = await check('  kind: ears\n  python: ./python\n  remember: false');
    expect(nothing.out).toMatch(/remember is false/);
    expect(nothing.out).not.toMatch(/asked/);
    const before = await check('  kind: ears\n  python: ./python\n  remember: false', true);
    expect(before.out).toMatch(/remember is false[\s\S]*asked/);
  });

  it('says so when another brain listens, which keeps nothing', async () => {
    const { code, out } = await check('  kind: scripted');
    expect(code).toBe(0);
    expect(out).toMatch(/Nothing to compare/);
  });
});
