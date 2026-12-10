import { readdirSync, readFileSync } from 'node:fs';
import { hostname, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeckState } from '../../lighting-agent/lib/deckState.ts';
import { AgentClient, endpointFor, pairWith, type GlobalSettings } from './agentClient.ts';
import { cleanIcon, commandFor, dialPercent, keySvg, keyView, kindOf, type Kind, type Settings } from './keys.ts';

// The RacingCoach Lighting Stream Deck plugin (docs/lighting/STREAM_DECK.md, The plugin). Stream Deck starts it with
// its own Node (-port P -pluginUUID U -registerEvent E -info {...}); it talks to Stream Deck over that WebSocket (no
// SDK, no npm packages, like the RacingCoach OBS plugin) and to the lighting agent through AgentClient. Every key is
// redrawn from the agent's state whenever it changes; a press is one request, and its result shows on the keys a
// moment later (or an alert when it's refused).

const arg = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const pluginUuid = arg('-pluginUUID');
const deck = new WebSocket(`ws://127.0.0.1:${arg('-port')}`);

type Outgoing = { event: string; context?: string; action?: string; payload?: unknown };
const send = (message: Outgoing) => deck.readyState === WebSocket.OPEN && deck.send(JSON.stringify(message));
const log = (message: string) => send({ event: 'logMessage', payload: { message } });

// The LED Lights icons (from Lovable), bundled in imgs/led and read once each
const ICON_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'imgs', 'led');
const iconUrls = new Map<string, string | null>();
function iconUrl(name: string | null | undefined): string | null {
  const icon = cleanIcon(name);
  if (!icon) return null;
  if (!iconUrls.has(icon)) {
    try {
      iconUrls.set(icon, `data:image/png;base64,${readFileSync(join(ICON_DIR, `${icon}.png`)).toString('base64')}`);
    } catch {
      log(`No icon ${icon} in the plugin`);
      iconUrls.set(icon, null);
    }
  }
  return iconUrls.get(icon) ?? null;
}
let iconNames: string[] | null = null;
const listIcons = () =>
  (iconNames ??= (() => {
    try {
      return readdirSync(ICON_DIR).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).sort();
    } catch {
      return [];
    }
  })());

type Key = { kind: Kind; settings: Settings; encoder: boolean };
const keys = new Map<string, Key>(); // context -> key
const shown = new Map<string, string>(); // context -> image and title last sent
let globals: GlobalSettings = {};
let inspector: { context: string; action: string } | null = null;

const client = new AgentClient({
  onState: () => redrawAll(),
  onLink: (link, message) => {
    if (message) log(message);
    redrawAll();
    tellInspector();
  },
  log,
});

function draw(context: string) {
  const key = keys.get(context);
  if (!key) return;
  const state = client.state;
  if (key.encoder) {
    const percent = state ? Math.round(state.masterBrightness * 100) : null;
    const feedback = { title: 'Brightness', value: percent === null ? 'offline' : `${percent}%`, indicator: { value: percent ?? 0, enabled: percent !== null } };
    const text = JSON.stringify(feedback);
    if (shown.get(context) === text) return;
    shown.set(context, text);
    return send({ event: 'setFeedback', context, payload: feedback });
  }
  const view = keyView(key.kind, key.settings, state, client.link);
  const image = keySvg(view, iconUrl(view.icon));
  if (shown.get(context) === image + view.title) return;
  shown.set(context, image + view.title);
  send({ event: 'setImage', context, payload: { image, target: 0 } });
  send({ event: 'setTitle', context, payload: { title: view.title, target: 0 } });
}
function redrawAll() {
  for (const context of keys.keys()) draw(context);
  if (inspector) tellInspector();
}

// The property inspector's lists (the agent's scenes and zones) and the connection, for the key it's showing
let lastInfo = '';
function tellInspector(force = false) {
  if (!inspector) return;
  const state: DeckState | null = client.state;
  const info = {
    event: 'info',
    platform: platform(),
    link: client.link,
    host: globals.host ?? '',
    agentName: globals.agentName ?? '',
    paired: Boolean(globals.token),
    scenes: state?.scenes.map((s) => ({ id: s.id, name: s.name })) ?? [],
    zones: state?.zones.map((z) => ({ id: z.id, name: z.name, enabled: z.enabled })) ?? [],
    icons: listIcons(),
  };
  const text = JSON.stringify(info);
  if (!force && text === lastInfo) return;
  lastInfo = text;
  send({ event: 'sendToPropertyInspector', context: inspector.context, action: inspector.action, payload: info });
}

function connect() {
  client.configure(endpointFor(globals, platform()));
}

function saveGlobals(next: GlobalSettings) {
  globals = next;
  send({ event: 'setGlobalSettings', context: pluginUuid, payload: next });
  connect();
}

