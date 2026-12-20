import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import { PRESETS, type Settings, type Revision, type StudioState } from '@/lib/carEnhancement/contracts';
import ManualWheels from './ManualWheels';
import { button, field, heading, type Command, type Model } from './studioUi';

export default function PresetEditor({ model, workers, settings, change, presets, preset, revision, send }: {
  model: Model; workers: StudioState['workers']; settings: Settings; change: (s: Settings, name?: string) => void;
  presets: Record<string, Settings>; preset: string; revision?: Revision; send: Command;
}) {
  const { t: { carEnhancement: t, common } } = useLanguage();
  const ask = useConfirm();
  const labels: Record<string, string> = {
    'Broadcast Quality': t.broadcast, 'Original Preservation': t.preserve, 'Balanced Realism': t.balanced,
    'Maximum Realism': t.maximum, 'Performance Optimized': t.performance, Custom: t.custom,
  };
  const options = { ...presets, ...PRESETS };
  const update = (patch: Partial<Settings>) => change({ ...settings, ...patch });
  // Mesh names and axle positions are source-specific, even if two cars share a preset.
  const { assignments, pivots } = settings;
  async function save() {
    const name = (await ask.prompt({ title: t.savePreset, message: common.name, tone: 'primary' }))?.trim();
    if (!name || Object.hasOwn(PRESETS, name)) return;
    if (Object.hasOwn(presets, name) && !await ask.confirm({ title: t.savePreset, message: name })) return;
    if (await send({ action: 'preset', name, settings: { ...settings, assignments: {}, pivots: {} } })) change(settings, name);
  }

  return <>
    <label className={heading}>{t.presets}
      <select className={field + ' font-sans text-sm font-normal'} value={preset} onChange={e => {
        const name = e.target.value;
        change({ ...(name === 'Custom' ? settings : options[name]), assignments, pivots }, name);
      }}>
        {Object.keys(options).map(name => <option key={name} value={name}>{Object.hasOwn(labels, name) ? labels[name] : name}</option>)}
      </select>
    </label>
    <div className="space-y-2">
      {(['geometry','rig','tires','paint','glass','interior','lights','lod','vision','refine'] as const).map(key =>
        <label key={key} className="flex items-center gap-2">
          <input data-testid={'studio-' + key} type="checkbox" checked={settings[key]} onChange={e => {
            const checked = e.target.checked;
            update({ [key]: checked, ...(key === 'vision' && !checked && { refine: false }), ...(key === 'refine' && checked && { vision: true }) });
          }} />{t[key]}
        </label>)}
    </div>
    <details>
      <summary className="cursor-pointer font-semibold">{t.settings}</summary>
      <div className="mt-3 space-y-3">
        <div className="flex items-center gap-2">
          <label><input type="checkbox" checked={!!settings.baseColor} onChange={e => update({ baseColor: e.target.checked ? '#ffffff' : '' })} /> {t.baseColor}</label>
          {settings.baseColor && <input aria-label={t.baseColor} type="color" value={settings.baseColor} onChange={e => update({ baseColor: e.target.value })} />}
        </div>
        {(['metallic','roughness','clearcoat','clearcoatRoughness','carbon','reflections','tint','tireWear'] as const).map(key =>
          <label className="block" key={key}>{t[key]} · {Math.round(settings[key] * 100)}%
            <input type="range" className="block w-full" min={0} max={1} step={0.01} value={settings[key]} onChange={e => update({ [key]: e.target.valueAsNumber })} />
          </label>)}
        {(['textureSize','renderSize','triangleBudget','maxIterations'] as const).map(key => {
          const [min, max] = { textureSize: [256,4096], renderSize: [256,2048], triangleBudget: [2000,400000], maxIterations: [0,5] }[key];
          return <label className="block" key={key}>{t[key]}
            <input className={field} type="number" required min={min} max={max} key={settings[key]} defaultValue={settings[key]}
              onBlur={e => {
                if (e.target.validity.valid) update({ [key]: e.target.valueAsNumber });
                else e.target.value = String(settings[key]);
              }} />
          </label>;
        })}
        <label className="block">{t.engine}<select className={field} value={settings.engine} onChange={e => update({ engine: e.target.value as Settings['engine'] })}>
          <option>CYCLES</option><option>EEVEE</option>
        </select></label>
        <label className="block">{t.aiModel}
          <input className={field} list="vision-models" maxLength={120} placeholder={t.automatic} value={settings.model}
            onChange={e => update({ model: e.target.value })} />
          <datalist id="vision-models">{[...new Set(workers.flatMap(w => Array.isArray(w.capabilities.models) ? w.capabilities.models : []))]
            .filter((m): m is string => typeof m === 'string').map(m => <option key={m}>{m}</option>)}</datalist>
        </label>
      </div>
    </details>
    <ManualWheels settings={settings} update={update} model={model} revision={revision} />
    <button className={button} onClick={save}>{t.savePreset}</button>
  </>;
}
