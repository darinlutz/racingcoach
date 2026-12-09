'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import ParamRow from '@/components/broadcastCameras/ParamRow';
import {
  RANGES,
  areaHeight,
  cameraTarget,
  coveragePercent,
  defaultCamera,
  dollyToCoverage,
  lookAt,
  shareForCoverage,
  type CameraNumber,
  type DefaultCamera,
  type LocalCamera,
} from '@/lib/broadcastCameras/cameraRules';
import { DEFAULT_FOVY, type OutlineGeometry } from '@/lib/liveMap3d';
import { DISTANCE_UNIT, distanceFromMeters, type Units } from '@/lib/units';

// The 3D Camera Manager's settings panels (docs/broadcast-cameras.md). Only what is stored is a setting of its own;
// zoom, coverage and the point looked at are shown and can be changed too, but each changes a stored setting rather
// than competing with it: zoom is the field of view said another way, coverage moves the camera along its line of
// sight (cameraRules.ts' dollyToCoverage), and the target turns it where it stands (lookAt). Distances are shown in the
// Admin's Preferred Units and kept in meters.

const RAD = Math.PI / 180;
// Zoom: 1× is the Live Racing cameras' field of view; twice the zoom is half the view's height at the same distance
export const zoomOfFov = (fov: number) => Math.tan((DEFAULT_FOVY / 2) * RAD) / Math.tan((fov / 2) * RAD);
export const fovOfZoom = (zoom: number) => (2 * Math.atan(Math.tan((DEFAULT_FOVY / 2) * RAD) / zoom)) / RAD;
const ZOOM_RANGE = { min: zoomOfFov(RANGES.fov.max), max: zoomOfFov(RANGES.fov.min) };

const show = (meters: number, units: Units) => distanceFromMeters(meters, units);
const meters = (value: number, units: Units) => value / distanceFromMeters(1, units);
// Distance steps: half a meter or a foot fine, 10 m or 25 ft coarse
const distanceSteps = (units: Units) => (units === 'metric' ? { fine: 0.5, coarse: 10 } : { fine: 1, coarse: 25 });

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-2 rounded-lg border border-border p-3">
      <legend className="px-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

