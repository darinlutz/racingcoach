import { agentPlatformEn, type AgentPlatformText } from './agentPlatformText.ts';

export const agentPlatformIt: AgentPlatformText = {
  ...agentPlatformEn,
  title: 'Gestione agenti',
  intro: 'Worker autonomi su questo Mac. I lavori restano sul sito; il worker non apre il database di produzione. Nulla viene pubblicato senza approvazione.',
  groups: { operate: 'Operare', factory: 'Fabbrica circuiti', learn: 'Apprendimento' },
  sections: {
    overview: 'Panoramica',
    agents: 'Agenti',
    queue: 'Coda',
    active: 'Esecuzioni attive',
    history: 'Cronologia',
    circuitFactory: 'Fabbrica circuiti',
    blender: 'Blender',
    evaluations: 'Valutazioni',
    pilot: 'Coaching pilota',
    schedules: 'Pianificazioni',
    resources: 'Risorse',
    memory: 'Memoria agenti',
    settings: 'Impostazioni',
  },
};
