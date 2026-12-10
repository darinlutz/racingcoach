'use client';

import { useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import type { ReferenceView } from '@/lib/expertReferences/store';
import ConditionsEditor, { conditionsFromDraft, draftFromConditions } from './ConditionsEditor';
import type { Catalog } from './ExpertReferenceWorkspace';
import { api, errorText, formatLapTime, inputClass, parseLapTime, primaryButton, secondaryButton } from './shared';

// Edit metadata (docs/expert-references.md): the owner corrects the driver, car, lap time, source, sharing, permission
// and conditions. The telemetry itself never changes here; the track doesn't either (it decided how the lap was
// normalized: import the file again for another track).
export default function ReferenceEditDialog({ reference, catalog, onClose, onSaved }: { reference: ReferenceView; catalog: Catalog | null; onClose: () => void; onSaved: (ref: ReferenceView) => void }) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const ti = t.importer;
  const units = useUnits();
  const [form, setForm] = useState({
    expertDriverName: reference.expertDriverName,
    carId: reference.carId,
    simulator: reference.simulator,
    lapTime: reference.lapTimeSource === 'manual' ? formatLapTime(reference.lapTimeMs) : '',
    sourceUrl: reference.sourceUrl ?? '',
    visibility: reference.visibility as 'private' | 'admins',
    permissionNotes: reference.permissionNotes ?? '',
    redistribution: reference.redistribution as 'notAuthorized' | 'authorized' | 'unknown',
    notes: reference.notes ?? '',
  });
  const [conditions, setConditions] = useState(() => draftFromConditions(reference.conditions, units));
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const lapTimeMs = form.lapTime.trim() ? parseLapTime(form.lapTime) : null;
    if (form.lapTime.trim() && lapTimeMs === null) {
      setProblems(['lapTime']);
      setError(t.errors.invalidInput);
      return;
    }
    setSaving(true);
    const result = await api<{ reference: ReferenceView }>(`/api/admin/expert-references/${reference.id}`, {
      method: 'PATCH',
      json: {
        expertDriverName: form.expertDriverName,
        carId: form.carId ?? undefined,
        simulator: form.simulator,
        lapTimeMs,
        sourceUrl: form.sourceUrl || null,
        visibility: form.visibility,
        permissionNotes: form.permissionNotes || null,
        redistribution: form.redistribution,
        notes: form.notes || null,
        conditions: conditionsFromDraft(conditions, units),
      },
    });
    setSaving(false);
    if (result.ok) onSaved(result.data.reference);
    else {
      setError(errorText(t, fmt, result));
      setProblems([result.details.field, ...((result.details.conditions as { field: string }[] | undefined) ?? []).map((p) => p.field)].filter(Boolean) as string[]);
    }
  };

  const field = (label: string, control: React.ReactNode, wide = false) => (
    <label className={`text-sm ${wide ? 'md:col-span-2' : ''}`}>
      <span className="text-foreground">{label}</span>
      {control}
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="my-8 w-full max-w-5xl rounded-xl border border-border bg-card p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="font-display text-xl font-bold uppercase tracking-wide text-foreground">{t.edit.title}</h2>
        <p className="text-sm text-muted-foreground">
          {reference.trackName} · {reference.carName}
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {field(ti.driverName, <input value={form.expertDriverName} maxLength={120} onChange={(e) => setForm({ ...form, expertDriverName: e.target.value })} className={`${inputClass} mt-1 ${problems.includes('expertDriverName') ? 'border-red-500' : ''}`} />)}
          {field(
            t.library.car,
            <select value={form.carId ?? ''} onChange={(e) => setForm({ ...form, carId: e.target.value ? Number(e.target.value) : null })} className={`${inputClass} mt-1`}>
              {form.carId == null && <option value="">{ti.chooseCar}</option>}
              {(catalog?.cars ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          {field(
            ti.simulator,
            <select value={form.simulator} onChange={(e) => setForm({ ...form, simulator: e.target.value })} className={`${inputClass} mt-1`}>
              {(catalog?.simulators ?? [form.simulator]).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
          {field(
            ti.officialLapTime,
            <>
              <input value={form.lapTime} placeholder={ti.lapTimePlaceholder} onChange={(e) => setForm({ ...form, lapTime: e.target.value })} className={`${inputClass} mt-1 font-mono ${problems.includes('lapTime') ? 'border-red-500' : ''}`} />
              <span className="text-[11px] text-muted-foreground">{t.edit.lapTimeHint}</span>
            </>
          )}
          {field(ti.sourceUrl, <input value={form.sourceUrl} maxLength={2048} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} className={`${inputClass} mt-1 ${problems.includes('sourceUrl') ? 'border-red-500' : ''}`} />)}
          {field(
            ti.visibility,
            <select value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as 'private' | 'admins' })} className={`${inputClass} mt-1`}>
              <option value="private">{t.visibility.private}</option>
              <option value="admins">{t.visibility.admins}</option>
            </select>
          )}
          {field(
            ti.redistribution,
            <select value={form.redistribution} onChange={(e) => setForm({ ...form, redistribution: e.target.value as typeof form.redistribution })} className={`${inputClass} mt-1`}>
              {(['notAuthorized', 'authorized', 'unknown'] as const).map((r) => (
                <option key={r} value={r}>
                  {t.redistribution[r]}
                </option>
              ))}
            </select>
          )}
          {field(ti.permissionNotes, <input value={form.permissionNotes} maxLength={2000} onChange={(e) => setForm({ ...form, permissionNotes: e.target.value })} className={`${inputClass} mt-1`} />)}
          {field(ti.notes, <textarea value={form.notes} rows={2} maxLength={4000} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={`${inputClass} mt-1`} />, true)}
        </div>
        <h3 className="mb-2 mt-5 font-display text-sm font-bold uppercase tracking-wider text-foreground">{ti.conditionsTitle}</h3>
        <ConditionsEditor draft={conditions} onChange={setConditions} problems={problems} />
        {error && <div className="mt-4 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={secondaryButton} onClick={onClose}>
            {t.cancel}
          </button>
          <button type="button" className={primaryButton} disabled={saving || !form.expertDriverName.trim()} onClick={save}>
            {t.save}
          </button>
        </div>
      </div>
    </div>
  );
}