export function CameraEditor({
  geometry,
  number,
  camera,
  heightScale,
  disabled,
  onChange,
}: {
  geometry: OutlineGeometry;
  number: CameraNumber;
  camera: LocalCamera;
  heightScale: number;
  disabled: boolean;
  onChange: (camera: LocalCamera) => void;
}) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.broadcastCameras;
  const units = useUnits();
  const unit = DISTANCE_UNIT[units];
  const steps = distanceSteps(units);
  const plane = areaHeight(geometry, number, heightScale);
  const { target } = cameraTarget(camera, plane);
  const coverage = coveragePercent(geometry, number, camera, heightScale);
  const pos = { min: show(RANGES.position.min, units), max: show(RANGES.position.max, units) };
  const row = { disabled, digits: 1 };

  return (
    <div className="space-y-3" data-testid="camera-editor">
      <Group title={t.groupPosition}>
        <ParamRow {...row} label={t.x} help={t.help.x} value={show(camera.eye[0], units)} {...pos} {...steps} unit={unit} testId="camera-x"
          onChange={(v) => onChange({ ...camera, eye: [meters(v, units), camera.eye[1]] })} />
        <ParamRow {...row} label={t.y} help={t.help.y} value={show(camera.eye[1], units)} {...pos} {...steps} unit={unit} testId="camera-y"
          onChange={(v) => onChange({ ...camera, eye: [camera.eye[0], meters(v, units)] })} />
        <ParamRow {...row} label={t.altitude} help={t.help.altitude} value={show(camera.altitude, units)}
          min={show(RANGES.altitude.min, units)} max={show(RANGES.altitude.max, units)} {...steps} unit={unit} testId="camera-altitude"
          onChange={(v) => onChange({ ...camera, altitude: meters(v, units) })} />
      </Group>
      <Group title={t.groupOrientation}>
        <ParamRow {...row} label={t.heading} help={t.help.heading} value={camera.heading} min={0} max={360} fine={RANGES.heading.fine} coarse={RANGES.heading.coarse}
          unit="°" wrap testId="camera-heading" onChange={(v) => onChange({ ...camera, heading: v })} />
        <ParamRow {...row} label={t.tilt} help={t.help.tilt} value={camera.tilt} min={RANGES.tilt.min} max={RANGES.tilt.max} fine={RANGES.tilt.fine}
          coarse={RANGES.tilt.coarse} unit="°" testId="camera-tilt" onChange={(v) => onChange({ ...camera, tilt: v })} />
      </Group>
      <Group title={t.groupOptics}>
        <ParamRow {...row} label={t.fov} help={t.help.fov} value={camera.fov} min={RANGES.fov.min} max={RANGES.fov.max} fine={RANGES.fov.fine}
          coarse={RANGES.fov.coarse} unit="°" testId="camera-fov" onChange={(v) => onChange({ ...camera, fov: v })} />
        <ParamRow {...row} digits={2} label={t.zoom} help={t.help.zoom} value={zoomOfFov(camera.fov)} {...ZOOM_RANGE} fine={0.01} coarse={0.1}
          unit="×" testId="camera-zoom" onChange={(v) => onChange({ ...camera, fov: fovOfZoom(v) })} />
        <ParamRow {...row} digits={0} label={t.coverage} help={t.help.coverage} value={coverage} min={RANGES.coverage.min} max={RANGES.coverage.max}
          fine={RANGES.coverage.fine} coarse={RANGES.coverage.coarse} unit="%" testId="camera-coverage"
          onChange={(v) => onChange(dollyToCoverage(geometry, number, camera, v, heightScale))} />
      </Group>
      <Group title={t.groupTarget}>
        <ParamRow {...row} label={t.targetX} help={t.help.target} value={show(target[0], units)} {...pos} {...steps} unit={unit} testId="camera-target-x"
          onChange={(v) => onChange(lookAt(camera, [meters(v, units), target[1], plane]))} />
        <ParamRow {...row} label={t.targetY} help={t.help.target} value={show(target[1], units)} {...pos} {...steps} unit={unit} testId="camera-target-y"
          onChange={(v) => onChange(lookAt(camera, [target[0], meters(v, units), plane]))} />
      </Group>
    </div>
  );
}

export function DefaultEditor({
  geometry,
  number,
  value,
  heightScale,
  onChange,
}: {
  geometry: OutlineGeometry | null;
  number: CameraNumber;
  value: DefaultCamera;
  heightScale: number;
  onChange: (value: DefaultCamera) => void;
}) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.broadcastCameras;
  const coverage = geometry ? coveragePercent(geometry, number, defaultCamera(geometry, number, value, undefined, heightScale), heightScale) : null;
  return (
    <div className="space-y-3" data-testid="default-editor">
      <Group title={t.groupOrientation}>
        <ParamRow digits={1} label={t.tilt} help={t.help.tilt} value={value.tiltDeg} min={RANGES.tilt.min} max={RANGES.tilt.max} fine={RANGES.tilt.fine}
          coarse={RANGES.tilt.coarse} unit="°" testId="default-tilt" onChange={(v) => onChange({ ...value, tiltDeg: v })} />
      </Group>
      <Group title={t.groupOptics}>
        <ParamRow digits={0} label={t.share} help={t.help.share} value={value.share * 100} min={RANGES.share.min * 100} max={RANGES.share.max * 100}
          fine={1} coarse={5} unit="%" testId="default-share" onChange={(v) => onChange({ ...value, share: Math.round(v) / 100 })} />
        <ParamRow digits={1} label={t.fov} help={t.help.fov} value={value.fovDeg} min={RANGES.fov.min} max={RANGES.fov.max} fine={RANGES.fov.fine}
          coarse={RANGES.fov.coarse} unit="°" testId="default-fov" onChange={(v) => onChange({ ...value, fovDeg: v })} />
        {geometry && coverage !== null && (
          <ParamRow digits={0} label={t.coverage} help={t.help.coverage} value={coverage} min={RANGES.coverage.min} max={RANGES.coverage.max}
            fine={RANGES.coverage.fine} coarse={RANGES.coverage.coarse} unit="%" testId="default-coverage"
            onChange={(v) => onChange({ ...value, share: shareForCoverage(geometry, number, value, v, heightScale) })} />
        )}
      </Group>
    </div>
  );
}
