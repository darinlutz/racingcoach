// Copies CesiumJS's prebuilt runtime (node_modules/cesium/Build/Cesium: Cesium.js, its workers, assets and widget
// CSS) to public/cesium/<version>/ for 3D Track Analysis (src/components/track3d/cesiumLoader.ts), which loads it with
// a script tag rather than bundling it, so Next.js never compiles CesiumJS and pages without the 3D view never load
// it. The version in the path busts caches on upgrade. Run by npm's predev and prebuild; public/cesium is git-ignored.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'node_modules/cesium/package.json'), 'utf8'));
const from = path.join(root, 'node_modules/cesium/Build/Cesium');
const base = path.join(root, 'public/cesium');
const to = path.join(base, pkg.version);

if (existsSync(path.join(to, 'Cesium.js'))) process.exit(0);
mkdirSync(base, { recursive: true });
// Only the current version is kept
for (const old of readdirSync(base)) rmSync(path.join(base, old), { recursive: true, force: true });
for (const item of ['Cesium.js', 'Workers', 'Assets', 'ThirdParty', 'Widgets']) {
  cpSync(path.join(from, item), path.join(to, item), { recursive: true });
}
// The version the loader asks for, so it never has to be typed twice
writeFileSync(path.join(base, 'version.json'), JSON.stringify({ version: pkg.version }));
console.log(`Copied CesiumJS ${pkg.version} to public/cesium/${pkg.version}`);
