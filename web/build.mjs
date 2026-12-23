// Bundles the demo into web/dist. Run after `npx hardhat build` so the ABI is fresh.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dist = path.join(here, 'dist');

const artifact = JSON.parse(await readFile(path.join(root, 'artifacts/contracts/Paystub.sol/Paystub.json'), 'utf8'));
await writeFile(path.join(here, 'src/paystub.abi.json'), JSON.stringify(artifact.abi, null, 2));
await writeFile(path.join(here, 'src/paystub.bytecode.json'), JSON.stringify({ bytecode: artifact.bytecode }));

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await build({
  entryPoints: [path.join(here, 'src/app.ts')],
  bundle: true,
  format: 'esm',
  splitting: true,
  outdir: dist,
  entryNames: 'app',
  chunkNames: 'chunks/[name]-[hash]',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  loader: { '.wasm': 'binary' },
  define: { 'process.env.NODE_ENV': '"production"' },
  external: ['node:*'],
  logLevel: 'info',
});
for (const f of ['index.html', 'style.css']) await copyFile(path.join(here, f), path.join(dist, f));
await writeFile(path.join(dist, '.nojekyll'), '');
console.log('web/dist ready');
