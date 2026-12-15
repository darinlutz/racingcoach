import Image from 'next/image';
import { useEffect, useState } from 'react';
import { decodeLandscape, elevationName, groundElevation, landscapes, type Landscape } from '@/lib/virtualCircuit/landscape';

export type VenueReference = { key: string; id: string; name: string };

export default function RoadVenueReview({ references }: { references: VenueReference[] }) {
  const [key, setKey] = useState('');
  const selected = references.find(item => item.key === key);
  return <details className="space-y-3 rounded-xl border border-border bg-card p-4">
    <summary className="cursor-pointer font-semibold">Road course venue references ({references.length} layouts)</summary>
    <p>These venues have imagery and terrain. Their layouts still need a measured lap and placement review before editing or publishing.</p>
    <label className="block max-w-lg">Venue and layout
      <select className="mt-1 block w-full rounded-md border border-border bg-background px-3 py-2"
        value={key} onChange={event => setKey(event.target.value)}>
        <option value="">Select a venue to inspect</option>
        {references.map(item => <option key={item.key} value={item.key}>{item.name}</option>)}
      </select>
    </label>
    {selected && <VenuePhoto key={selected.id} reference={selected} />}
  </details>;
}

function VenuePhoto({ reference }: { reference: VenueReference }) {
  const { id, name } = reference;
  const source = landscapes.get(id)!;
  const [ground, setGround] = useState<Landscape | null>();
  const [point, setPoint] = useState({ x: 0.5, y: 0.5 });
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${source.base}/ground.bin`, { signal: controller.signal })
      .then(response => response.ok ? response.arrayBuffer() : null)
      .then(buffer => setGround(buffer ? decodeLandscape(id, buffer) : null))
      .catch(() => { if (!controller.signal.aborted) setGround(null); });
    return () => controller.abort();
  }, [id, source]);
  const { cols, rows, west, east, north, south } = source;
  // The exported pixels are square in degrees. Correct their aspect ratio at this latitude.
  const aspectRatio = cols * Math.cos((north + south) * Math.PI / 360) / rows;
  const col = Math.min(cols - 1, Math.floor(point.x * cols));
  const row = Math.min(rows - 1, Math.floor(point.y * rows));
  return <figure className="max-w-4xl space-y-2">
    <p>Move over the photo or tap to inspect elevation. <a className="underline" href={`${source.base}/aerial-3780.webp`} target="_blank" rel="noreferrer">Open full resolution</a></p>
    <div className="relative cursor-crosshair" style={{ aspectRatio }} onPointerMove={inspect} onPointerDown={inspect}>
      <Image unoptimized src={`${source.base}/aerial-1890.webp`} alt={`Venue aerial for ${name}`}
        fill className="rounded-lg" />
      <span className="pointer-events-none absolute size-3 -translate-1/2 rounded-full border-2 border-white bg-black/50 shadow"
        style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }} />
    </div>
    <figcaption className="tabular-nums">
      {(north - point.y * (north - south)).toFixed(5)}°, {(west + point.x * (east - west)).toFixed(5)}° · {' '}
      {ground ? `${groundElevation(ground, row * cols + col).toFixed(1)} m`
        : ground === null ? 'Elevation unavailable' : 'Loading elevation…'} · {elevationName(source)}
      <p className="text-xs text-muted-foreground">{source.credit}</p>
    </figcaption>
  </figure>;

  function inspect(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    setPoint({ x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) });
  }
}
