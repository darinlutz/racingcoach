import type { Track3dText } from './track3dText';

// Die 3D-Streckenanalyse von Lap Compare, auf Deutsch. Dieselben Schlüssel und {Platzhalter} wie track3dText.ts.
export const track3dDe: Track3dText = {
  title: '3D-Streckenanalyse',
  intro: 'Die Fahrlinien beider Runden auf Satellitenbildern in 3D, in ihrer eigenen Höhe. Ziehen dreht die Ansicht, Scrollen zoomt, Ziehen mit der rechten Maustaste neigt sie.',
  preview: 'Vorschau: Nur Admins sehen sie, solange sie entsteht.',
  open: '3D-Ansicht öffnen',
  loading: '3D-Ansicht wird geladen…',
  modes: {
    label: 'Karte',
    satellite2d: '2D-Satellit',
    satellite3d: '3D-Satellit',
    photoreal: 'Fotorealistisches 3D',
    engineering: 'Engineering',
  },
  photorealUnavailable: 'Fotorealistisches 3D ist noch nicht verfügbar.',
  camera: {
    label: 'Kamera',
    overview: 'Ganze Strecke',
    overhead: 'Von oben',
    focus: 'Fokusbereich',
    focusNone: 'Wähle zuerst einen Fokusbereich',
  },
  exaggeration: 'Höhe ×{n}',
  exaggerationNote: 'Die Überhöhung ändert nur die Darstellung, nie einen Wert.',
  height: { label: 'Höhe', small: 'S', medium: 'M', large: 'L' },
  fullscreen: 'Vollbild',
  exitFullscreen: 'Vollbild beenden',
  legend: { target: 'Ziel', compare: 'Vergleich', outline: 'Streckenumriss' },
  panel: {
    show: 'Rundendetails anzeigen',
    hide: 'Rundendetails ausblenden',
    lapTime: 'Rundenzeit',
    difference: 'Differenz',
    differenceNote: 'Vergleich minus Ziel: negativ ist gewonnene Zeit',
    focus: 'Fokusbereich',
  },
  heights: {
    laps: 'Höhen: die eigene Höhe der Runden.',
    lapsOnTerrain: 'Boden: Cesium World Terrain. Höhen: die eigene Höhe der Runden, darauf gesetzt.',
    flat: 'Flach gezeichnet: Diese Runden haben keine Höhe.',
  },
  notices: {
    noWebgl: 'Dieser Browser kann keine 3D-Grafik anzeigen (WebGL ist aus oder nicht verfügbar), daher ist die 3D-Ansicht nicht verfügbar.',
    noPositions:
      'Keine der Runden hat Streckenpositionen, daher gibt es keine Fahrlinie zu zeichnen. iRacing-Runden bekommen sie, sobald ihre .ibt-Datei nach dem Stint gelesen ist; ACC- und AC-Runden, sobald ein Coach ihre Strecke zuordnet.',
    onePosition: 'Die {lap}-Runde hat keine Streckenpositionen, daher wird nur die andere Runde gezeichnet.',
    noImagery: 'Satellitenbilder sind nicht eingerichtet, daher werden die Linien auf einem schlichten Hintergrund gezeichnet.',
    noTerrain: 'Gelände ist nicht eingerichtet, daher ist der Boden flach.',
    terrainFailed: 'Das Gelände konnte nicht geladen werden, daher ist der Boden flach.',
    loadFailed: 'Die 3D-Ansicht konnte nicht geladen werden: {error}',
  },
};
