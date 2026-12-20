import { useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import type { Settings, Revision } from '@/lib/carEnhancement/contracts';
import { CORNERS } from '@/lib/carModels/modelRules';
import type { Vec3 } from '@/lib/carModels/matrix';
import { button, field, type Model } from './studioUi';

export default function ManualWheels({ settings, update, model, revision }: {
  settings: Settings; update: (patch: Partial<Settings>) => void; model: Model; revision?: Revision;
}) {
  const { t: { carEnhancement: t, common } } = useLanguage();
  const [mesh, setMesh] = useState('');
  const [component, setComponent] = useState('body');
  const components = new Map([['body', t.body]]);
  for (const corner of CORNERS) {
    for (const part of ['tire','rim','spoke','centerLock','rotor','caliper','hub'] as const) {
      components.set(corner + ':' + part, corner + ' · ' + t[part]);
    }
  }
  return <details>
    <summary className="cursor-pointer font-semibold">{t.manual}</summary>
    <div className="mt-3 space-y-3">
      <label className="block">{t.mesh}
        <input className={field} list="mesh-names" value={mesh} maxLength={200} onChange={e => setMesh(e.target.value)} />
        <datalist id="mesh-names">{revision?.report.inspection?.meshes?.map((m,i) => <option key={i} value={m.name} />)}</datalist>
      </label>
      <label className="block">{t.component}
        <select className={field} value={component} onChange={e => setComponent(e.target.value)}>
          {[...components].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <button className={button} disabled={!mesh.trim()} onClick={() => {
        update({ assignments: { ...settings.assignments, [mesh]: component } }); setMesh('');
      }}>{common.add}</button>
      {Object.entries(settings.assignments).map(([name, value]) =>
        <div key={name} className="break-all">{name} → {components.get(value)}{' '}
          <button className="text-primary" onClick={() => {
            const assignments = { ...settings.assignments }; delete assignments[name]; update({ assignments });
          }}>{common.remove}</button>
        </div>)}
      <p className="text-muted-foreground">{t.pivot}</p>
      {CORNERS.map(corner => {
        const { x, y, z } = model.wheelAnchors[corner];
        const pivot = settings.pivots[corner];
        return <div key={corner}>
          <label><input type="checkbox" checked={!!pivot} onChange={e => {
            const pivots = { ...settings.pivots };
            if (e.target.checked) pivots[corner] = revision?.asset?.wheels[corner]?.center ?? [x, y, z];
            else delete pivots[corner];
            update({ pivots });
          }} /> {corner}</label>
          {pivot && <div className="grid grid-cols-3 gap-1">{['X','Y','Z'].map((axis, i) =>
            <label key={axis}>{axis}<input aria-label={corner + ' ' + axis} type="number" className={field} required
              step="any" min={-20} max={20} defaultValue={pivot[i]} key={pivot[i]} onBlur={e => {
                if (!e.target.validity.valid) { e.target.value = String(pivot[i]); return; }
                const next: Vec3 = [...pivot]; next[i] = e.target.valueAsNumber;
                update({ pivots: { ...settings.pivots, [corner]: next } });
              }} /></label>)}</div>}
        </div>;
      })}
    </div>
  </details>;
}
