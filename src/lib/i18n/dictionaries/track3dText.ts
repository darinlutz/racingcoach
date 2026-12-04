// Lap Compare's 3D Track Analysis (src/components/track3d/), in English. The other languages have the same keys and
// {placeholders} (track3dTextPt.ts, ...).
export const track3dEn = {
  title: '3D Track Analysis',
  intro: 'Both laps’ driving lines on satellite imagery in 3D, at their own altitude. Drag to turn the view, scroll to zoom, right-drag to tilt.',
  preview: 'Preview: only Admins see it while it’s being built.',
  open: 'Open 3D view',
  loading: 'Loading the 3D view…',
  modes: {
    label: 'Map',
    satellite2d: '2D Satellite',
    satellite3d: '3D Satellite',
    photoreal: 'Photorealistic 3D',
    engineering: 'Engineering',
  },
  photorealUnavailable: 'Photorealistic 3D isn’t available yet.',
  camera: {
    label: 'Camera',
    overview: 'Whole track',
    overhead: 'Overhead',
    focus: 'Focus area',
    focusNone: 'Pick a focus area first',
  },
  exaggeration: 'Elevation ×{n}',
  exaggerationNote: 'Exaggeration changes only the drawing, never a figure.',
  height: { label: 'Height', small: 'S', medium: 'M', large: 'L' },
  fullscreen: 'Fullscreen',
  exitFullscreen: 'Exit fullscreen',
  legend: { target: 'Target', compare: 'Compare', outline: 'Track outline' },
  panel: {
    show: 'Show lap details',
    hide: 'Hide lap details',
    lapTime: 'Lap time',
    difference: 'Difference',
    differenceNote: 'Compare minus Target: negative is time gained',
    focus: 'Focus area',
  },
  heights: {
    laps: 'Heights: the laps’ own altitude.',
    lapsOnTerrain: 'Ground: Cesium World Terrain. Heights: the laps’ own altitude, placed on it.',
    flat: 'Drawn flat: these laps have no altitude.',
  },
  notices: {
    noWebgl: 'This browser can’t show 3D graphics (WebGL is off or unavailable), so the 3D view isn’t available.',
    noPositions:
      'Neither lap has track positions, so there’s no driving line to draw. iRacing laps get them once their .ibt file is read after the stint; ACC and AC laps once a Coach maps their track.',
    onePosition: 'The {lap} lap has no track positions, so only the other lap is drawn.',
    noImagery: 'Satellite imagery isn’t set up, so the lines are drawn on a plain background.',
    noTerrain: 'Terrain isn’t set up, so the ground is flat.',
    terrainFailed: 'Terrain couldn’t be loaded, so the ground is flat.',
    loadFailed: 'The 3D view couldn’t be loaded: {error}',
  },
};

export type Track3dText = typeof track3dEn;
