// The 3D Virtual Circuit's weather (docs/virtual-circuit.md, Weather): what the scene draws from the simulator's
// weather now (the collector's live update, src/lib/liveWeather.ts), or from a preset picked in the toolbar.
//
// Only the readings are the sim's: iRacing's TrackWetness (1 dry to 7 extremely wet), Precipitation (0-1), Skies
// (0 clear to 3 overcast) and the wind. Nothing tells where water lies on the track or how deep it is, so the puddles
// are drawn, never measured: more and larger as the track gets wetter, off the rubbered racing line first, at the same
// places every time (fixed noise over the ground). In drying conditions (little or no rain on a track still wet) the
// racing line dries first, as cars clear it. Pure; tested by scripts/virtual-circuit.test.mjs.

import type { LiveWeather } from '../liveWeather.ts';

export type WeatherPreset = 'live' | 'dry' | 'damp' | 'wet' | 'storm';
export const WEATHER_PRESETS: WeatherPreset[] = ['live', 'dry', 'damp', 'wet', 'storm'];

export type SceneWeather = {
  // How wet the surface looks, 0 dry to 1 soaked (darker, glossier)
  wetness: number;
  // How much of the off-line road is under standing water, 0 none to 1 the most the scene draws
  puddles: number;
  // How much drier the racing line is than the rest of the road, 0 the same to 1 a dry line
  dryLine: number;
  // Falling rain, 0 none to 1 the heaviest
  rain: number;
  // Cloud cover, 0 clear to 1 overcast
  cloud: number;
  // Where the wind blows the rain to, a unit vector east/north, and how far it leans the drops (0-0.6)
  windToward: [number, number];
  slant: number;
  // Which readings this came from: the sim's, a preset, or none (dry, nothing known)
  source: 'sim' | 'preset' | 'none';
};

export const DRY: SceneWeather = { wetness: 0, puddles: 0, dryLine: 0, rain: 0, cloud: 0, windToward: [0, 1], slant: 0, source: 'none' };

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const finite = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

// The presets as the sim's readings, so they go through the same rules as live weather
const PRESET_READINGS: Record<Exclude<WeatherPreset, 'live'>, LiveWeather> = {
  dry: { wetness: 1, precipitation: 0, skies: 1 },
  damp: { wetness: 3, precipitation: 0.05, skies: 3, windSpeed: 3, windDir: Math.PI },
  wet: { wetness: 5, precipitation: 0.4, skies: 3, windSpeed: 5, windDir: Math.PI * 1.25 },
  storm: { wetness: 7, precipitation: 0.95, skies: 3, windSpeed: 11, windDir: Math.PI * 1.25 },
};

export function sceneWeather(weather: LiveWeather | null | undefined): SceneWeather {
  if (!weather) return DRY;
  const precipitation = clamp01(finite(weather.precipitation) ?? 0);
  const level = finite(weather.wetness);
  // iRacing's 1 dry to 7 extremely wet; 0 or none is unknown (ACC, AC), when the rain alone says how wet it is
  const known = level != null && level >= 1;
  const wetness = known ? clamp01(((level as number) - 1) / 6) : clamp01(precipitation * 1.4) * (weather.declaredWet ? 1 : 0.8);
  // Standing water from lightly wet (4) up, and while it's raining hard
  const puddles = clamp01(known ? ((level as number) - 3.2) / 3.8 : 0) * 0.75 + clamp01((precipitation - 0.25) / 0.6) * 0.25;
  // A dry line while it's barely raining on a track that's wet but not soaked; a slight one even in the rain
  const dryLine = wetness === 0 ? 0 : precipitation < 0.1 ? clamp01((6 - (level ?? 4)) / 4) * 0.85 + 0.1 : 0.15;
  const rain = precipitation < 0.02 ? 0 : clamp01(Math.sqrt(precipitation));
  const skies = finite(weather.skies);
  const cloud = Math.max(skies == null ? 0 : clamp01(skies / 3), rain > 0 ? 0.85 : 0, wetness > 0.3 ? 0.6 : 0);
  const from = finite(weather.windDir) ?? 0;
  const speed = Math.max(0, finite(weather.windSpeed) ?? 0);
  // Where it blows from, clockwise from north; the rain goes the other way
  const toward: [number, number] = [Math.sin(from + Math.PI), Math.cos(from + Math.PI)];
  return {
    wetness,
    puddles: wetness === 0 ? 0 : clamp01(puddles),
    dryLine: clamp01(dryLine),
    rain,
    cloud,
    windToward: toward,
    slant: Math.min(0.6, speed / 18),
    source: 'sim',
  };
}

// The scene's weather for the toolbar's choice: the sim's while live (dry when it sends none), else the preset
export function weatherFor(preset: WeatherPreset, live: LiveWeather | null | undefined): SceneWeather {
  if (preset === 'live') return live ? sceneWeather(live) : DRY;
  return { ...sceneWeather(PRESET_READINGS[preset]), source: 'preset' };
}

// Rounded so the scene's one-off work (the reflections' environment) is redone only when the weather really changes
export function weatherKey(weather: SceneWeather): string {
  return `${Math.round(weather.cloud * 4)}:${Math.round(weather.wetness * 4)}`;
}

// The light under the clouds: the sun dimmed, the sky's light a little brighter and flatter, the fog closer and greyer
export function overcastLight(weather: SceneWeather): { sun: number; ambient: number; fogNear: number; fogFar: number; turbidity: number } {
  const c = weather.cloud;
  return {
    sun: 1 - 0.78 * c,
    ambient: 1 + 0.35 * c,
    fogNear: 450 - 330 * Math.max(c * 0.6, weather.rain),
    fogFar: 7500 - 5600 * Math.max(c * 0.4, weather.rain),
    turbidity: 4 + 14 * c,
  };
}
