import { FLAG_TESTS } from '../../src/lib/lighting/streamDeckLayout.ts';
import { hexColor } from './localApi.ts';

// The lighting commands a person or a Stream Deck key gives (racingcoach-lighting scene race, ...), run against the
// local API. Shared by the CLI, which calls the API over HTTP, and the API's own POST /command, which the Stream Deck
// button apps use so they never run anything from the repository (docs/lighting/STREAM_DECK.md): each answers the
// one line to show the person.

export type LocalCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>;

// The commands POST /command takes: the ones that only change or read the lights
export const LIGHTING_COMMANDS = ['status', 'color', 'scene', 'zone', 'brightness', 'mode', 'test', 'all-off', 'all-on', 'restore'] as const;

export type AgentStatus = {
  mode: string;
  scene: string;
  allOff: boolean;
  masterBrightness: number;
  site: string;
  telemetryFresh: boolean;
  activeOverride: string | null;
  controllers: { id: string; online: boolean }[];
};

// One line for a notification: mode, scene, override, brightness, site, controllers
export function statusLine(s: AgentStatus): string {
  const online = s.controllers.filter((c) => c.online).length;
  return [
    s.mode[0] + s.mode.slice(1).toLowerCase(),
    s.allOff ? 'all off' : `scene ${s.scene}`,
    s.activeOverride ? `event ${s.activeOverride}` : null,
    `${Math.round(s.masterBrightness * 100)}%`,
    `site ${s.site}`,
    `${online}/${s.controllers.length} controllers online`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function zoneChange(action: string | undefined, value: string | undefined): Record<string, unknown> {
  if (action === 'toggle') return { toggle: true };
  if (action === 'on' || action === 'off') return { on: action === 'on' };
  if (action === 'color' && value && hexColor(value)) return { color: value };
  if (action === 'brightness' && value && /^\d{1,3}$/.test(value) && Number(value) <= 255) return { brightness: Number(value) };
  throw new Error('zone <id> toggle|on|off|color RRGGBB[WW]|brightness 0-255');
}

const onOffToggle = (value: string | undefined) => (value === 'on' ? { active: true } : value === 'off' ? { active: false } : { toggle: true });

function testAnswer(name: string, answer: { active: boolean; ruleEnabled: boolean }, ruleHint: string): string {
  const text = `Test ${name} ${answer.active ? 'on' : 'off'}`;
  return answer.ruleEnabled ? text : `${text}, but no enabled rule follows it: turn on the ${ruleHint} rule on the Admin page (Lighting Control > Configuration)`;
}

// Runs one of LIGHTING_COMMANDS; throws with the usage or the agent's error
export async function runLightingCommand(command: string, args: string[], call: LocalCall): Promise<string> {
  switch (command) {
    case 'status':
      return statusLine((await call('GET', '/status')) as AgentStatus);
    case 'color':
      if (!args[0] || !hexColor(args[0])) throw new Error('color RRGGBB[WW]');
      await call('POST', '/color', { color: args[0] });
      return `Color ${args[0].toUpperCase()}`;
    case 'scene':
      if (!args[0]) throw new Error('scene <id>');
      await call('POST', `/scenes/${encodeURIComponent(args[0])}/activate`, {});
      return `Scene ${args[0]}`;
    case 'zone':
      if (!args[0]) throw new Error('zone <id> ...');
      await call('POST', `/zones/${encodeURIComponent(args[0])}/state`, zoneChange(args[1], args[2]));
      return 'OK';
    case 'brightness': {
      const action = args[0];
      const answer = (await call(
        'POST',
        '/brightness',
        action === 'increase' || action === 'decrease' ? { action } : /^\d{1,3}$/.test(action ?? '') ? { percent: Number(action) } : {}
      )) as { masterBrightness: number };
      return `Brightness ${Math.round(answer.masterBrightness * 100)}%`;
    }
    case 'mode':
      await call('POST', '/mode', { mode: args[0] });
      return `Mode ${String(args[0]).toUpperCase()}`;
    case 'test': {
      const usage = 'test pit-limiter on|off|toggle, or test flag yellow|red|green|checkered [on|off|toggle]';
      if (args[0] === 'pit-limiter' && ['on', 'off', 'toggle'].includes(args[1])) {
        const answer = (await call('POST', '/test/pit-limiter', onOffToggle(args[1]))) as { active: boolean; ruleEnabled: boolean };
        return testAnswer('pit limiter', answer, 'Pit limiter');
      }
      const flag = args[0] === 'flag' ? FLAG_TESTS[args[1] as keyof typeof FLAG_TESTS] : undefined;
      if (!flag || (args[2] !== undefined && !['on', 'off', 'toggle'].includes(args[2]))) throw new Error(usage);
      const answer = (await call('POST', '/test/event', { event: flag, ...onOffToggle(args[2]) })) as { active: boolean; ruleEnabled: boolean };
      return testAnswer(`${args[1]} flag`, answer, `${args[1][0].toUpperCase()}${args[1].slice(1)} flag`);
    }
    case 'all-off':
    case 'all-on':
      await call('POST', `/${command}`, {});
      return command === 'all-off' ? 'All off' : 'All on';
    case 'restore':
      await call('POST', '/restore', { what: args[0] === 'defaults' ? 'defaults' : 'baseline' });
      return `Restored ${args[0] === 'defaults' ? 'defaults' : 'baseline'}`;
    default:
      throw new Error(`Unknown command ${command}`);
  }
}
