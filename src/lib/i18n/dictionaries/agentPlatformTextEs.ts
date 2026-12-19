import { agentPlatformEn, type AgentPlatformText } from './agentPlatformText.ts';

export const agentPlatformEs: AgentPlatformText = {
  ...agentPlatformEn,
  title: 'Gestión de agentes',
  intro: 'Trabajadores autónomos en este Mac. Los trabajos se guardan en el sitio; el worker no abre la base de producción. Nada se publica sin su aprobación.',
  groups: { operate: 'Operar', factory: 'Fábrica de circuitos', learn: 'Aprendizaje' },
  sections: {
    overview: 'Resumen',
    agents: 'Agentes',
    queue: 'Cola',
    active: 'Ejecuciones activas',
    history: 'Historial',
    circuitFactory: 'Fábrica de circuitos',
    blender: 'Blender',
    evaluations: 'Evaluaciones',
    pilot: 'Pilotaje de coaching',
    schedules: 'Programaciones',
    resources: 'Recursos',
    memory: 'Memoria del agente',
    settings: 'Ajustes',
  },
};
