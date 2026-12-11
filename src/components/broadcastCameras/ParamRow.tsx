'use client';

import { useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';

// One setting in the 3D Camera Manager's editor (docs/broadcast-cameras.md): a slider for quick moves, a number box for
// an exact value (taken on Enter or leaving the box; anything outside the range is brought into it, and anything that
// isn't a number puts the box back), and fine and coarse step buttons. Values are in the units shown; the caller
// converts. Wraps instead of stopping at the ends when `wrap` (heading).

export default function ParamRow({
  label,
  help,
  value,
  min,
  max,
  fine,
  coarse,
  unit,
  digits,
  wrap = false,
  disabled = false,
  onChange,
  testId,
}: {
  label: string;
  help: string;
  value: number;
  min: number;
  max: number;
  fine: number;
  coarse: number;
  unit: string;
  digits: number;
  wrap?: boolean;
  disabled?: boolean;
  onChange: (value: number) => void;
  testId: string;
}) {
  const { t } = useLanguage();
  const text = t.broadcastCameras;
  const shown = value.toFixed(digits);
  // What's being typed, for the value it was typed over (a value changed elsewhere, e.g. by the 3D preview, shows)
  const [typing, setTyping] = useState<{ text: string; over: string } | null>(null);
  const typed = typing && typing.over === shown ? typing.text : null;
  const setTyped = (text: string | null) => setTyping(text === null ? null : { text, over: shown });

  const set = (v: number) => {
    if (!Number.isFinite(v)) return;
    const span = max - min;
    const next = wrap ? ((((v - min) % span) + span) % span) + min : Math.min(max, Math.max(min, v));
    onChange(Number(next.toFixed(Math.max(digits, 3))));
  };
  const commit = () => {
    if (typed === null) return;
    const v = Number(typed.replace(',', '.'));
    setTyped(null);
    if (typed.trim() !== '' && Number.isFinite(v)) set(v);
  };
  const step = (delta: number) => set(value + delta);
  const button =
    'flex h-6 min-w-6 items-center justify-center rounded border border-border px-1 text-[10px] text-muted-foreground hover:border-primary hover:text-foreground disabled:opacity-40';

  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1" title={help}>
      <label htmlFor={testId} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="flex items-center gap-1">
        <input
          id={testId}
          type="text"
          inputMode="decimal"
          value={typed ?? shown}
          disabled={disabled}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            if (e.key === 'Escape') setTyped(null);
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              step((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? coarse : fine));
            }
          }}
          className="w-20 rounded border border-border bg-background px-1.5 py-0.5 text-right font-mono text-xs text-foreground focus:border-primary focus:outline-none disabled:opacity-50"
          data-testid={testId}
          data-no-track
        />
        <span className="w-6 text-[11px] text-muted-foreground">{unit}</span>
        <button type="button" className={button} disabled={disabled} onClick={() => step(-coarse)} aria-label={`${label} −${coarse} (${text.coarse})`}>
          <Minus className="h-3 w-3" />
          <Minus className="-ml-1.5 h-3 w-3" />
        </button>
        <button type="button" className={button} disabled={disabled} onClick={() => step(-fine)} aria-label={`${label} −${fine} (${text.fine})`}>
          <Minus className="h-3 w-3" />
        </button>
        <button type="button" className={button} disabled={disabled} onClick={() => step(fine)} aria-label={`${label} +${fine} (${text.fine})`}>
          <Plus className="h-3 w-3" />
        </button>
        <button type="button" className={button} disabled={disabled} onClick={() => step(coarse)} aria-label={`${label} +${coarse} (${text.coarse})`}>
          <Plus className="h-3 w-3" />
          <Plus className="-ml-1.5 h-3 w-3" />
        </button>
      </div>
      <span />
      <input
        type="range"
        min={min}
        max={max}
        step={fine}
        value={Math.min(max, Math.max(min, value))}
        disabled={disabled}
        onChange={(e) => set(Number(e.target.value))}
        className="w-full accent-primary"
        aria-label={label}
        data-no-track
      />
    </div>
  );
}
