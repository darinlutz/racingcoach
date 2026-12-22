# Local AI Specialists

Thirteen role-based agents on the owner's Mac's Ollama, shared by every project and every frontier agent. The frontier agent in T3 (Claude or Codex) is the Lead Architect: it routes a self-contained subtask to a specialist, reviews the answer and alone edits files, runs tests and commits. Code in `local-ai/specialists/`; no npm packages; Node 22.18+.

## How agents reach it

- **MCP server** (`mcp.ts`, stdio JSON-RPC): registered in T3 Code as `local-specialists` (`/usr/local/bin/node --no-warnings ~/.claude/skills/local-specialists/mcp.ts`), so every provider's threads get `specialist_list`, `specialist_status`, `specialist_route`, `specialist_run`, `specialist_chain` and `specialist_embed`. T3 has no native subagent registry for local models; this is the adapter.
- **Skill and CLI**: `~/.claude/skills/local-specialists` and `~/.codex/skills/local-specialists` link to the folder; `SKILL.md` tells the agent when and how to delegate; `run` is the CLI (`specialist.ts`).
- Both use `core.ts`. Nothing reaches the website, the production gateway (`local-ai/gateway.ts`) or the cloud: Ollama is called on loopback only.

## Files

| File | What |
|---|---|
| `registry.json` | The agents: number, role, tier, model chain (`frontier` marks where to hand back), required capabilities, thinking, temperature, context, timeout, tool groups, categories, responsibilities, limitations, system prompt; expected Ollama settings; resource limits |
| `core.ts` | Registry and project overrides, Ollama client, discovery, memory admission, queue, circuit breaker, tools, structured results, retries and fallback, logs, embeddings |
| `routing.ts` | Capability-based routing (pure) |
| `bench.ts` | Program-graded benchmarks |
| `specialist.ts` | CLI |
| `mcp.ts` | MCP server |
| `specialists.test.ts` | `node --test local-ai/specialists/specialists.test.ts` (no Ollama needed) |

## Agents

| # | Agent | Chain | Tools |
|---|---|---|---|
| 01 | architect | muse-glimmer-1.5 → qwen3-coder:30b → qwen3-vl:32b-instruct → frontier | repo, git |
| 02 | research | inkling-2-mini → glm-4.7-flash → gpt-oss:20b → frontier | repo, git, web |
| 03 | coder | qwen3-coder:30b → devstral-small-2 → muse-glimmer-1.5 → frontier | repo, git |
| 04 | debugger | devstral-small-2 → qwen3-coder:30b → muse-glimmer-1.5 → frontier | repo, git |
| 05 | planner | glm-4.7-flash → gpt-oss:20b → qwen3.8:27b | none |
| 06 | critic | qwen4-uncensored:35b → gpt-oss:20b → glm-4.7-flash → frontier | repo (advisory only; no web, git or secrets) |
| 07 | vision-pro | qwen3-vl:32b-instruct → muse-glimmer-1.5 → qwen3-vl:8b → frontier | none |
| 08 | vision | qwen3-vl:8b-instruct-q8_0 (escalates to vision-pro) | none |
| 09 | content | qwen3.8:27b → glm-4.7-flash → qwen3:8b | none |
| 10 | math | gpt-oss:20b → glm-4.7-flash → qwen3.8:27b → frontier | none |
| 11 | clarivex | clarivex-ai → frontier | repo |
| 12 | utility | qwen3:8b → frontier | none |
| 13 | embeddings | qwen3-embedding:0.6b (`/api/embed`) | n/a |

- **clarivex-ai** is `FROM qwen3.8:27b` (`local-ai/Modelfile`) with its own SYSTEM prompt and temperature 0.3, and no company knowledge. `useModelSystem` sends no system message or temperature, so its Modelfile stays in charge; its Modelfile is never changed. Company facts must be supplied in the brief or by `--file`/`--root`.
- **embeddings**: the Memory Service and Mem0 index with `qwen3-embedding:0.6b` (1024 dimensions, normalized). Changing it needs a re-index (see `docs/AI_MEMORY_*.md`); `embed` reports model, digest and dimensions so vectors are only compared like with like.
- **Video**: no installed model or runtime takes video; extract frames (e.g. `ffmpeg -vf fps=1`) and pass them as `--image`.
- **Research** has no search engine: it reads what it's given, the granted root, and https pages on `--allow-host` hosts (redirects not followed automatically, pages stripped to text with the retrieval date). It must cite and mark unverified claims.

## Routing

`route` (and `specialist_route`) classifies the task by keywords, images, web need, structured output and size, then scores each agent: category match (+3 for the strongest signal), the smallest suitable tier (heavy models penalized unless the task is hard or asks for that role), installed model, an already-loaded model (+2), and benchmark pass rate in the agent's categories. It recommends `primary` (do it yourself) for secrets, credentials, production, payments, personal data or destructive operations, for no clear match, and for small tasks not worth a brief. The orchestrator may always name an agent or `--model` directly.

At run time `candidates` walks the agent's chain and skips a model that isn't installed, is remote, lacks a required capability (`tools`, `vision` with images, `embedding`), has its circuit open, or won't fit in memory. A model with under 50% pass rate in the agent's categories (2+ runs) moves to the back; a loaded model with at least the same record moves to the front, avoiding a reload.

## Resources

