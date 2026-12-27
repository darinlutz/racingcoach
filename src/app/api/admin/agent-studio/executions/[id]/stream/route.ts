import { notFound, studioAdmin, uuidParam } from '@/lib/agentStudio/routeHelpers';
import { readEvents, readExecution } from '@/lib/agentStudio/store';

// Live Execution's event stream, as Server-Sent Events: the execution's persisted events after Last-Event-ID (or
// ?after=), then new ones as they're written (read every 500 ms from "AgentStudioEvents", so any server's worker is
// seen, not only this one's), a ping every 15 s, `end` once the execution is final. Ends after 10 minutes for the
// browser to reconnect. Admins only.

const POLL_MS = 500;
const PING_MS = 15_000;
const MAX_STREAM_MS = 10 * 60_000;
const FINAL = new Set(['completed', 'failed', 'canceled']);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await studioAdmin())) return notFound();
  const id = await uuidParam(params);
  if (!id || !(await readExecution(id))) return notFound();
  const url = new URL(request.url);
  let after = Number(request.headers.get('last-event-id') ?? url.searchParams.get('after') ?? 0) || 0;
  const encoder = new TextEncoder();
  const signal = request.signal;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const write = (text: string) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          open = false;
        }
      };
      const close = () => {
        if (!open) return;
        open = false;
        try {
          controller.close();
        } catch {}
      };
      signal.addEventListener('abort', close);
      write('retry: 2000\n\n');
      const started = Date.now();
      let lastPing = started;
      while (open && !signal.aborted && Date.now() - started < MAX_STREAM_MS) {
        try {
          const events = await readEvents(id, after, 500);
          for (const e of events) {
            write(`id: ${e.id}\nevent: studio\ndata: ${JSON.stringify(e)}\n\n`);
            after = e.id;
          }
          if (events.length < 500) {
            const exec = await readExecution(id);
            if (!exec || FINAL.has(exec.status)) {
              // A last read, so nothing written just before the final status is missed
              for (const e of await readEvents(id, after, 500)) {
                write(`id: ${e.id}\nevent: studio\ndata: ${JSON.stringify(e)}\n\n`);
                after = e.id;
              }
              write(`event: end\ndata: ${JSON.stringify({ status: exec?.status ?? 'gone' })}\n\n`);
              break;
            }
          }
        } catch (error) {
          console.error('Agent Studio stream read failed:', error);
        }
        if (Date.now() - lastPing > PING_MS) {
          write(`event: ping\ndata: {}\n\n`);
          lastPing = Date.now();
        }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      close();
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' },
  });
}
