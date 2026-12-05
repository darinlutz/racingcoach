import type { Track3dText } from './track3dText';

// El Análisis 3D de la Pista de Lap Compare, en español. Mismas claves y {marcadores} que track3dText.ts.
export const track3dEs: Track3dText = {
  title: 'Análisis 3D de la Pista',
  intro: 'Las trazadas de las dos vueltas sobre imágenes satelitales en 3D, a su propia altitud. Arrastra para girar la vista, desplázate para hacer zoom, arrastra con el botón derecho para inclinarla.',
  preview: 'Vista previa: solo los administradores la ven mientras se construye.',
  open: 'Abrir vista 3D',
  loading: 'Cargando la vista 3D…',
  modes: {
    label: 'Mapa',
    satellite2d: 'Satélite 2D',
    satellite3d: 'Satélite 3D',
    photoreal: '3D fotorrealista',
    engineering: 'Ingeniería',
  },
  photorealUnavailable: 'El 3D fotorrealista aún no está disponible.',
  camera: {
    label: 'Cámara',
    overview: 'Toda la pista',
    overhead: 'Cenital',
    focus: 'Área de enfoque',
    focusNone: 'Elige primero un área de enfoque',
  },
  exaggeration: 'Elevación ×{n}',
  exaggerationNote: 'La exageración solo cambia el dibujo, nunca una cifra.',
  height: { label: 'Altura', small: 'S', medium: 'M', large: 'L' },
  fullscreen: 'Pantalla completa',
  exitFullscreen: 'Salir de pantalla completa',
  legend: { target: 'Objetivo', compare: 'Comparación', outline: 'Contorno de la pista' },
  panel: {
    show: 'Mostrar detalles de las vueltas',
    hide: 'Ocultar detalles de las vueltas',
    lapTime: 'Tiempo de vuelta',
    difference: 'Diferencia',
    differenceNote: 'Comparación menos Objetivo: negativo es tiempo ganado',
    focus: 'Área de enfoque',
  },
  heights: {
    laps: 'Alturas: la propia altitud de las vueltas.',
    lapsOnTerrain: 'Suelo: Cesium World Terrain. Alturas: la propia altitud de las vueltas, colocada sobre él.',
    flat: 'Dibujado plano: estas vueltas no tienen altitud.',
  },
  notices: {
    noWebgl: 'Este navegador no puede mostrar gráficos 3D (WebGL está desactivado o no disponible), así que la vista 3D no está disponible.',
    noPositions:
      'Ninguna de las vueltas tiene posiciones en la pista, así que no hay trazada que dibujar. Las vueltas de iRacing las reciben cuando se lee su archivo .ibt al terminar el stint; las de ACC y AC cuando un coach mapea su pista.',
    onePosition: 'La vuelta {lap} no tiene posiciones en la pista, así que solo se dibuja la otra vuelta.',
    noImagery: 'Las imágenes satelitales no están configuradas, así que las líneas se dibujan sobre un fondo liso.',
    noTerrain: 'El terreno no está configurado, así que el suelo es plano.',
    terrainFailed: 'No se pudo cargar el terreno, así que el suelo es plano.',
    loadFailed: 'No se pudo cargar la vista 3D: {error}',
  },
};
