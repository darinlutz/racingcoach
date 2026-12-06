// Copies the website's car makers (src/lib/carBrands.ts) and country flags (src/lib/countryFlags.ts, flag-icons) into
// the collector, for the Relative and Standings overlays' maker logos and flags:
//   collector/RacingCoach.Collector.Core/DriverBadgesData.g.cs  (the makers' name patterns, flair names to flag codes)
//   collector/RacingCoach.Collector/Assets/Makers/<n>.png       (each maker's logo, white, 64 x 64)
//   collector/RacingCoach.Collector/Assets/Flags/<code>.png     (each flag, 64 x 48)
// Run it again after changing either file:
//   node --experimental-transform-types --no-warnings scripts/exportCollectorBadges.mjs

import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import sharp from 'sharp';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url).href);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { BRANDS } = await import(path.join(root, 'src/lib/carBrands.ts'));
const { names } = await import(path.join(root, 'src/lib/countryFlags.ts'));

const assets = path.join(root, 'collector/RacingCoach.Collector/Assets');
const flagsDir = path.join(assets, 'Flags');
const makersDir = path.join(assets, 'Makers');
for (const dir of [flagsDir, makersDir]) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

const quote = (s) => JSON.stringify(s);

// Makers: each pattern's source (JavaScript's \b and words work the same in .NET), and its logo
const makers = [];
for (const [i, [pattern, brand]] of BRANDS.entries()) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="64" height="64"><path fill="#ffffff" d="${brand.path}"/></svg>`;
  await sharp(Buffer.from(svg)).png().toFile(path.join(makersDir, `${i}.png`));
  makers.push(`        new(${quote(pattern.source)}, ${quote(brand.name)}, ${i}),`);
}

// Flags: every flair name the website knows, and a picture of each flag
const flagSource = path.join(root, 'node_modules/flag-icons/flags/4x3');
const flags = [];
const codes = new Set();
for (const [name, code] of [...names()].sort(([a], [b]) => a.localeCompare(b))) {
  if (!fs.existsSync(path.join(flagSource, `${code}.svg`))) continue;
  flags.push(`        [${quote(name)}] = ${quote(code)},`);
  codes.add(code);
}
for (const code of codes) {
  await sharp(path.join(flagSource, `${code}.svg`), { density: 300 }).resize(64, 48, { fit: 'fill' }).png().toFile(path.join(flagsDir, `${code}.png`));
}

const cs = `// Made by scripts/exportCollectorBadges.mjs from src/lib/carBrands.ts and src/lib/countryFlags.ts: don't edit.
namespace RacingCoach.Collector.Simulators;

public static partial class DriverBadges
{
    // Checked in order against the car's name (lowercase, without accents); Logo is Assets/Makers/<Logo>.png
    private static readonly MakerRule[] MakerRules =
    [
${makers.join('\n')}
    ];

    // iRacing flair names (normalized) to flag codes; Assets/Flags/<code>.png
    private static readonly Dictionary<string, string> FlagCodes = new()
    {
${flags.join('\n')}
    };
}
`;
fs.writeFileSync(path.join(root, 'collector/RacingCoach.Collector.Core/DriverBadgesData.g.cs'), cs);
console.log(`${makers.length} makers, ${flags.length} flair names, ${codes.size} flags`);
