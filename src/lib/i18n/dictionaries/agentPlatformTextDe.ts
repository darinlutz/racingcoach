import { agentPlatformEn, type AgentPlatformText } from './agentPlatformText.ts';

export const agentPlatformDe: AgentPlatformText = {
  ...agentPlatformEn,
  title: 'Agentenverwaltung',
  intro: 'Autonome Worker auf diesem Mac. Aufträge stehen in der Website-Datenbank; der Worker öffnet nie die Produktionsdatenbank. Nichts wird ohne Freigabe veröffentlicht.',
  groups: { operate: 'Betrieb', factory: 'Circuit Factory', learn: 'Lernen' },
  sections: {
    overview: 'Übersicht',
    agents: 'Agenten',
    queue: 'Warteschlange',
    active: 'Aktive Läufe',
    history: 'Verlauf',
    circuitFactory: 'Circuit Factory',
    blender: 'Blender',
    evaluations: 'Bewertungen',
    pilot: 'Pilot-Coaching',
    schedules: 'Zeitpläne',
    resources: 'Ressourcen',
    memory: 'Agentengedächtnis',
    settings: 'Einstellungen',
  },
};
