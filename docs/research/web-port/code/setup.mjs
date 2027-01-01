/** Fetches what the prototype needs into ~/.cache/seeker-web-port: about 460 MB down, once. Needs uv, tar and zip. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const OUT = join(homedir(), '.cache/seeker-web-port');
const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });

async function unpack(url, folder, sha256) {
  const into = join(OUT, folder);
  if (existsSync(join(into, '.done'))) return;
  console.log(`fetching ${url}`);
  rmSync(into, { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  const data = Buffer.from(await answer.arrayBuffer());
  if (sha256 && createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`${url} is not the file that was tried`);
  const packed = join(into, 'packed');
  writeFileSync(packed, data);
  run('tar', '-xf', packed, '-C', into);
  rmSync(packed);
  writeFileSync(join(into, '.done'), '');
}

export async function setup() {
  mkdirSync(OUT, { recursive: true });
  await unpack('https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz', 'ort', 'bdccdb9fbb9ab537247c0c734e9b1d2b1b338b4f2a09faa58f0dc1cfa27c312c');
  await unpack('https://github.com/pyodide/pyodide/releases/download/314.0.8/pyodide-314.0.8.tar.bz2', 'pyodide', 'ce4ac9b450c22b1cee278ddda7c12ee5b83acb1f967d0675fff189be6739e574');
  await unpack('https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8.tar.bz2', 'parakeet', '17f945007b52ccd8b7200ffc7c5652e9e8e961dfdf479cefcabd06cf5703630b');
  // Sync's own Python, unchanged, and the libraries it uses that are Python alone.
  const site = join(OUT, 'site');
  rmSync(site, { recursive: true, force: true });
  run('uv', 'pip', 'install', '-q', '--no-deps', '--python-version', '3.13', '--target', site,
    'pdfplumber==0.11.11', 'pdfminer.six==20260107', 'wordfreq==3.1.1', 'ftfy==6.3.1', 'langcodes==3.5.2', 'wcwidth==0.9.7', 'locate==1.1.1');
  for (const name of ['ears/seeker_ears', 'sync/seeker_sync'])
    cpSync(join(ROOT, name), join(site, name.split('/')[1]), { recursive: true, filter: (from) => !from.includes('__pycache__') });
  // pdfplumber imports it to draw pages, which nobody asks for here.
  mkdirSync(join(site, 'pypdfium2'));
  writeFileSync(join(site, 'pypdfium2/__init__.py'), '');
  const lists = join(site, 'wordfreq/data');
  for (const name of readdirSync(lists)) if (name.endsWith('.gz') && !/^(large|small)_en\./.test(name)) rmSync(join(lists, name));
  rmSync(join(OUT, 'site.zip'), { force: true });
  execFileSync('zip', ['-qr', '../site.zip', '.'], { cwd: site });
  if (readFileSync(join(OUT, 'site.zip')).length < 1e6) throw new Error('site.zip is too small');
}
