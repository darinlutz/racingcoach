import { agentPlatformEn, type AgentPlatformText } from './agentPlatformText.ts';

export const agentPlatformPt: AgentPlatformText = {
  ...agentPlatformEn,
  title: 'Gestão de agentes',
  intro: 'Workers autónomos neste Mac. Os trabalhos ficam no site; o worker não abre a base de produção. Nada é publicado sem a sua aprovação.',
  groups: { operate: 'Operar', factory: 'Fábrica de circuitos', learn: 'Aprendizagem' },
  sections: {
    overview: 'Visão geral',
    agents: 'Agentes',
    queue: 'Fila',
    active: 'Execuções ativas',
    history: 'Histórico',
    circuitFactory: 'Fábrica de circuitos',
    blender: 'Blender',
    evaluations: 'Avaliações',
    pilot: 'Coaching piloto',
    schedules: 'Agendamentos',
    resources: 'Recursos',
    memory: 'Memória dos agentes',
    settings: 'Definições',
  },
};
