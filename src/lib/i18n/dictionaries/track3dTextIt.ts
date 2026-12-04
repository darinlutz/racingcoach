import type { Track3dText } from './track3dText';

// L’analisi 3D del tracciato di Lap Compare, in italiano. Stesse chiavi e {segnaposto} di track3dText.ts.
export const track3dIt: Track3dText = {
  title: 'Analisi 3D del tracciato',
  intro: 'Le traiettorie dei due giri sulle immagini satellitari in 3D, alla loro altitudine. Trascina per ruotare la vista, scorri per lo zoom, trascina con il tasto destro per inclinarla.',
  preview: 'Anteprima: solo gli amministratori la vedono mentre è in costruzione.',
  open: 'Apri la vista 3D',
  loading: 'Caricamento della vista 3D…',
  modes: {
    label: 'Mappa',
    satellite2d: 'Satellite 2D',
    satellite3d: 'Satellite 3D',
    photoreal: '3D fotorealistico',
    engineering: 'Ingegneria',
  },
  photorealUnavailable: 'Il 3D fotorealistico non è ancora disponibile.',
  camera: {
    label: 'Telecamera',
    overview: 'Tutto il tracciato',
    overhead: 'Dall’alto',
    focus: 'Area di interesse',
    focusNone: 'Scegli prima un’area di interesse',
  },
  exaggeration: 'Altimetria ×{n}',
  exaggerationNote: 'L’esagerazione cambia solo il disegno, mai un valore.',
  height: { label: 'Altezza', small: 'S', medium: 'M', large: 'L' },
  fullscreen: 'Schermo intero',
  exitFullscreen: 'Esci dallo schermo intero',
  legend: { target: 'Obiettivo', compare: 'Confronto', outline: 'Contorno del tracciato' },
  panel: {
    show: 'Mostra i dettagli dei giri',
    hide: 'Nascondi i dettagli dei giri',
    lapTime: 'Tempo sul giro',
    difference: 'Differenza',
    differenceNote: 'Confronto meno Obiettivo: negativo è tempo guadagnato',
    focus: 'Area di interesse',
  },
  heights: {
    laps: 'Altezze: l’altitudine dei giri stessi.',
    lapsOnTerrain: 'Suolo: Cesium World Terrain. Altezze: l’altitudine dei giri stessi, posata sopra.',
    flat: 'Disegnato in piano: questi giri non hanno altitudine.',
  },
  notices: {
    noWebgl: 'Questo browser non può mostrare grafica 3D (WebGL è disattivato o non disponibile), quindi la vista 3D non è disponibile.',
    noPositions:
      'Nessuno dei due giri ha posizioni in pista, quindi non c’è traiettoria da disegnare. I giri di iRacing le ricevono quando il loro file .ibt viene letto dopo lo stint; quelli di ACC e AC quando un coach associa il loro tracciato.',
    onePosition: 'Il giro {lap} non ha posizioni in pista, quindi viene disegnato solo l’altro giro.',
    noImagery: 'Le immagini satellitari non sono configurate, quindi le linee sono disegnate su uno sfondo semplice.',
    noTerrain: 'Il terreno non è configurato, quindi il suolo è piatto.',
    terrainFailed: 'Non è stato possibile caricare il terreno, quindi il suolo è piatto.',
    loadFailed: 'Non è stato possibile caricare la vista 3D: {error}',
  },
};
