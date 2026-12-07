// Builds the RacingCoach Lighting Stream Deck plugin (docs/lighting/STREAM_DECK.md, The plugin):
//   npm run streamdeck:build
// into streamdeck-plugin/dist/:
//   app.racingcoach.lighting.sdPlugin/          the plugin folder (bin/, ui/, imgs/, manifest.json)
//   app.racingcoach.lighting.streamDeckPlugin   the same zipped: double-click it on the Mac or the sim PC to install
//   RacingCoach LED Lights Folder (XL).streamDeckProfile, ... (Plus XL)...
//                                               one LED Lights folder key; inside, the keys with the Lovable icons,
//                                               Exit at the top left (copy the folder key into any profile)
//   RacingCoach Lighting (XL).streamDeckProfile, RacingCoach Lighting (Plus XL).streamDeckProfile
//                                               the 32-key layout as a whole profile, for a Stream Deck XL or + XL
// The LED Lights icons (streamdeck-plugin/icons/, from Lovable) go into the plugin as 144x144 PNGs (imgs/led), so
// every computer's plugin has them.
// No npm packages in the plugin: its TypeScript has its types stripped by Node itself (module.stripTypeScriptTypes)
// and its imports pointed at the flat bin/ folder; Stream Deck runs it with its own Node 24. The icons are SVG made
// here, rendered to PNG with sharp (already installed for Next.js).
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const { ZipWriter } = await import('../src/lib/zipWriter.ts');
const { streamDeckLayout } = await import('../src/lib/lighting/streamDeckLayout.ts');
const { defaultConfig } = await import('../src/lib/lighting/model.ts');
const { profileManifest, folderProfileFiles, PROFILE_MODELS } = await import('./src/profile.ts');
const { keySvg } = await import('./src/keys.ts');

const UUID = 'app.racingcoach.lighting';
const dist = join(here, 'dist');
const out = join(dist, `${UUID}.sdPlugin`);

