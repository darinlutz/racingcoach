'use client';

// The Live Racing page's and TV Broadcast Mode's switch between the track map (off, the default) and the Circle view
// (on, LiveTrackMap's circle): the track map's name, a sliding switch, the Circle's name. On the TV it's bigger and
// reached with the remote's D-pad (data-tv-focus).

export default function MapViewSwitch({
  circle,
  onChange,
  label,
  trackMapLabel,
  circleLabel,
  tv = false,
}: {
  circle: boolean;
  onChange: (circle: boolean) => void;
  // What the switch does, for screen readers
  label: string;
  trackMapLabel: string;
  circleLabel: string;
  tv?: boolean;
}) {
  const text = tv ? 'text-[24px] font-semibold' : 'text-xs';
  const track = tv ? 'h-9 w-[68px] p-1' : 'h-5 w-9 p-0.5';
  const knob = tv ? 'size-7' : 'size-4';
  const slide = tv ? 'translate-x-8' : 'translate-x-4';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={circle}
      aria-label={label}
      onClick={() => onChange(!circle)}
      data-track="liveRacing.mapView"
      data-tv-focus={tv ? true : undefined}
      data-testid="map-view-switch"
      className={`inline-flex items-center gap-2 font-medium ${text} ${
        tv ? 'h-[68px] gap-3 rounded-xl bg-[#1b222d] px-6 text-white outline-none focus:ring-[6px] focus:ring-[#ffd400]' : 'rounded-md'
      }`}
    >
      <span className={circle ? (tv ? 'text-[#8b95a3]' : 'text-muted-foreground') : tv ? 'text-white' : 'text-foreground'}>
        {trackMapLabel}
      </span>
      <span
        aria-hidden
        className={`relative inline-flex shrink-0 items-center rounded-full transition-colors ${track} ${
          circle ? (tv ? 'bg-[#e10600]' : 'bg-primary') : tv ? 'bg-[#3a4250]' : 'bg-muted-foreground/40'
        }`}
      >
        <span className={`${knob} rounded-full bg-white shadow transition-transform ${circle ? slide : 'translate-x-0'}`} />
      </span>
      <span className={circle ? (tv ? 'text-white' : 'text-foreground') : tv ? 'text-[#8b95a3]' : 'text-muted-foreground'}>
        {circleLabel}
      </span>
    </button>
  );
}