- Ollama runs under launchd (`com.ollama.server`); the specialists never start, stop or reconfigure it. `doctor` compares the job's environment with `registry.json`'s `expected` (CONTEXT_LENGTH 32768, FLASH_ATTENTION 1, KV_CACHE_TYPE q8_0, MAX_LOADED_MODELS 1, NUM_PARALLEL 1, KEEP_ALIVE 5m) and only reports differences. Stale `launchctl setenv` values are overridden by the plist and harmless.
- **Memory admission**: estimate = file size × 1.15 + 3 GB of KV cache per 32k context; it must fit in unified memory less 24 GB reserved (128 GB Mac: about 104 GB). The 38 GB critic needs about 47 GB.
- **Queue**: one model task at a time across every session and process (`~/.claude/specialists/ollama.lock`, created exclusively; a dead or 2-hour-old holder is stale). Waiting is reported every 10 s and gives up after 15 minutes. Holding it for a whole task stops two sessions evicting each other's model mid-run.
- **Retries and fallback**: one retry after a transient runner error (crash, reset, 5xx); out of memory, timeouts, cut-off answers and invalid structured output go straight to the next model. **Circuit breaker**: 3 failures in 15 minutes takes a model out of rotation for 10 minutes (`circuit.json`).
- **Production**: with MAX_LOADED_MODELS 1, loading a specialist evicts the website's Local AI models (gpt-oss:20b, qwen3:8b); its routing falls back to the cloud meanwhile. Run long benchmarks when that doesn't matter.
- **Metrics** per run: load, prompt and generation time, a derived time to first token (load + prompt evaluation; nothing streams), tokens in and out, tokens per second, model calls, queue wait, VRAM from `/api/ps`, model digest.

## Tools and safety

Tools are granted by the orchestrator, per run, intersected with the agent's `tools`:

- **repo** (`--root`): `read_file`, `list_dir`, `grep`, inside the root only (symlinks resolved); `.env*`, keys, certificates, credentials and secrets files refused.
- **git** (with repo; `--no-git` drops it): `git_log`, `git_diff`, `git_show`, read-only, revisions validated.
- **web** (`--allow-host`): `fetch_url`, https on those hosts only.

No tool runs commands, writes files or reaches a database. Files, pages, tool results and images are marked untrusted in the prompt. A result's `verified` block lists only what the orchestrator did (tool calls, files read, URLs fetched); `commandsRun`, `filesModified` and `testsRun` are always empty, so a specialist's claim to have run or tested something is never taken as fact. Confidence is self-reported, not calibrated.

## Structured results

`--structured` (or `structured: true`) asks for `status, summary, findings, recommendations, proposedChanges[{file, description, content}], filesAffected, testsProposed, evidence, assumptions, limitations, confidence, outstandingIssues, nextSteps`, using Ollama's JSON-schema `format` (after the tool loop, as a final formatting call), validated by hand, with one repair attempt. The orchestrator adds `taskId`, `agent`, `model`, `digest`, `attempts`, `skipped`, `fallbackUsed`, `escalate`, `metrics`, `queueWaitMs`, `verified`.

## Collaboration

`chain a,b,c "task"` runs up to 5 agents in order, each given the task and the earlier results (marked untrusted), stopping at the first failure. Typical: `research,planner,architect`, `planner,coder,debugger`. Don't chain what one agent can do.

## Benchmarks

`bench` runs program-graded tasks (never graded by a model) for each agent over every usable model in its chain, grouped by model so each loads once: code generation and refactoring (executed), debugging, architecture, planning, cited extraction, math (exact answer), structured JSON (schema), instruction following, intent, tool calling (a codename only reachable through the tools in a generated fixture), vision (a generated two-color PNG), translation, context use (a fact in ~8k tokens of notes), critique (`--heavy`) and embedding similarity order. Rows go to `~/.claude/specialists/bench.jsonl` with model digest and metrics, and feed routing and fallback order. They are sanity checks of each role, not general rankings; a new digest starts a fresh record in effect only through new rows.

## Per-project overrides

`<project>/.claude/specialists.json`, found from the working directory up (the MCP server's working directory is where T3 starts it, so pass `root` explicitly there):

```json
{
  "defaultRoot": ".",
  "allowHosts": ["docs.ollama.com"],
  "agents": {
    "content": { "projectContext": "TalkNinja: language lessons for adults; keep CEFR level labels." },
    "critic": { "disabled": true },
    "coder": { "numCtx": 65536 }
  }
}
```

Any agent field can be overridden; a new agent needs at least `name` and `models`.

## Maintaining

- **Add a model**: `ollama pull` it, `run discover` lists unassigned models, try it with `run run <agent> "..." --model <name>` and `run bench --agent <agent>` (it benchmarks every usable model in the chain), then add it to an agent's `models` in `registry.json`.
- **Remove**: take it out of `models` (or `"disabled": true` an agent); `doctor` flags missing models.
- **Upgrade** (new digest): rerun `bench --agent` for the agents that use it and compare with `history`.
- **Reassign**: reorder `models`; routing and fallback follow at once. Keep `frontier` last.
- **State**: `~/.claude/specialists/` (`runs.jsonl` without prompts or answers, `bench.jsonl`, `circuit.json`, `ollama.lock`); `SPECIALISTS_HOME` moves it.

## Limitations

No search engine, no command execution by specialists, no streaming (time to first token is derived), memory estimates are heuristics, one model at a time, and the production Local AI models are evicted while a specialist runs.
