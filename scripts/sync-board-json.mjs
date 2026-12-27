// Vendor the Board JSON common library from a SHA-pinned Pages version.
// Usage: node scripts/sync-board-json.mjs <full-commit-sha>
// Every module listed in the published manifest is fetched and checked
// against its sha256 before anything is written; any mismatch aborts.
import {createHash} from 'node:crypto';
import {mkdir, rm, writeFile} from 'node:fs/promises';

const BASE = 'https://freddiefujiwara.com/board-json/versions/';
const OUT = new URL('../vendor/board-json/', import.meta.url);
const sha = process.argv[2] ?? '';
if (!/^[0-9a-f]{40}$/.test(sha)) throw Error('usage: sync-board-json.mjs <40-hex commit sha>');

const get = async path => {
  const res = await fetch(`${BASE}${sha}/${path}`, {signal: AbortSignal.timeout(15000)});
  if (!res.ok) throw Error(`${path}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
};
const manifest = JSON.parse(await get('manifest.json'));
if (manifest.commit !== sha || !manifest.hashes) throw Error('manifest commit/hashes mismatch');
const modules = manifest.files.filter(f => f.endsWith('.mjs') && !f.startsWith('demo'));
const files = new Map();
for (const f of modules) {
  if (!/^[a-z-]+\.mjs$/.test(f)) throw Error(`unsafe path ${f}`);
  const buf = await get(f);
  if (createHash('sha256').update(buf).digest('hex') !== manifest.hashes[f]) throw Error(`${f}: sha256 mismatch`);
  files.set(f, buf);
}
await rm(OUT, {recursive: true, force: true});
await mkdir(OUT, {recursive: true});
for (const [f, buf] of files) await writeFile(new URL(f, OUT), buf);
const lock = {commit: sha, source: `${BASE}${sha}/`, hashes: Object.fromEntries(modules.map(f => [f, manifest.hashes[f]]))};
await writeFile(new URL('lock.json', OUT), JSON.stringify(lock, null, 2) + '\n');
console.log(`vendored board-json ${sha.slice(0, 7)}: ${modules.join(', ')}`);
