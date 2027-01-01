import { mkdir, copyFile, readdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.ico': 'image/x-icon',
  '.csv': 'text/csv; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.py': 'text/plain', '.ps1': 'text/plain', '.sh': 'text/plain',
};

const assets = {};
async function collect(dir, prefix) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue;
    const path = join(dir, entry.name);
    const url = prefix + '/' + entry.name;
    if (url === '/server') continue; // this script's own output
    if (entry.isDirectory()) await collect(path, url);
    else assets[url] = [types[extname(path)] ?? 'application/octet-stream', (await readFile(path)).toString('base64')];
  }
}

await collect('dist', '');
await mkdir('dist/server', { recursive: true });
await copyFile('worker/index.js', 'dist/server/index.js');
await copyFile('worker/api.js', 'dist/server/api.js');
await copyFile('worker/agentTools.js', 'dist/server/agentTools.js');
await copyFile('worker/advisorRelay.js', 'dist/server/advisorRelay.js');
await writeFile('dist/server/assets.js', 'export default ' + JSON.stringify(assets) + ';\n');