async function press(context: string) {
  const key = keys.get(context);
  if (!key) return;
  const command = commandFor(key.kind, key.settings, client.state);
  if (!command) return;
  if ('open' in command) return send({ event: 'openUrl', payload: { url: client.pageUrl() } });
  try {
    if (client.link !== 'ok') throw new Error('The lighting agent isn’t connected');
    await client.post(command.path, command.body);
  } catch (error) {
    log(`${key.kind} ${command.path}: ${error instanceof Error ? error.message : String(error)}`);
    send({ event: 'showAlert', context });
  }
}

// A brightness dial: each turn goes from the brightness last asked for, and the requests are paced so a fast turn sends
// its latest value rather than every step
let dialTarget: number | null = null;
let dialSending = false;
async function turn(context: string, ticks: number) {
  const key = keys.get(context);
  if (!key || !client.state) return send({ event: 'showAlert', context });
  dialTarget = dialPercent(dialTarget ?? Math.round(client.state.masterBrightness * 100), ticks, key.settings);
  send({ event: 'setFeedback', context, payload: { value: `${dialTarget}%`, indicator: { value: dialTarget } } });
  if (dialSending) return;
  dialSending = true;
  try {
    let sent: number | null = null;
    while (dialTarget !== null && dialTarget !== sent) {
      sent = dialTarget;
      await client.post('/brightness', { percent: sent });
    }
  } catch (error) {
    log(`brightness dial: ${error instanceof Error ? error.message : String(error)}`);
    send({ event: 'showAlert', context });
  } finally {
    dialSending = false;
    // The next turn starts from what the agent says
    setTimeout(() => {
      if (!dialSending) dialTarget = null;
    }, 1500);
  }
}

async function fromInspector(context: string, payload: { event?: string; host?: string; code?: string }) {
  const reply = (message: Record<string, unknown>) => send({ event: 'sendToPropertyInspector', context, action: inspector?.action, payload: message });
  if (payload.event === 'refresh') return tellInspector(true);
  if (payload.event === 'pair') {
    try {
      const paired = await pairWith(String(payload.host ?? ''), String(payload.code ?? ''), hostname() || 'Stream Deck');
      saveGlobals({ host: String(payload.host).trim(), token: paired.token, agentName: paired.agent });
      log(`Paired with the lighting agent on ${paired.agent}`);
      reply({ event: 'paired', ok: true, message: `Paired with ${paired.agent}` });
    } catch (error) {
      reply({ event: 'paired', ok: false, message: error instanceof Error ? error.message : String(error) });
    }
    return tellInspector(true);
  }
  // Back to the agent on this Mac (no address), or forgetting the pairing
  if (payload.event === 'useThisMac' || payload.event === 'forget') {
    saveGlobals({});
    return tellInspector(true);
  }
}

type Incoming = {
  event: string;
  action?: string;
  context?: string;
  payload?: { settings?: Settings | GlobalSettings; controller?: string; ticks?: number; event?: string; host?: string; code?: string };
};

deck.onopen = () => {
  send({ event: arg('-registerEvent'), uuid: pluginUuid } as Outgoing);
  send({ event: 'getGlobalSettings', context: pluginUuid });
};
deck.onclose = () => {
  client.close();
  setTimeout(() => process.exit(0), 200);
};
deck.onmessage = (message: MessageEvent) => {
  const { event, action = '', context = '', payload } = JSON.parse(String(message.data)) as Incoming;
  const kind = kindOf(action);
  switch (event) {
    case 'didReceiveGlobalSettings':
      globals = (payload?.settings as GlobalSettings) ?? {};
      connect();
      return;
    case 'willAppear':
    case 'didReceiveSettings':
      if (!kind) return;
      keys.set(context, {
        kind,
        settings: (payload?.settings as Settings) ?? {},
        encoder: payload?.controller === 'Encoder' || keys.get(context)?.encoder === true,
      });
      shown.delete(context);
      draw(context);
      if (event === 'didReceiveSettings') tellInspector(true);
      return;
    case 'willDisappear':
      keys.delete(context);
      shown.delete(context);
      return;
    case 'keyUp':
      return void press(context);
    case 'dialRotate':
      return void turn(context, payload?.ticks ?? 0);
    case 'dialDown':
    case 'touchTap':
      // Pressing a brightness dial turns all the lights off, or on again
      return void client.post(client.state?.allOff ? '/all-on' : '/all-off', {}).catch(() => send({ event: 'showAlert', context }));
    case 'propertyInspectorDidAppear':
      inspector = { context, action };
      return tellInspector(true);
    case 'propertyInspectorDidDisappear':
      if (inspector?.context === context) inspector = null;
      return;
    case 'sendToPlugin':
      return void fromInspector(context, payload ?? {});
    case 'systemDidWakeUp':
      return connect();
  }
};
