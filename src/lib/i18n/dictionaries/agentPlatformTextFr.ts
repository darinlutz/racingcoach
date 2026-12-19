import { agentPlatformEn, type AgentPlatformText } from './agentPlatformText.ts';

export const agentPlatformFr: AgentPlatformText = {
  ...agentPlatformEn,
  title: 'Gestion des agents',
  intro: 'Workers autonomes sur ce Mac. Les tâches sont stockées sur le site ; le worker n’ouvre jamais la base de production. Rien n’est publié sans votre accord.',
  groups: { operate: 'Exploitation', factory: 'Usine de circuits', learn: 'Apprentissage' },
  sections: {
    overview: 'Aperçu',
    agents: 'Agents',
    queue: 'File',
    active: 'Exécutions actives',
    history: 'Historique',
    circuitFactory: 'Usine de circuits',
    blender: 'Blender',
    evaluations: 'Évaluations',
    pilot: 'Coaching pilote',
    schedules: 'Planifications',
    resources: 'Ressources',
    memory: 'Mémoire des agents',
    settings: 'Réglages',
  },
};
