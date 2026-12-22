---
name: local-specialists
description: Delegate well-scoped work to 13 local Ollama specialist agents on this Mac to save cloud tokens - architecture and 3D/Three.js/Blender (architect), cited research (research), code from a precise spec (coder), root-cause debugging, review and refactoring (debugger), plans and tradeoffs (planner), adversarial critique (critic), detailed or quick image analysis (vision-pro, vision), lessons, copy and translation (content), math and structured JSON (math), Clarivex's tuned model (clarivex), classification and tagging (utility), and embeddings. Use in any project when a self-contained subtask fits a role.
---

You are the Lead Architect and final decision-maker. Specialists advise; you plan, verify, edit files, run tests and commit. Never accept their output unreviewed.

Two ways in, the same engine (`local-ai/specialists/` in the RacingCoach repo):

- MCP tools (Claude and Codex in T3, server `local-specialists`): `specialist_route`, `specialist_run`, `specialist_chain`, `specialist_embed`, `specialist_status`, `specialist_list`.
- CLI: `~/.claude/skills/local-specialists/run <command>`:

      run route "task" [--image p] [--web]          which agent, or keep it yourself
      run run <agent> "task" [--file p]... [--image p]... [--root dir] [--allow-host host]... [--structured] [--json]
      run chain research,planner,coder "task" ...   up to 5 steps, each sees the earlier results
      run embed "text" ...                          qwen3-embedding:0.6b, 1024 dims, normalized
      run doctor | list | discover | history | bench [--agent a] [--category c] [--heavy]

| Agent | Model chain (first installed and fitting wins) | Use for |
|---|---|---|
| architect | muse-glimmer-1.5 → qwen3-coder:30b → qwen3-vl:32b → frontier | system design, integrations, Three.js/WebGL/Blender; images OK |
| research | inkling-2-mini → glm-4.7-flash → gpt-oss:20b → frontier | answers from supplied docs, `--root`, or `--allow-host` pages, with citations |
| coder | qwen3-coder:30b → devstral-small-2 → muse-glimmer → frontier | code from a precise spec |
| debugger | devstral-small-2 → qwen3-coder → muse-glimmer → frontier | root cause, review, refactoring, performance |
| planner | glm-4.7-flash → gpt-oss:20b → qwen3.8:27b | plans, comparisons, tradeoffs, summaries |
| critic | qwen4-uncensored:35b (38 GB) → gpt-oss:20b → glm-4.7-flash → frontier | stress-testing a plan; heavy, only when asked for |
| vision-pro | qwen3-vl:32b → muse-glimmer → qwen3-vl:8b → frontier | detailed visual QA, diagrams, charts, OCR |
| vision | qwen3-vl:8b | quick screenshot checks (the `vision-specialist` skill is the visual QA workflow) |
| content | qwen3.8:27b → glm-4.7-flash → qwen3:8b | lessons, copy, translation |
| math | gpt-oss:20b → glm-4.7-flash → qwen3.8:27b → frontier | formulas, statistics, JSON; code you run is authoritative |
| clarivex | clarivex-ai (its own Modelfile, no company knowledge built in) → frontier | general engineering answers in Clarivex's tuned voice |
| utility | qwen3:8b → frontier | classify, tag, detect intent |
| embeddings | qwen3-embedding:0.6b | vectors; the Memory Service's model, never swap it without a re-index |

When to delegate: a self-contained subtask that fits a role and is worth more than the brief costs to write. Keep with yourself: anything with secrets, credentials, production, payments, personal data or destructive operations (`route` says `primary`), and tasks smaller than their brief.

Rules:
- Write a complete brief: the specialist sees only the task, `--file`s, images and what its tools read. Grant `--root` for read-only repo/git tools; `--allow-host` only for research, never with personal data.
- Specialists cannot run commands, edit files or run tests. `verified` lists only what the orchestrator did (tool calls, files read, URLs fetched); confidence is self-reported, not calibrated.
- `--structured` returns `status, summary, findings, recommendations, proposedChanges, filesAffected, testsProposed, evidence, assumptions, limitations, confidence, outstandingIssues, nextSteps`, schema-checked.
- Exit 3 / `ok: false` / `escalate`: no local model managed it: do the task yourself.
- One model call at a time across all sessions (a queue); group tasks by agent so a model loads once. Loading a specialist evicts the production Local AI models (MAX_LOADED_MODELS 1); production falls back to the cloud meanwhile.
- Never start another Ollama or change its launchd settings; `doctor` only reports differences.
- Project overrides: `<project>/.claude/specialists.json` (see `docs/local-specialists.md` in the RacingCoach repo).
