import { randomBytes, randomUUID } from 'node:crypto';
import { FLAG_TESTS, STREAM_DECK_COLS, streamDeckAppName, type StreamDeckKey } from '../../src/lib/lighting/streamDeckLayout.ts';
import { actionUuid, PLUGIN_UUID, type Kind, type Settings } from './keys.ts';

// The 32-key lighting profile for the plugin (docs/lighting/STREAM_DECK.md): the same layout as the Mac's button apps
// (src/lib/lighting/streamDeckLayout.ts), each racingcoach-lighting command turned into a plugin key with its settings,
// written as a .streamDeckProfile that Stream Deck imports with a double-click (build.mjs). The file is the profile
// format Elgato's own plugins ship (version 1.0: a zip of <id>.sdProfile/manifest.json, keys by "column,row"), which
// Stream Deck converts on import. Used by the build and the tests only; never part of the plugin.

export type ProfileKey = { kind: Kind; settings: Settings };

// The Stream Deck models a profile is made for: the XL (8x4) and the Stream Deck + XL (9x4, the Mac's)
export const PROFILE_MODELS = { XL: '20GAT9901', 'Plus XL': '20GBX9901' } as const;

export function keyAction(commandArgs: string[]): ProfileKey {
  const [command, a, b] = commandArgs.filter((x) => x !== '--notify');
  if (command === 'mode' && a) return { kind: 'mode', settings: { mode: a } };
  if (command === 'scene' && a) return { kind: 'scene', settings: { scene: a } };
  if (command === 'zone' && a && ['toggle', 'on', 'off'].includes(b)) return { kind: 'zone', settings: { zone: a, op: b } };
  if (command === 'color' && a) return { kind: 'color', settings: { color: a.toUpperCase() } };
  if (command === 'brightness' && (a === 'increase' || a === 'decrease')) return { kind: 'brightness', settings: { action: a } };
  if (command === 'all-on' || command === 'all-off') return { kind: 'power', settings: { op: command === 'all-on' ? 'on' : 'off' } };
  if (command === 'test' && a === 'pit-limiter') return { kind: 'test', settings: { event: 'pitLimiter' } };
  if (command === 'test' && a === 'flag' && b in FLAG_TESTS) return { kind: 'test', settings: { event: FLAG_TESTS[b as keyof typeof FLAG_TESTS] } };
  if (command === 'restore') return { kind: 'restore', settings: { what: a === 'defaults' ? 'defaults' : 'baseline' } };
  if (command === 'status') return { kind: 'status', settings: {} };
  if (command === 'ui') return { kind: 'page', settings: {} };
  throw new Error(`No plugin key for racingcoach-lighting ${commandArgs.join(' ')}`);
}

const ACTION_NAMES: Record<Kind, string> = {
  mode: 'Mode',
  scene: 'Scene',
  zone: 'Zone',
  color: 'Color',
  brightness: 'Brightness',
  power: 'All On / Off',
  test: 'Test Event',
  restore: 'Restore',
  status: 'Status',
  page: 'Lighting Page',
};

const EMPTY_STATE = { FFamily: '', FSize: '', FStyle: '', FUnderline: '', Image: '', Title: '', TitleAlignment: '', TitleColor: '', TitleShow: '' };

// A key's LED Lights icon (from Lovable), named like its button app: "09 Race" is 09_Race
export const iconName = (key: StreamDeckKey) => streamDeckAppName(key).replace(/ /g, '_');
// The number of a key of the Mac layout, 1-32, as its button app and icon are numbered
const keyNumber = (key: StreamDeckKey) => key.row * STREAM_DECK_COLS + key.col + 1;

// icons: the icon names the plugin has; a key with one gets it in its settings
export function profileManifest(keys: StreamDeckKey[], name: string, deviceModel: string, icons: ReadonlySet<string> = new Set()) {
  const actions: Record<string, unknown> = {};
  for (const key of keys) {
    const { kind, settings } = keyAction(key.args);
    const icon = iconName(key);
    actions[`${key.col},${key.row}`] = {
      Name: ACTION_NAMES[kind],
      Settings: icons.has(icon) ? { ...settings, icon } : settings,
      State: 0,
      States: [{ ...EMPTY_STATE }],
      UUID: actionUuid(kind),
    };
  }
  return { Actions: actions, DeviceModel: deviceModel, Name: name, Version: '1.0' };
}

// ---- The LED Lights folder (docs/lighting/STREAM_DECK.md, The LED Lights folder) ----
//
// A profile whose only key is an LED Lights folder (the Lovable folder icon), to copy into any profile. Inside it, Exit
// (Stream Deck's own back to the parent folder) is at the top left and Room Perimeter is left out; the rest is
// regrouped, by the Mac layout's key numbers:
//   row 1: Exit, the four modes, Status, Lighting Page, Restore Defaults (out of the way in the corner)
//   row 2: the eight scenes, as before
//   row 3: the zones but Room Perimeter, then the three color keys (Purple joins Green and Amber)
//   row 4: All On, All Off, Dimmer, Brighter, the three tests, and Restore Baseline beside them, as it ends them
// Written in Stream Deck 7's own profile format (version 3.0), as it keeps profiles on disk: the profile's manifest,
// and per page Profiles/<PAGE>/manifest.json with its images; the folder key opens a page that isn't one of the
// profile's pages.

