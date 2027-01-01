/** Seeker Sync in Chrome: `node docs/research/web-port/code/serve.mjs`, then http://localhost:8686. Only serves files. */
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OUT, ROOT, setup } from './setup.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT ?? 8686);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };
const PAGE = join(ROOT, 'src/sync/static');
const SHARED = join(ROOT, 'src/console/static');
const FOLDERS = [['/port/', HERE], ['/build/', OUT], ['/examples/', join(ROOT, 'sync/examples')]];

await setup();
createServer((request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname));
  // Threads in WebAssembly need these two.
  const head = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cache-control': 'no-cache' };
  if (path === '/') {
    // Sync's own page as it is, with the engine put in front of it.
    const page = readFileSync(join(PAGE, 'index.html'), 'utf8').replace('<script type="module" src="/app.js">', '<script src="/port/shim.js"></script>\n<script type="module" src="/app.js">');
    return response.writeHead(200, { ...head, 'content-type': 'text/html; charset=utf-8' }).end(page);
  }
  const [prefix, folder] = FOLDERS.find(([start]) => path.startsWith(start)) ?? ['/', ['/listen.js', '/favicon.svg'].includes(path) ? SHARED : PAGE];
  const file = join(folder, path.slice(prefix.length));
  if (path.includes('..') || !existsSync(file) || !statSync(file).isFile()) return response.writeHead(404, head).end();
  response.writeHead(200, { ...head, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-length': statSync(file).size });
  createReadStream(file).pipe(response);
}).listen(PORT, '127.0.0.1', () => console.log(`Seeker Sync in Chrome: http://localhost:${PORT}\nSpeed of the graphics chip: http://localhost:${PORT}/port/gpu.html`));
