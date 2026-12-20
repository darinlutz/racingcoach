import Image from 'next/image';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import type { Revision, StudioState } from '@/lib/carEnhancement/contracts';
import { button, code, heading, link, panel, primary, statusText, type Command, type Model } from './studioUi';

export default function RevisionReview({ data, model, revision: r, select, send, load }: {
  data: StudioState; model: Model; revision: Revision; select: (id: number) => void; send: Command; load: () => void;
}) {
  const ask = useConfirm();
  const { t: { carEnhancement: t }, locale } = useLanguage();
  const validation = r.report.validation;
  const approved = r.approval === 'approved';
  const active = r.status === 'queued' || r.status === 'processing';
  const valid = r.status === 'validated' && validation?.passed && !!r.asset && model.sha256 === r.sourceHash;
  const restore = !!r.publishedAt && !r.published;
  const stale = !restore && !r.published && data.publication !== r.basePublication;
  const ready = valid && approved && !r.published && !stale && model.active && model.status === 'approved';
  const warnings = [...new Set([...(r.report.inspection?.warnings ?? []), ...(validation?.warnings ?? [])])];
  const pictures = r.artifacts.filter(a => a.name.endsWith('.png'));
  const vision = r.report.vision as { overall?: number } | undefined;
  async function publish() {
    if (!ready || !await ask.confirm({
      title: restore ? t.restore : t.publish, tone: 'primary',
      message: <div className="max-h-[50vh] space-y-2 overflow-auto">
        <strong>{model.carName} · v{model.version} · {data.publishedId ? '#' + data.publishedId : t.original} → #{r.id}</strong>
        <p>{r.agents.map(a => t[a]).join(' · ')}</p>
        <p>{t.validated} · {t.approved} #{r.approvedBy}</p>
        {warnings.map(w => <p key={w}>{w}</p>)}
      </div>,
    })) return;
    await send({ action: restore ? 'restore' : 'publish', revisionId: r.id, publication: data.publication });
  }
  function downloadReport() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(r.report, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'inspection-' + r.id + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className={panel}>
    <div className="flex flex-wrap items-center gap-3">
      <h2 className={heading}>{t.revision} #{r.id}</h2>
      <strong role="status">{statusText(t, r.status)} · {t[r.approval]}{r.published && ' · ' + t.published}</strong>
      {r.best && <span className="text-primary">★ {t.best}</span>}
      <span className="text-muted-foreground">{t.iteration} {r.iteration} · {new Date(r.createdAt).toLocaleString(locale)} · {t.created} #{r.createdBy}</span>
      {r.approvedBy && <span>{t.approved} · #{r.approvedBy}</span>}
      {r.publishedAt && <span>{t.published} · #{r.publishedBy} · {new Date(r.publishedAt).toLocaleString(locale)}</span>}
    </div>
    {r.error && <p role="alert" className="break-words">{r.error}</p>}
    {validation && <p className="font-semibold">{t.validation} · {validation.passed ? t.validated : t.validation_failed}</p>}
    {validation?.errors.map((error, i) => <p role="alert" key={i}>✕ {error}</p>)}
    {warnings.map(w => <p key={w}>⚠ {w}</p>)}
    {vision && <details>
      <summary className="cursor-pointer">{t.vision} · {vision.overall}/100 · {t.subjective}</summary>
      <pre className={code}>{JSON.stringify(vision, null, 2)}</pre>
    </details>}
    {stale && <p>{t.stale}</p>}
    {(!model.active || model.status !== 'approved') && <p>{t.activate}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <button className={button} onClick={load}>{t.load}</button>
      <button className={button} onClick={() => send({ action: 'run', modelId: model.id, settings: r.settings, agents: r.agents })}>{t.reprocess}</button>
      <button className={button} data-testid="studio-approve" disabled={!valid || r.approval !== 'pending'}
        onClick={() => send({ action: 'approve', revisionId: r.id })}>{t.approve}</button>
      {(['reject', 'archive'] as const).map(action => <button key={action} className={button}
        disabled={r.published || active || r.approval === 'archived' || (action === 'reject' && r.approval === 'rejected')}
        onClick={async () => {
          if (await ask.confirm({ title: t[action], message: model.carName + ' · #' + r.id })) await send({ action, revisionId: r.id });
        }}>{t[action]}</button>)}
      <button className={primary} data-testid={restore ? 'studio-restore' : 'studio-publish'} disabled={!ready} onClick={publish}>
        {restore ? t.restore : t.publish}
      </button>
      {r.asset?.urls.ultra && <a className={link} href={r.asset.urls.ultra} download>{t.download}</a>}
      {r.report.inspection && <button className={link} onClick={downloadReport}>↓ {t.report}</button>}
    </div>
    <details>
      <summary className="cursor-pointer font-semibold">{t.settings} · SHA-256 {r.sourceHash.slice(0,12)}</summary>
      <pre className={code}>{JSON.stringify({ sourceHash: r.sourceHash, agents: r.agents, settings: r.settings }, null, 2)}</pre>
    </details>
    {Object.keys(r.report).length > 0 && <details>
      <summary className="cursor-pointer font-semibold">{t.report}</summary>
      <pre className={code}>{JSON.stringify(r.report, null, 2)}</pre>
    </details>}
    {!!pictures.length && <details>
      <summary className="cursor-pointer font-semibold">{t.render}</summary>
      <div className="grid grid-cols-2 gap-3">
        {[...pictures].sort((a,b) => a.name.split('-').slice(1).join('-').localeCompare(b.name.split('-').slice(1).join('-')) || b.name.localeCompare(a.name))
          .map(a => <a key={a.name} href={a.url} target="_blank" rel="noopener noreferrer" className={link}>
            <Image unoptimized width={r.settings.renderSize} height={r.settings.renderSize} className="w-full" src={a.url} alt={a.name} />
            {a.name}
          </a>)}
      </div>
    </details>}
    {!!r.artifacts.length && <details>
      <summary className="cursor-pointer font-semibold">{t.files} · {r.artifacts.length}</summary>
      <div className="flex flex-wrap gap-4 py-2">
        {r.artifacts.map(a => <a key={a.name} className={link} download title={a.sha256} href={a.url}>{a.name} · {(a.bytes/1048576).toFixed(2)} MiB</a>)}
      </div>
    </details>}
    <details>
      <summary className="cursor-pointer font-semibold">{t.history} · {data.revisions.length}</summary>
      <div className="max-h-72 divide-y divide-border overflow-auto">
        {data.revisions.map(row => <button key={row.id} onClick={() => select(row.id)}
          className="flex w-full flex-wrap gap-x-4 py-2 text-left hover:text-primary aria-pressed:font-bold" aria-pressed={r.id === row.id}>
          <span>#{row.id} · {new Date(row.createdAt).toLocaleString(locale)}</span>
          <span>{statusText(t, row.status)} · {t[row.approval]}{row.published && ' · ' + t.published}</span>
          {row.publishedAt && <span>{t.published} · {new Date(row.publishedAt).toLocaleString(locale)}</span>}
        </button>)}
      </div>
    </details>
  </section>;
}
