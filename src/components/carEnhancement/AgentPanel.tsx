import { useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { AGENTS, type Agent, type Revision, type Settings } from '@/lib/carEnhancement/contracts';
import { button, code, heading, panel, statusText, type Command } from './studioUi';

export default function AgentPanel({ revision, settings, run, send }: {
  revision?: Revision; settings: Settings; run: (agents: Agent[], settings?: Settings) => void; send: Command;
}) {
  const { t: { carEnhancement: t }, locale } = useLanguage();
  const [selected, setSelected] = useState<Agent[]>([]);
  const executions = revision?.executions ?? [];
  const failed = executions.filter(e => e.status === 'failed').map(e => e.agent);
  const active = revision?.status === 'processing' || revision?.status === 'queued';
  const progress = revision?.agents.length ? Math.floor(revision.agents.reduce((sum, agent) =>
    sum + (executions.find(e => e.agent === agent)?.progress ?? 0), 0) / revision.agents.length) : 0;
  function launch(agents: Agent[]) {
    const config = { ...settings };
    for (const name of agents) {
      if (name in config) Object.assign(config, { [name]: true });
      if (name === 'refine') config.vision = true;
    }
    run(agents, config);
  }
  return <section className={panel}>
    <h2 className={heading}>{t.agents}</h2>
    <div className="flex flex-wrap gap-2">
      <button className={button} onClick={() => launch(['inspect'])}>{t.inspect}</button>
      <button className={button} onClick={() => launch(['director'])}>{t.plan}</button>
      <button className={button} onClick={() => launch(['render'])}>{t.renders}</button>
      <button className={button} onClick={() => launch(['vision'])}>{t.quality}</button>
      <button className={button} onClick={() => launch(['validate'])}>{t.validate}</button>
      <button className={button} disabled={!selected.length} onClick={() => launch(selected)}>{t.runSelected} ({selected.length})</button>
      <button className={button} onClick={() => launch([...AGENTS])}>{t.runAll}</button>
      {revision && <button className={button} disabled={!failed.length && revision.status !== 'failed'}
        onClick={() => run(failed.length ? failed : revision.agents, revision.settings)}>{t.retry}</button>}
      {active && <button className={button} onClick={() => send({ action: 'cancel', revisionId: revision.id })}>{t.cancel}</button>}
    </div>
    {revision && <div role="status" className="flex flex-wrap items-center gap-3">
      #{revision.id} · {statusText(t, revision.status)}
      {active && <><progress className="grow" value={progress} max={100} />{progress}%</>}
    </div>}
    {!!executions.length && <details open={active}>
      <summary className="cursor-pointer font-semibold">{t.activity}</summary>
      <pre className={code}>{[...executions].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt))
        .map(e => new Date(e.updatedAt).toLocaleTimeString(locale) + ' · ' + t[e.agent] + ' · ' + e.message).join('\n')}</pre>
    </details>}
    <div className="divide-y divide-border">
      {AGENTS.map(name => {
        const execution = executions.find(e => e.agent === name);
        return <div key={name} className="grid items-center gap-2 py-2 md:grid-cols-[17rem_1fr_auto]">
          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={selected.includes(name)} onChange={e =>
              setSelected(e.target.checked ? [...selected, name] : selected.filter(a => a !== name))} />
            {t[name]}
          </label>
          <div className="min-w-0 break-words text-muted-foreground">
            {execution ? <>
              <p>{statusText(t, execution.status)} · {execution.progress}% · {new Date(execution.startedAt).toLocaleString(locale)}
                {' · '}{Math.round((Date.parse(execution.updatedAt) - Date.parse(execution.startedAt)) / 1000)} s</p>
              <p>{execution.message}</p>
              <details><summary className="cursor-pointer text-primary">{t.output}</summary>
                <pre className={code}>{execution.logs.join('\n')}{'\n'}{JSON.stringify(execution.output, null, 2)}</pre>
              </details>
            </> : active && revision.agents.includes(name) ? t.pending : '—'}
          </div>
          <button className={button} onClick={() => launch([name])}>{execution?.status === 'failed' ? t.retryOne : t.run}</button>
        </div>;
      })}
    </div>
  </section>;
}
