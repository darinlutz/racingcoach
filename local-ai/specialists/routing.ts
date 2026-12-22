// Capability-based routing: which specialist (if any) should take a task.
// Pure: classification by keywords, modalities and size, plus the installed
// models and benchmark history passed in. The orchestrator makes the final call.

import type { Agent, Registry, Stats } from './core.ts';

export type RouteInput = {
  task: string; images?: number; files?: number; contextChars?: number; needsWeb?: boolean; structured?: boolean;
  installed: Set<string>; loaded: Set<string>; stats: Map<string, Stats>;
};
export type RouteChoice = { agent: string; score: number; reasons: string[]; model?: string };
export type Route = {
  category: string; complexity: 'low' | 'medium' | 'high'; securitySensitive: boolean;
  recommendation: 'delegate' | 'primary'; why: string; choices: RouteChoice[];
};

// Category signals. Order matters only for ties.
const SIGNALS: [string, RegExp][] = [
  ['vision-detailed', /\b(visual regression|pixel|layout (?:bug|issue)|compare (?:the )?screenshots?|diagram|chart reading|ocr|accessibility contrast)\b/i],
  ['vision-quick', /\b(screenshot|image|photo|picture|what(?:'s| is) (?:on|in) (?:the )?screen|ui looks?)\b/i],
  ['embedding', /\b(embed(?:ding)?s?|vector(?:s| search)?|semantic similarity|cosine)\b/i],
  ['translation', /\b(translat\w*|locali[sz]\w*|in (?:portuguese|spanish|german|french|italian|japanese)|i18n strings?)\b/i],
  ['content', /\b(lesson|copywriting|marketing copy|blog post|article|newsletter|educational content|rewrite (?:this|the) text)\b/i],
  ['math', /\b(calculat\w*|formula|equation|statistic\w*|regression|probabilit\w*|derivative|integral|physics|lap ?time math|unit conversion|algorithm complexity)\b/i],
  ['json', /\b(json schema|structured output|extract (?:fields|data) into json)\b/i],
  ['research', /\b(research|look up|find out|documentation for|what does .* docs say|latest version|release notes|compare libraries|cite|sources?)\b/i],
  ['debugging', /\b(bug|debug|error|exception|stack ?trace|crash\w*|fail(?:s|ing|ure)|regression|root cause|why (?:does|is) .* (?:not|wrong))\b/i],
  ['review', /\b(code review|review (?:this|the) (?:code|diff|change|pr)|audit)\b/i],
  ['refactor', /\b(refactor\w*|clean ?up|simplif\w*|dedupe|extract (?:a )?(?:function|component))\b/i],
  ['performance', /\b(performance|slow|latency|memory leak|optimi[sz]\w*|fps|re-?render)\b/i],
  ['implementation', /\b(implement\w*|write (?:a |the )?(?:function|component|script|test|class|module|route)|add (?:a |an )?(?:function|endpoint|feature)|generate code)\b/i],
  ['architecture', /\b(architect\w*|design (?:the|a) (?:system|api|schema|module)|data model|integration|three\.?js|webgl|blender|shader|3d|scene graph)\b/i],
  ['graphics', /\b(three\.?js|webgl|shader|blender|mesh|glb|gltf|render pipeline)\b/i],
  ['critique', /\b(critique|devil'?s advocate|stress[- ]test (?:the|this) (?:idea|plan|design)|red[- ]team|what could go wrong|poke holes)\b/i],
  ['planning', /\b(plan|roadmap|break (?:this|it) down|steps to|migration plan|tradeoffs?|trade-offs?|compare approaches|options for)\b/i],
  ['decision', /\b(should (?:we|i)|decide|which (?:option|approach) is better|pros and cons)\b/i],
  ['summary', /\b(summari[sz]\w*|tl;?dr|condense|digest of)\b/i],
  ['clarivex', /\b(clarivex)\b/i],
  ['utility', /\b(classify|categori[sz]e|tag (?:these|this)|intent of|label (?:these|this)|detect (?:the )?language|yes or no)\b/i],
];

// Work that stays with the primary agent whatever the wording: secrets, production,
// payments, personal data, destructive operations.
const SENSITIVE = /\b(api[_ -]?key|secret|password|credential|token|private key|\.env|production (?:database|db|deploy)|deploy to prod|stripe|payment|billing|personal data|pii|gdpr erasure|drop table|delete (?:all|the) (?:users|data)|rm -rf|force push)\b/i;

export function classify(task: string) {
  const hits = SIGNALS.filter(([, re]) => re.test(task)).map(([c]) => c);
  return [...new Set(hits)];
}

export function complexity(task: string, contextChars = 0, files = 0): 'low' | 'medium' | 'high' {
  const size = task.length + contextChars;
  const multi = /\b(across|entire|whole (?:codebase|repo)|end[- ]to[- ]end|multiple (?:files|services|systems)|migration)\b/i.test(task);
  if (size > 60000 || files > 8 || multi) return 'high';
  if (size > 6000 || files > 2) return 'medium';
  return 'low';
}

const TIER_COST = { light: 0, standard: 1, heavy: 3 } as const;

export function route(reg: Registry, input: RouteInput): Route {
  const categories = classify(input.task);
  if (input.images) categories.unshift(/\b(detail|precise|regression|compare|diagram|chart|ocr|pixel)\b/i.test(input.task) ? 'vision-detailed' : 'vision-quick');
  if (input.needsWeb && !categories.includes('research')) categories.push('research');
  if (input.structured && !categories.includes('json')) categories.push('json');
  const level = complexity(input.task, input.contextChars, input.files);
  const securitySensitive = SENSITIVE.test(input.task);
  const choices: RouteChoice[] = [];

  for (const [id, agent] of Object.entries(reg.agents)) {
    if (agent.disabled) continue;
    const reasons: string[] = [];
    let score = 0;
    const matched = agent.categories.filter(c => categories.includes(c));
    if (!matched.length) continue;
    score += 10 * matched.length - categories.indexOf(matched[0]); // earlier, more specific signals win ties
    reasons.push(`category ${matched.join(', ')}`);
    if (input.images && !agent.requires.includes('vision') && !agent.imagesRequire) { score -= 20; reasons.push('no vision'); }
    if (input.needsWeb && !agent.tools.includes('web')) { score -= 5; reasons.push('no web tool'); }
    // Smallest suitable model: penalize heavy tiers unless the task is hard or asks for exactly this role.
    const primaryMatch = matched.includes(categories[0]);
    if (primaryMatch) score += 3;
    score -= TIER_COST[agent.tier] * (level === 'high' ? 0.5 : primaryMatch ? 1 : 2);
    if (agent.tier === 'heavy' && level !== 'high') reasons.push('heavy model for a light task');
    const model = firstInstalled(agent, input.installed);
    if (!model) { score -= 50; reasons.push('no model installed'); }
    else {
      if (input.loaded.has(model)) { score += 2; reasons.push(`${model} already loaded`); }
      const history = agent.categories.map(c => input.stats.get(`${model}|${c}`)).filter((s): s is Stats => Boolean(s));
      if (history.length) {
        const rate = history.reduce((s, h) => s + h.passRate, 0) / history.length;
        score += (rate - 0.5) * 6;
        reasons.push(`bench pass rate ${Math.round(rate * 100)}%`);
      }
    }
    choices.push({ agent: id, score: Math.round(score * 10) / 10, reasons, model });
  }
  choices.sort((a, b) => b.score - a.score);

  let recommendation: Route['recommendation'] = 'delegate';
  let why = 'A specialist matches the task; review its output before using it.';
  if (securitySensitive) { recommendation = 'primary'; why = 'Touches secrets, production, payments, personal data or destructive operations: keep it with the primary agent.'; }
  else if (!choices.length || choices[0].score <= 0) { recommendation = 'primary'; why = 'No specialist clearly matches; doing it directly is cheaper than delegating.'; }
  else if (level === 'low' && input.task.length < 200 && !input.images && !input.needsWeb && categories.every(c => ['implementation', 'summary', 'utility'].includes(c))) {
    recommendation = 'primary'; why = 'Small enough that delegating would cost more than doing it.';
  }
  return { category: categories[0] ?? 'unknown', complexity: level, securitySensitive, recommendation, why, choices: choices.slice(0, 4) };
}

function firstInstalled(agent: Agent, installed: Set<string>) {
  for (const m of agent.models) {
    if (m === 'frontier') continue;
    if (installed.has(m)) return m;
    if (installed.has(`${m}:latest`)) return `${m}:latest`;
  }
  return undefined;
}
