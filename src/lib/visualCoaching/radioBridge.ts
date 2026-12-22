// Live Radio and Visual Coaching (docs/visual-coaching.md, Phase 5): the AI Race Engineer on the Live Racing page's
// Live Radio tab can open and control a Visual Coaching lesson the driver has open in another tab of the same browser,
// through the browser's own BroadcastChannel (same origin, so the same sign-in: nothing crosses accounts or leaves the
// browser). The engineer's client tool control_visual_coaching passes on the driver's words; the Visual Coaching tab
// runs them through POST /api/visual-coaching/coach (via: 'radio') like a typed question and answers what was done,
// which the engineer says in its own voice. While Live Radio is connected it says so every few seconds, and the lesson's
// narration stays captions only, so the engineer and the narration never speak together.
//
// With several Visual Coaching tabs open, each offers; the radio picks the visible one (else the first) and only that
// one runs the request.

export const BRIDGE_CHANNEL = 'racingcoach.visualCoaching';
export const RADIO_PING_MS = 4_000;
// Live Radio counts as connected this long after its last ping
export const RADIO_FRESH_MS = 10_000;
const OFFER_WAIT_MS = 400;
export const BRIDGE_TIMEOUT_MS = 15_000;
export const MAX_RADIO_REQUEST = 300;

export type BridgeAnswer = { ok: true; reply: string; done: string[] } | { ok: false; error: 'visualCoachingNotOpen' | 'unavailable' | 'timeout'; reply?: string };

type Message =
  | { type: 'radio'; connected: boolean }
  | { type: 'request'; id: string; request: string }
  | { type: 'offer'; id: string; tab: string; visible: boolean }
  | { type: 'run'; id: string; tab: string }
  | { type: 'response'; id: string; answer: BridgeAnswer };

type Channel = Pick<BroadcastChannel, 'postMessage' | 'close'> & { onmessage: ((event: MessageEvent) => void) | null };
type ChannelFactory = () => Channel | null;

const defaultChannel: ChannelFactory = () => (typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(BRIDGE_CHANNEL));
const randomId = () => Math.random().toString(36).slice(2, 12);

// Live Radio: say whether it's connected (every RADIO_PING_MS while it is, once when it ends)
export function announceRadio(connected: boolean, open: ChannelFactory = defaultChannel): void {
  const channel = open();
  if (!channel) return;
  channel.postMessage({ type: 'radio', connected } satisfies Message);
  channel.close();
}

// Live Radio's client tool: the driver's request to the Visual Coaching tab, and what it did
export function askVisualCoaching(request: string, open: ChannelFactory = defaultChannel, timeoutMs = BRIDGE_TIMEOUT_MS): Promise<BridgeAnswer> {
  const channel = open();
  if (!channel) return Promise.resolve({ ok: false, error: 'unavailable' });
  const id = randomId();
  return new Promise<BridgeAnswer>((resolve) => {
    const offers: { tab: string; visible: boolean }[] = [];
    let chosen: string | null = null;
    const finish = (answer: BridgeAnswer) => {
      clearTimeout(offerTimer);
      clearTimeout(timeout);
      channel.onmessage = null;
      channel.close();
      resolve(answer);
    };
    channel.onmessage = (event: MessageEvent) => {
      const m = event.data as Message;
      if (!m || typeof m !== 'object' || !('id' in m) || m.id !== id) return;
      if (m.type === 'offer' && !chosen) offers.push({ tab: m.tab, visible: m.visible });
      else if (m.type === 'response' && chosen) finish(m.answer);
    };
    const offerTimer = setTimeout(() => {
      const pick = offers.find((o) => o.visible) ?? offers[0];
      if (!pick) return finish({ ok: false, error: 'visualCoachingNotOpen' });
      chosen = pick.tab;
      channel.postMessage({ type: 'run', id, tab: pick.tab } satisfies Message);
    }, OFFER_WAIT_MS);
    const timeout = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    channel.postMessage({ type: 'request', id, request: request.slice(0, MAX_RADIO_REQUEST) } satisfies Message);
  });
}

// The Visual Coaching tab: Live Radio's connection, and its requests run here when this tab is picked
export function listenToRadio(
  handlers: { onRadio: (connected: boolean) => void; onRequest: (request: string) => Promise<BridgeAnswer>; visible?: () => boolean },
  open: ChannelFactory = defaultChannel
): () => void {
  const channel = open();
  if (!channel) return () => {};
  const tab = randomId();
  const pending = new Map<string, string>();
  const visible = handlers.visible ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible');
  channel.onmessage = (event: MessageEvent) => {
    const m = event.data as Message;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'radio') handlers.onRadio(m.connected === true);
    else if (m.type === 'request' && typeof m.request === 'string') {
      pending.set(m.id, m.request.slice(0, MAX_RADIO_REQUEST));
      channel.postMessage({ type: 'offer', id: m.id, tab, visible: visible() } satisfies Message);
      // A request nobody picked this tab for is forgotten
      const forget = setTimeout(() => pending.delete(m.id), BRIDGE_TIMEOUT_MS) as unknown as { unref?: () => void };
      forget.unref?.();
    } else if (m.type === 'run' && m.tab === tab) {
      const request = pending.get(m.id);
      pending.delete(m.id);
      if (request === undefined) return;
      handlers
        .onRequest(request)
        .catch((): BridgeAnswer => ({ ok: false, error: 'unavailable' }))
        .then((answer) => channel.postMessage({ type: 'response', id: m.id, answer } satisfies Message));
    }
  };
  return () => {
    channel.onmessage = null;
    channel.close();
  };
}
