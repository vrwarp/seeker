/**
 * Makes the folder `dist`: Seeker Sync for the browser, as files that any web host can serve. Nothing in it runs on
 * the host. Needs uv, for the Python libraries.
 *
 *     pnpm sync:web build        makes it
 *     pnpm sync:web              makes it and serves it on this computer
 */
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { zipSync } from 'fflate';
import { checked, fetched, sha256, speechModel } from './fetch.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '../..');
export const DIST = join(HERE, 'dist');

/** Hosts take files of 25 MB at most, some of them. */
const PART = 20_000_000;
const MODEL_FILES = {
  'model.int8.onnx': '9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a',
  'tokens.txt': '450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10',
};
/** Libraries that are Python alone, in the versions of `sync/uv.lock`. Pyodide brings the others. */
const PURE = ['pdfplumber', 'pdfminer-six', 'wordfreq', 'ftfy', 'langcodes', 'wcwidth', 'locate'];
const PYODIDE = [
  'numpy',
  'pyyaml',
  'pillow',
  'cryptography',
  'cffi',
  'msgpack',
  'regex',
  'charset-normalizer',
];

const files = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();

/** Sync's own Python and what it needs, as one file. Always the same for the same input. */
function site() {
  const lock = readFileSync(join(ROOT, 'sync/uv.lock'), 'utf8');
  const exact = PURE.map((name) => {
    const found = lock.match(new RegExp(`name = "${name}"\\nversion = "([^"]+)"`));
    if (!found) throw new Error(`sync/uv.lock has no ${name}`);
    return `${name}==${found[1]}`;
  });
  const folder = mkdtempSync(join(tmpdir(), 'seeker-site-'));
  try {
    execFileSync(
      'uv',
      ['pip', 'install', '-q', '--no-deps', '--python-version', '3.13', '--target', folder, ...exact],
      { stdio: ['ignore', 'inherit', 'inherit'] },
    );
    for (const name of ['ears/seeker_ears', 'sync/seeker_sync'])
      cpSync(join(ROOT, name), join(folder, name.split('/')[1]), { recursive: true });
    const wanted = files(folder).filter(
      (name) =>
        !/__pycache__|^bin\/|\.npz$|\/(RECORD|direct_url\.json|REQUESTED|INSTALLER|uv_cache\.json)$|^\.lock$/.test(
          name,
        ) &&
        // Of the word lists, only those of English.
        (!/^wordfreq\/data\/.*\.gz$/.test(name) || /\/(large|small)_en\./.test(name)),
    );
    const packed = Object.fromEntries(
      wanted.map((name) => [name, new Uint8Array(readFileSync(join(folder, name)))]),
    );
    // pdfplumber imports it to draw pages, which nobody asks for here.
    packed['pypdfium2/__init__.py'] = new Uint8Array();
    return zipSync(packed, { level: 9, mtime: '2026-01-01T12:00:00' });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Puts files under a path with their fingerprint, so that browsers can keep them for good. */
function keep(name, contents) {
  const print = sha256(
    Object.entries(contents)
      .map(([file, data]) => `${file} ${sha256(data)}`)
      .join('\n'),
  ).slice(0, 12);
  const folder = `big/${name}-${print}/`;
  mkdirSync(join(DIST, folder), { recursive: true });
  for (const [file, data] of Object.entries(contents)) writeFileSync(join(DIST, folder, file), data);
  return folder;
}

const readAll = (folder, names) =>
  Object.fromEntries(names.map((name) => [name, readFileSync(join(folder, name))]));

/** The files of these packages and of all they need. */
function packagesOf(folder) {
  const { packages } = JSON.parse(readFileSync(join(folder, 'pyodide-lock.json'), 'utf8'));
  const found = new Set();
  const add = (name) => {
    const one = packages[name.toLowerCase().replaceAll('_', '-')] ?? packages[name];
    if (!one) throw new Error(`Pyodide has no ${name}`);
    if (found.has(one.file_name)) return;
    found.add(one.file_name);
    one.depends.forEach(add);
  };
  PYODIDE.forEach(add);
  return [...found];
}

export async function build() {
  const [ort, pyodide, parakeet] = [await fetched('ort'), await fetched('pyodide'), await speechModel()];
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });

  const model = checked(join(parakeet, 'model.int8.onnx'), MODEL_FILES['model.int8.onnx']);
  const parts = [];
  const packed = { 'tokens.txt': checked(join(parakeet, 'tokens.txt'), MODEL_FILES['tokens.txt']) };
  for (let at = 0; at < model.length; at += PART) {
    const piece = model.subarray(at, at + PART);
    const name = `model-${parts.length}.bin`; // not .gz, or some hosts unpack it on the way
    packed[name] = gzipSync(piece, { level: 9 });
    parts.push({ name, at, bytes: piece.length, packed: packed[name].length });
  }
  const manifest = {
    model: { folder: keep('parakeet', packed), bytes: model.length, parts },
    runtime: keep(
      'onnxruntime',
      readAll(ort, [
        'ort.jspi.bundle.min.mjs',
        'ort-wasm-simd-threaded.jspi.mjs',
        'ort-wasm-simd-threaded.jspi.wasm',
      ]),
    ),
    // For browsers without JSPI, such as those of iPhones: the processor alone.
    plain: keep(
      'onnxruntime-plain',
      readAll(ort, ['ort.wasm.bundle.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']),
    ),
    python: keep(
      'pyodide',
      readAll(pyodide, [
        'pyodide.mjs',
        'pyodide.asm.mjs',
        'pyodide.asm.wasm',
        'python_stdlib.zip',
        'pyodide-lock.json',
        ...packagesOf(pyodide),
      ]),
    ),
  };
  writeFileSync(join(DIST, 'manifest.json'), JSON.stringify(manifest));

  // Sync's own page, as it is, with other paths: it may lie in a folder of the host.
  const page = join(ROOT, 'src/sync/static');
  const shared = join(ROOT, 'src/console/static');
  const html = readFileSync(join(page, 'index.html'), 'utf8')
    .replace(
      '<script type="module" src="/app.js"></script>',
      '<script type="module" src="./main.js"></script>',
    )
    .replace(
      '<link rel="stylesheet" href="/style.css">',
      '<link rel="stylesheet" href="./style.css">\n<link rel="stylesheet" href="./panel.css">\n<link rel="manifest" href="./app.webmanifest">\n<link rel="apple-touch-icon" href="./icon-apple.png">',
    )
    .replace('href="/favicon.svg"', 'href="./favicon.svg"');
  if (!html.includes('./main.js') || !html.includes('./panel.css') || /(src|href)="\//.test(html))
    throw new Error('The page of Seeker Sync has changed: see build.mjs');
  writeFileSync(join(DIST, 'index.html'), html);
  for (const name of ['app.js', 'style.css']) cpSync(join(page, name), join(DIST, name));
  for (const name of ['listen.js', 'favicon.svg']) cpSync(join(shared, name), join(DIST, name));
  for (const name of readdirSync(join(HERE, 'src')))
    if (name !== 'sw.js') cpSync(join(HERE, 'src', name), join(DIST, name));
  for (const name of ['graph16.onnx.gz', 'graph32.onnx.gz', 'weights.json'])
    cpSync(join(HERE, 'model', name), join(DIST, name.replace('.gz', '.bin')));
  cpSync(join(HERE, 'glue.py'), join(DIST, 'glue.py'));
  cpSync(join(HERE, 'icons'), DIST, { recursive: true });
  writeFileSync(
    join(DIST, 'pwa-install.js'),
    readFileSync(join(await fetched('install'), 'pwa-install.bundle.js'), 'utf8').replace(
      /\n\/\/# sourceMappingURL=.*/,
      '',
    ),
  );
  mkdirSync(join(DIST, 'example'));
  for (const name of ['lost-sheep.txt', 'lost-sheep.slides.txt', 'speaker.yaml'])
    cpSync(join(ROOT, 'sync/examples', name), join(DIST, 'example', name));
  writeFileSync(join(DIST, 'site.zip'), site());
  writeFileSync(
    join(DIST, 'app.webmanifest'),
    JSON.stringify({
      name: 'Seeker Sync',
      short_name: 'Seeker Sync',
      description: 'Shows where in the script the speaker is.',
      start_url: './',
      display: 'standalone',
      background_color: '#0b0b0b',
      theme_color: '#191919',
      icons: [
        { src: './icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: './icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: './icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        { src: './favicon.svg', sizes: 'any', type: 'image/svg+xml' },
      ],
    }),
  );
  // For hosts that read it, such as Cloudflare Pages and Netlify. Elsewhere the service worker does it.
  writeFileSync(
    join(DIST, '_headers'),
    '/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n',
  );

  const app = files(DIST).filter((name) => !name.startsWith('big/') && !name.startsWith('_'));
  const version = sha256(
    app.map((name) => `${name} ${sha256(readFileSync(join(DIST, name)))}`).join('\n') +
      readFileSync(join(HERE, 'src/sw.js')),
  ).slice(0, 12);
  const worker = readFileSync(join(HERE, 'src/sw.js'), 'utf8')
    .replace('@VERSION@', version)
    .replace("'@FILES@'", JSON.stringify(['./', ...app]))
    .replace(
      "'@BIG@'",
      JSON.stringify([manifest.model.folder, manifest.runtime, manifest.plain, manifest.python]),
    );
  writeFileSync(join(DIST, 'sw.js'), worker);
  writeFileSync(join(DIST, 'version.txt'), version);

  const size = files(DIST).reduce((sum, name) => sum + statSync(join(DIST, name)).size, 0);
  console.log(
    `sync/web/dist: ${files(DIST).length} files, ${(size / 1e6).toFixed(0)} MB, version ${version}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'build' || !existsSync(join(DIST, 'sw.js')) || !process.argv.includes('--as-built'))
    await build();
  if (process.argv[2] !== 'build')
    await (await import('./serve.mjs')).serve({ port: Number(process.env.PORT ?? 8686) });
}