// The plugin's code: each file stripped of its types into bin/, its relative imports pointed at bin/ (flat, so every
// file name is unique). Only these files: anything else imported would be missing at run time, so it's refused
const SOURCES = [join(here, 'src', 'plugin.ts'), join(here, 'src', 'agentClient.ts'), join(here, 'src', 'keys.ts'), join(root, 'lighting-agent', 'lib', 'sse.ts')];
export function compile(source) {
  const js = stripTypeScriptTypes(readFileSync(source, 'utf8'), { mode: 'strip' });
  return js.replace(/(from\s+|import\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\2/g, (whole, lead, quote, spec) => {
    const name = basename(spec).replace(/\.ts$/, '');
    if (!SOURCES.some((s) => basename(s, '.ts') === name)) throw new Error(`${relative(root, source)} imports ${spec}, which isn't in the plugin's SOURCES`);
    return `${lead}${quote}./${name}.js${quote}`;
  });
}

// Monochrome action list icons (white on transparent, as Stream Deck asks), 24x24 strokes
const ICONS = {
  mode: '<path d="M4 6h8M16 6h4M4 12h2M10 12h10M4 18h10M18 18h2"/><circle cx="14" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  scene: '<path d="M9 18h6M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  zone: '<rect x="2" y="9" width="20" height="6" rx="2"/><path d="M6 12h.01M10 12h.01M14 12h.01M18 12h.01" stroke-width="3"/>',
  color: '<circle cx="12" cy="12" r="9"/><path d="M8 10h.01M12 7h.01M16 10h.01M15 15h.01" stroke-width="3"/>',
  brightness: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>',
  test: '<path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  status: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  page: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
};
const glyph = (body, size) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
// The plugin's own icon: an LED strip in the race colors on a dark tile
const pluginIcon = (size) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 288 288"><rect width="288" height="288" rx="56" fill="#0B0B0C"/>` +
  ['#0050FF', '#E5E7EB', '#DC2626', '#FFD000', '#15803D'].map((c, i) => `<circle cx="${64 + i * 40}" cy="150" r="15" fill="${c}"/>`).join('') +
  '<rect x="34" y="122" width="220" height="56" rx="16" fill="none" stroke="#FFFFFF" stroke-width="8"/></svg>';

async function loadSharp() {
  try {
    return (await import('sharp')).default;
  } catch {
    throw new Error('sharp is needed to draw the icons: run npm install at the repository root');
  }
}
async function png(svg, path) {
  const sharp = await loadSharp();
  writeFileSync(path, await sharp(Buffer.from(svg)).png().toBuffer());
}
// A PNG at a Stream Deck key's 144x144
async function keyPng(path) {
  const sharp = await loadSharp();
  return sharp(readFileSync(path)).resize(144, 144, { fit: 'cover' }).png({ compressionLevel: 9 }).toBuffer();
}

function filesUnder(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

async function zip(path, entries) {
  rmSync(path, { force: true });
  const writer = new ZipWriter(path);
  for (const [name, content] of entries) await writer.add(name, content);
  await writer.finish();
}

async function build() {
  rmSync(dist, { recursive: true, force: true });
  for (const dir of ['bin', 'ui', 'imgs/actions', 'imgs/led']) mkdirSync(join(out, dir), { recursive: true });

  for (const source of SOURCES) writeFileSync(join(out, 'bin', `${basename(source, '.ts')}.js`), compile(source));
  writeFileSync(join(out, 'bin', 'package.json'), JSON.stringify({ type: 'module' }) + '\n');
  for (const name of readdirSync(join(here, 'ui'))) copyFileSync(join(here, 'ui', name), join(out, 'ui', name));
  const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  for (const [name, body] of Object.entries(ICONS)) {
    await png(glyph(body, 20), join(out, 'imgs', 'actions', `${name}.png`));
    await png(glyph(body, 40), join(out, 'imgs', 'actions', `${name}@2x.png`));
  }
  await png(glyph(ICONS.scene, 28), join(out, 'imgs', 'category.png'));
  await png(glyph(ICONS.scene, 56), join(out, 'imgs', 'category@2x.png'));
  await png(pluginIcon(256), join(out, 'imgs', 'plugin.png'));
  await png(pluginIcon(512), join(out, 'imgs', 'plugin@2x.png'));
  const key = decodeURIComponent(keySvg({ color: '4B5563', lit: false, dim: false, alert: false, title: '' }).split(',')[1]);
  await png(key.replace('width="144" height="144"', 'width="72" height="72"'), join(out, 'imgs', 'key.png'));
  await png(key, join(out, 'imgs', 'key@2x.png'));

  // The LED Lights icons: in the plugin (the keys draw them), and kept for the profiles' own images
  const ledIcons = new Map();
  for (const file of readdirSync(join(here, 'icons', 'led')).filter((f) => f.endsWith('.png'))) {
    const image = await keyPng(join(here, 'icons', 'led', file));
    ledIcons.set(file.slice(0, -4), image);
    writeFileSync(join(out, 'imgs', 'led', file), image);
  }
  ledIcons.set('back', await keyPng(join(here, 'icons', 'back.png')));

  // Every action's icons and image exist
  for (const action of manifest.Actions) {
    for (const image of [action.Icon, action.States[0].Image]) statSync(join(out, `${image}.png`));
  }

  // The plugin, zipped with its folder at the top, as Stream Deck installs it
  const pluginFile = join(dist, `${UUID}.streamDeckPlugin`);
  await zip(pluginFile, filesUnder(out).map((path) => [`${UUID}.sdPlugin/${relative(out, path).split('\\').join('/')}`, readFileSync(path)]));

  // The 32-key profile, laid out like the Mac's button apps with the default zones (a zone key's own setting picks
  // another zone)
  const keys = streamDeckLayout(defaultConfig().zones);
  const profiles = [];
  for (const [label, model] of Object.entries(PROFILE_MODELS)) {
    const file = join(dist, `RacingCoach Lighting (${label}).streamDeckProfile`);
    const manifestJson = JSON.stringify(profileManifest(keys, 'RacingCoach Lighting', model, new Set(ledIcons.keys())));
    await zip(file, [[`${randomUUID().toUpperCase()}.sdProfile/manifest.json`, manifestJson]]);
    profiles.push(file);
  }

  // The LED Lights folder, for each model
  for (const [label, model] of Object.entries(PROFILE_MODELS)) {
    const file = join(dist, `RacingCoach LED Lights Folder (${label}).streamDeckProfile`);
    const image = (name) => {
      const found = ledIcons.get(name);
      if (!found) throw new Error(`No icon ${name} in streamdeck-plugin/icons`);
      return found;
    };
    await zip(file, folderProfileFiles(keys, { name: 'RacingCoach LED Lights', deviceModel: model, pluginVersion: manifest.Version, image, dials: label !== 'XL' }));
    profiles.push(file);
  }

  console.log(`Built ${relative(root, pluginFile)}`);
  for (const file of profiles) console.log(`Built ${relative(root, file)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  build().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