export const EXIT = 'exit';
export const FOLDER_ROWS: (number | typeof EXIT)[][] = [
  [EXIT, 1, 2, 3, 4, 31, 32, 30],
  [9, 10, 11, 12, 13, 14, 15, 16],
  [17, 18, 20, 21, 22, 23, 24, 28],
  [5, 6, 7, 8, 25, 26, 27, 29],
];
export const FOLDER_LEFT_OUT = [19];

export type FolderKey = { col: number; row: number; exit: true } | { col: number; row: number; exit: false; key: StreamDeckKey };

// The folder's keys, from the Mac layout; refuses a layout whose key 19 isn't Room Perimeter (a different zone order)
export function folderLayout(keys: StreamDeckKey[]): FolderKey[] {
  const byNumber = new Map(keys.map((k) => [keyNumber(k), k]));
  for (const n of FOLDER_LEFT_OUT) {
    const args = byNumber.get(n)?.args.join(' ');
    if (args !== 'zone perimeter toggle') throw new Error(`Key ${n} is ${args ?? 'missing'}, not Room Perimeter: the LED Lights folder's layout needs updating`);
  }
  return FOLDER_ROWS.flatMap((row, r) =>
    row.map((n, c): FolderKey => {
      if (n === EXIT) return { col: c, row: r, exit: true };
      const key = byNumber.get(n);
      if (!key) throw new Error(`No key ${n} in the layout`);
      return { col: c, row: r, exit: false, key };
    })
  );
}

// Image file names as Stream Deck makes them: 26 letters and digits, then Z
const imageId = () =>
  Array.from(randomBytes(26), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 36]).join('') + 'Z';

const STATE_STYLE = { FontFamily: '', FontSize: 12, FontStyle: '', FontUnderline: false, OutlineThickness: 2, ShowTitle: true, TitleAlignment: 'bottom', TitleColor: '#ffffff' };

export type FolderProfileOptions = {
  name: string;
  deviceModel: string;
  pluginVersion: string;
  // A 144x144 PNG: an LED icon by name, 'back' for Exit, '00_LED_Lights' for the folder key
  image: (name: string) => Buffer;
  // Stream Deck + models have dials: their pages list an Encoder controller too
  dials: boolean;
};

// The files of the .streamDeckProfile (zip paths and contents)
export function folderProfileFiles(keys: StreamDeckKey[], options: FolderProfileOptions): [string, string | Buffer][] {
  const profileId = randomUUID().toUpperCase();
  const [home, folder, blank] = [randomUUID(), randomUUID(), randomUUID()];
  const root = `${profileId}.sdProfile`;
  const files: [string, string | Buffer][] = [];
  const page = (id: string, actions: Record<string, unknown> | null) => ({
    Controllers: [{ Actions: actions, Type: 'Keypad' }, ...(options.dials ? [{ Actions: null, Type: 'Encoder' }] : [])],
    Icon: '',
    Name: '',
  });
  const addImage = (pageId: string, name: string) => {
    const file = `${imageId()}.png`;
    files.push([`${root}/Profiles/${pageId.toUpperCase()}/Images/${file}`, options.image(name)]);
    return `Images/${file}`;
  };

  const folderActions: Record<string, unknown> = {};
  for (const place of folderLayout(keys)) {
    const at = `${place.col},${place.row}`;
    if (place.exit) {
      folderActions[at] = {
        ActionID: randomUUID(),
        LinkedTitle: true,
        Name: 'Parent Folder',
        Plugin: { Name: 'Open Parent Folder', UUID: 'com.elgato.streamdeck.profile.backtoparent', Version: '1.0' },
        Resources: null,
        Settings: {},
        State: 0,
        States: [{ Image: addImage(folder, 'back') }],
        UUID: 'com.elgato.streamdeck.profile.backtoparent',
      };
      continue;
    }
    const { kind, settings } = keyAction(place.key.args);
    const icon = iconName(place.key);
    folderActions[at] = {
      ActionID: randomUUID(),
      LinkedTitle: false,
      Name: ACTION_NAMES[kind],
      Plugin: { Name: 'RacingCoach Lighting', UUID: PLUGIN_UUID, Version: options.pluginVersion },
      Resources: null,
      Settings: { ...settings, icon },
      State: 0,
      States: [{ ...STATE_STYLE, Image: addImage(folder, icon) }],
      UUID: actionUuid(kind),
    };
  }

  const homeActions = {
    '0,0': {
      ActionID: randomUUID(),
      LinkedTitle: true,
      Name: 'Create Folder',
      Plugin: { Name: 'Create Folder', UUID: 'com.elgato.streamdeck.profile.openchild', Version: '1.0' },
      Resources: null,
      Settings: { ProfileUUID: folder },
      State: 0,
      States: [{ Image: addImage(home, '00_LED_Lights') }],
      UUID: 'com.elgato.streamdeck.profile.openchild',
    },
  };

  files.push([`${root}/manifest.json`, JSON.stringify({ Device: { Model: options.deviceModel, UUID: '' }, Name: options.name, Pages: { Current: home, Default: blank, Pages: [home] }, Version: '3.0' })]);
  files.push([`${root}/Profiles/${home.toUpperCase()}/manifest.json`, JSON.stringify(page(home, homeActions))]);
  files.push([`${root}/Profiles/${folder.toUpperCase()}/manifest.json`, JSON.stringify(page(folder, folderActions))]);
  files.push([`${root}/Profiles/${blank.toUpperCase()}/manifest.json`, JSON.stringify(page(blank, null))]);
  return files;
}
