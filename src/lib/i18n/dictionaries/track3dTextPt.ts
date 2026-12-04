import type { Track3dText } from './track3dText';

// A Análise 3D da Pista do Lap Compare, em português. Mesmas chaves e {marcadores} que track3dText.ts.
export const track3dPt: Track3dText = {
  title: 'Análise 3D da Pista',
  intro: 'As trajetórias das duas voltas sobre imagens de satélite em 3D, na própria altitude delas. Arraste para girar a vista, role para dar zoom, arraste com o botão direito para inclinar.',
  preview: 'Prévia: só os administradores a veem enquanto está sendo construída.',
  open: 'Abrir vista 3D',
  loading: 'Carregando a vista 3D…',
  modes: {
    label: 'Mapa',
    satellite2d: 'Satélite 2D',
    satellite3d: 'Satélite 3D',
    photoreal: '3D fotorrealista',
    engineering: 'Engenharia',
  },
  photorealUnavailable: 'O 3D fotorrealista ainda não está disponível.',
  camera: {
    label: 'Câmera',
    overview: 'Pista inteira',
    overhead: 'De cima',
    focus: 'Área de foco',
    focusNone: 'Escolha uma área de foco primeiro',
  },
  exaggeration: 'Elevação ×{n}',
  exaggerationNote: 'O exagero muda só o desenho, nunca um número.',
  height: { label: 'Altura', small: 'P', medium: 'M', large: 'G' },
  fullscreen: 'Tela cheia',
  exitFullscreen: 'Sair da tela cheia',
  legend: { target: 'Alvo', compare: 'Comparação', outline: 'Contorno da pista' },
  panel: {
    show: 'Mostrar detalhes das voltas',
    hide: 'Ocultar detalhes das voltas',
    lapTime: 'Tempo de volta',
    difference: 'Diferença',
    differenceNote: 'Comparação menos Alvo: negativo é tempo ganho',
    focus: 'Área de foco',
  },
  heights: {
    laps: 'Alturas: a própria altitude das voltas.',
    lapsOnTerrain: 'Solo: Cesium World Terrain. Alturas: a própria altitude das voltas, colocada sobre ele.',
    flat: 'Desenhado plano: estas voltas não têm altitude.',
  },
  notices: {
    noWebgl: 'Este navegador não consegue mostrar gráficos 3D (o WebGL está desligado ou indisponível), então a vista 3D não está disponível.',
    noPositions:
      'Nenhuma das voltas tem posições na pista, então não há trajetória para desenhar. As voltas do iRacing as recebem depois que o arquivo .ibt é lido ao fim do stint; as do ACC e do AC quando um treinador mapeia a pista delas.',
    onePosition: 'A volta {lap} não tem posições na pista, então só a outra volta é desenhada.',
    noImagery: 'As imagens de satélite não estão configuradas, então as linhas são desenhadas sobre um fundo liso.',
    noTerrain: 'O terreno não está configurado, então o solo é plano.',
    terrainFailed: 'Não foi possível carregar o terreno, então o solo é plano.',
    loadFailed: 'Não foi possível carregar a vista 3D: {error}',
  },
};
