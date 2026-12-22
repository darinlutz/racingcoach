// MCP server (stdio, newline-delimited JSON-RPC 2.0, no npm packages) exposing the
// Local AI Specialists to any MCP client: T3 Code gives it to Claude and Codex alike.
// The calling agent is the orchestrator: it grants the root, hosts and files.

import { createInterface } from 'node:readline';
import { candidates, embed, installedModels, loadRegistry, loadedModels, memoryStatus, modelInfo, runAgent, type RunResult } from './core.ts';
import { chain, routeTask } from './specialist.ts';

const str = (description: string) => ({ type: 'string', description });
const strs = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const runProps = {
  files: strs('Absolute paths of files to include in full (256 KB in all).'),
  images: strs('Absolute paths of PNG/JPEG/WebP images, for vision-capable agents.'),
  root: str('Directory the agent may read with its read-only tools (read_file, list_dir, grep, git log/diff/show). Omit for no tools.'),
  allowHosts: strs('Hosts research may fetch over https. Never send personal or secret data.'),
  model: str('Force one installed model (skips the fallback chain).'),
  numCtx: { type: 'integer', description: 'Context window for this task.' },
  structured: { type: 'boolean', description: 'Return the standard JSON result (findings, proposedChanges, ...).' },
};

const TOOLS = [
  { name: 'specialist_list', description: 'List the local specialist agents, their model chains, tools and categories.', inputSchema: { type: 'object', properties: {} } },
  { name: 'specialist_status', description: 'Ollama, memory, loaded models and which model each agent would use now.', inputSchema: { type: 'object', properties: {} } },
  { name: 'specialist_route', description: 'Recommend a specialist for a task, or keep it with the primary agent (small, sensitive or unmatched tasks).',
    inputSchema: { type: 'object', properties: { task: str('The task'), images: { type: 'integer' }, web: { type: 'boolean' }, structured: { type: 'boolean' } }, required: ['task'] } },
  { name: 'specialist_run', description: 'Run one local specialist on a complete, self-contained brief. Advice only: verify before using. ok=false means do it yourself.',
    inputSchema: { type: 'object', properties: { agent: str('architect, research, coder, debugger, planner, critic, vision-pro, vision, content, math, clarivex, utility'), task: str('Complete brief'), ...runProps }, required: ['agent', 'task'] } },
  { name: 'specialist_chain', description: 'Run up to 5 specialists in order, each seeing the earlier results (e.g. research,planner,coder,debugger).',
    inputSchema: { type: 'object', properties: { agents: strs('Agent ids in order'), task: str('Complete brief'), ...runProps }, required: ['agents', 'task'] } },
  { name: 'specialist_embed', description: 'Embed texts with the local embedding model (qwen3-embedding:0.6b, the Memory Service model). Only compare vectors from the same model and digest.',
    inputSchema: { type: 'object', properties: { texts: strs('Texts'), includeVectors: { type: 'boolean' } }, required: ['texts'] } },
];

function summarize(r: RunResult) {
  const { answer, result, ...rest } = r;
  return { ...rest, ...(result ? { result } : { answer }) };
}

async function call(name: string, a: Record<string, unknown>) {
  const reg = loadRegistry();
  const options = {
    files: a.files as string[] | undefined, images: a.images as string[] | undefined, root: a.root as string | undefined,
    hosts: a.allowHosts as string[] | undefined, model: a.model as string | undefined, numCtx: a.numCtx as number | undefined,
    structured: Boolean(a.structured), onProgress: (n: string) => process.stderr.write(`${n}\n`),
  };
  switch (name) {
    case 'specialist_list':
      return Object.fromEntries(Object.entries(reg.agents).map(([id, x]) => [id, { name: x.name, tier: x.tier, models: x.models, tools: x.tools, categories: x.categories, limitations: x.limitations, disabled: x.disabled }]));
    case 'specialist_status': {
      const agents: Record<string, unknown> = {};
      for (const [id, x] of Object.entries(reg.agents)) agents[id] = await candidates(reg, x, {});
      const models = [];
      for (const m of await installedModels(reg)) { const i = await modelInfo(reg, m.name); models.push({ name: m.name, gb: Math.round(m.size / 1e8) / 10, capabilities: i?.capabilities, context: i?.context }); }
      return { memory: memoryStatus(), loaded: await loadedModels(reg), models, agents };
    }
    case 'specialist_route': return routeTask(reg, String(a.task), { images: a.images as number, web: Boolean(a.web), structured: Boolean(a.structured) });
    case 'specialist_run': return summarize(await runAgent(reg, String(a.agent), String(a.task), options));
    case 'specialist_chain': return (await chain(reg, a.agents as string[], String(a.task), options)).map(summarize);
    case 'specialist_embed': {
      const e = await embed(reg, a.texts as string[]);
      return a.includeVectors ? e : { ...e, vectors: undefined };
    }
  }
  throw Error(`Unknown tool ${name}`);
}

const send = (message: object) => process.stdout.write(JSON.stringify(message) + '\n');

createInterface({ input: process.stdin }).on('line', async line => {
  if (!line.trim()) return;
  let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
  try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  const { id, method, params = {} } = msg;
  if (id === undefined) return; // notifications
  try {
    if (method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: (params.protocolVersion as string) ?? '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'local-specialists', version: '2.0.0' },
        instructions: 'Local Ollama specialists on this Mac. Delegate self-contained subtasks; review every result yourself. Keep secrets, production, payments and personal data with the primary agent. ok=false or escalate means do it yourself.' } });
    } else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    else if (method === 'tools/call') {
      try {
        const out = await call(String(params.name), (params.arguments ?? {}) as Record<string, unknown>);
        const failed = typeof out === 'object' && out !== null && 'ok' in out && (out as { ok: boolean }).ok === false;
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: failed } });
      } catch (e) { send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: (e as Error).message }], isError: true } }); }
    } else if (method === 'ping') send({ jsonrpc: '2.0', id, result: {} });
    else send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) { send({ jsonrpc: '2.0', id, error: { code: -32603, message: (e as Error).message } }); }
});
