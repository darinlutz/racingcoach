// Renders the extension's toolbar icons: the site's red badge with lucide's Flag, as in src/components/Brand.tsx.
// Run from the repository root: node browser-extension/vrs-importer/icons/generate.mjs
import sharp from 'sharp';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const svg = (size) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">
  <rect width="24" height="24" rx="5" fill="#e11d2a"/>
  <g transform="translate(4 4) scale(0.6667)" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/>
    <line x1="4" x2="4" y1="22" y2="15"/>
  </g>
</svg>`);

for (const size of [16, 32, 48, 128]) {
  await sharp(svg(size)).png().toFile(join(here, `icon${size}.png`));
}
console.log('Icons written to', here);
