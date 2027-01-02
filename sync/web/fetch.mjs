/** What the app is made of besides Seeker's own files. Each is fetched once and only used if it is the one that was tried. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const CACHE = join(homedir(), '.cache/seeker-sync-web');
const MODEL = 'sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8';

const SOURCES = {
  ort: {
    url: 'https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz',
    sha256: 'bdccdb9fbb9ab537247c0c734e9b1d2b1b338b4f2a09faa58f0dc1cfa27c312c',
    inside: 'package/dist',
  },
  install: {
    url: 'https://registry.npmjs.org/@khmyznikov/pwa-install/-/pwa-install-0.7.0.tgz',
    sha256: '3d338a8bc8d1bf5067527a1b87de70c21b66ce24c484f983cf3c4d9c05c9f6b4',
    inside: 'package/dist',
  },
  pyodide: {
    url: 'https://github.com/pyodide/pyodide/releases/download/314.0.8/pyodide-314.0.8.tar.bz2',
    sha256: 'ce4ac9b450c22b1cee278ddda7c12ee5b83acb1f967d0675fff189be6739e574',
    inside: 'pyodide',
  },
  parakeet: {
    url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8.tar.bz2',
    sha256: '17f945007b52ccd8b7200ffc7c5652e9e8e961dfdf479cefcabd06cf5703630b',
    inside: MODEL,
  },
};

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** The folder with its files, unpacked. */
export async function fetched(name) {
  const { url, sha256: expected, inside } = SOURCES[name];
  const folder = join(CACHE, `${name}-${expected.slice(0, 12)}`);
  if (!existsSync(folder)) {
    console.log(`Fetching ${url}`);
    const answer = await fetch(url);
    if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
    const data = Buffer.from(await answer.arrayBuffer());
    if (sha256(data) !== expected) throw new Error(`${url} is not the file that was expected`);
    const part = `${folder}.part`;
    rmSync(part, { recursive: true, force: true });
    mkdirSync(part, { recursive: true });
    writeFileSync(join(part, 'packed'), data);
    execFileSync('tar', ['-xf', join(part, 'packed'), '-C', part]);
    rmSync(join(part, 'packed'));
    renameSync(part, folder);
  }
  return join(folder, inside);
}

/** A model that Seeker's listener has fetched already is the same one. */
export async function speechModel() {
  const known = join(homedir(), '.cache/seeker-ears', MODEL);
  return existsSync(join(known, 'model.int8.onnx')) ? known : fetched('parakeet');
}

export function checked(file, expected) {
  const data = readFileSync(file);
  if (sha256(data) !== expected) throw new Error(`${file} is not the file that was expected`);
  return data;
}
