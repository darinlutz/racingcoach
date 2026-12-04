import type { Track3dText } from './track3dText';

// L’analyse 3D du circuit de Lap Compare, en français. Mêmes clés et {marqueurs} que track3dText.ts.
export const track3dFr: Track3dText = {
  title: 'Analyse 3D du circuit',
  intro: 'Les trajectoires des deux tours sur l’imagerie satellite en 3D, à leur propre altitude. Faites glisser pour tourner la vue, la molette pour zoomer, glissez avec le bouton droit pour l’incliner.',
  preview: 'Aperçu : seuls les administrateurs le voient pendant sa construction.',
  open: 'Ouvrir la vue 3D',
  loading: 'Chargement de la vue 3D…',
  modes: {
    label: 'Carte',
    satellite2d: 'Satellite 2D',
    satellite3d: 'Satellite 3D',
    photoreal: '3D photoréaliste',
    engineering: 'Ingénierie',
  },
  photorealUnavailable: 'La 3D photoréaliste n’est pas encore disponible.',
  camera: {
    label: 'Caméra',
    overview: 'Circuit entier',
    overhead: 'Vue de dessus',
    focus: 'Zone ciblée',
    focusNone: 'Choisissez d’abord une zone ciblée',
  },
  exaggeration: 'Relief ×{n}',
  exaggerationNote: 'L’exagération ne change que le dessin, jamais un chiffre.',
  height: { label: 'Hauteur', small: 'P', medium: 'M', large: 'G' },
  fullscreen: 'Plein écran',
  exitFullscreen: 'Quitter le plein écran',
  legend: { target: 'Cible', compare: 'Comparaison', outline: 'Contour du circuit' },
  panel: {
    show: 'Afficher le détail des tours',
    hide: 'Masquer le détail des tours',
    lapTime: 'Temps au tour',
    difference: 'Écart',
    differenceNote: 'Comparaison moins Cible : négatif, c’est du temps gagné',
    focus: 'Zone ciblée',
  },
  heights: {
    laps: 'Hauteurs : l’altitude propre des tours.',
    lapsOnTerrain: 'Sol : Cesium World Terrain. Hauteurs : l’altitude propre des tours, posée dessus.',
    flat: 'Dessiné à plat : ces tours n’ont pas d’altitude.',
  },
  notices: {
    noWebgl: 'Ce navigateur ne peut pas afficher de graphismes 3D (WebGL est désactivé ou indisponible), la vue 3D n’est donc pas disponible.',
    noPositions:
      'Aucun des tours n’a de positions sur le circuit, il n’y a donc pas de trajectoire à dessiner. Les tours iRacing les reçoivent une fois leur fichier .ibt lu après le relais ; ceux d’ACC et d’AC une fois leur circuit associé par un coach.',
    onePosition: 'Le tour {lap} n’a pas de positions sur le circuit, seul l’autre tour est donc dessiné.',
    noImagery: 'L’imagerie satellite n’est pas configurée, les lignes sont donc dessinées sur un fond uni.',
    noTerrain: 'Le relief n’est pas configuré, le sol est donc plat.',
    terrainFailed: 'Le relief n’a pas pu être chargé, le sol est donc plat.',
    loadFailed: 'La vue 3D n’a pas pu être chargée : {error}',
  },
};
