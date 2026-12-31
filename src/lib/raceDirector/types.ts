// AI Race Director's vocabulary (docs/ai-race-director.md). Pure: shared by the detector, the server and the page.

// Bumped when detection would find something else in the same timeline; the race then offers to be analyzed again
export const DETECTOR_VERSION = 1;

export const EVENT_CATEGORIES = ['race', 'overtake', 'battle', 'incident', 'pit', 'lap', 'caution'] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

// What happened, with the finer kinds of each. A type whose name starts with "possible" is an inference
export const EVENT_TYPES = {
  formationLap: { category: 'race', subtypes: [] },
  raceStart: { category: 'race', subtypes: ['standing', 'rolling'] },
  firstLap: { category: 'race', subtypes: ['gained', 'lost'] },
  whiteFlag: { category: 'race', subtypes: [] },
  finalLap: { category: 'race', subtypes: ['gained', 'lost'] },
  checkeredFlag: { category: 'race', subtypes: [] },
  finish: { category: 'race', subtypes: ['winner', 'driver'] },
  closeFinish: { category: 'race', subtypes: [] },
  leadChange: { category: 'race', subtypes: ['overall', 'class'] },
  joinedLate: { category: 'race', subtypes: [] },
  recordingGap: { category: 'race', subtypes: [] },
  driverChange: { category: 'pit', subtypes: [] },
  overtake: { category: 'overtake', subtypes: ['position', 'otherClass', 'afterTrouble'] },
  possibleOvertakeAttempt: { category: 'overtake', subtypes: [] },
  multipleOvertakes: { category: 'overtake', subtypes: [] },
  positionChange: { category: 'overtake', subtypes: ['unobserved', 'underCaution'] },
  battle: { category: 'battle', subtypes: ['pair', 'group'] },
  incidentPoints: { category: 'incident', subtypes: [] },
  offTrack: { category: 'incident', subtypes: [] },
  possibleSpin: { category: 'incident', subtypes: [] },
  suddenSlowdown: { category: 'incident', subtypes: [] },
  stoppedOnTrack: { category: 'incident', subtypes: [] },
  possibleContact: { category: 'incident', subtypes: [] },
  possibleMultiCarIncident: { category: 'incident', subtypes: [] },
  possibleNearMiss: { category: 'incident', subtypes: [] },
  towOrReset: { category: 'incident', subtypes: [] },
  leftTheWorld: { category: 'incident', subtypes: [] },
  pitStop: { category: 'pit', subtypes: ['stop', 'driveThrough', 'unfinished'] },
  possibleStrategyGain: { category: 'pit', subtypes: [] },
  fastestLap: { category: 'lap', subtypes: ['overall', 'class'] },
  personalBest: { category: 'lap', subtypes: [] },
  yellowFlag: { category: 'caution', subtypes: [] },
  fullCourseCaution: { category: 'caution', subtypes: [] },
  redFlag: { category: 'caution', subtypes: [] },
  restart: { category: 'caution', subtypes: [] },
  custom: { category: 'race', subtypes: [] },
} as const satisfies Record<string, { category: EventCategory; subtypes: readonly string[] }>;
export type EventType = keyof typeof EVENT_TYPES;
export const EVENT_TYPE_NAMES = Object.keys(EVENT_TYPES) as EventType[];
export const isEventType = (value: unknown): value is EventType => typeof value === 'string' && Object.hasOwn(EVENT_TYPES, value);
export const categoryOf = (type: EventType): EventCategory => EVENT_TYPES[type].category;

// What the detector read to say so
export const EVIDENCE = ['runningOrder', 'officialOrder', 'trackSurface', 'pitRoad', 'speed', 'incidentCount', 'sessionFlags', 'sessionState', 'lapTimes', 'results', 'sessionInfo', 'impact', 'yawRate', 'presence'] as const;
export type Evidence = (typeof EVIDENCE)[number];

export const EVENT_TAGS = ['lead', 'classLead', 'podium', 'firstLap', 'finalLap', 'repeatedExchanges', 'possiblySideBySide', 'underCaution', 'raceFastest', 'positionsLost', 'photoFinish'] as const;
export type EventTag = (typeof EVENT_TAGS)[number];

export type Positions = { overall: number | null; inClass: number | null };

export const CAMERA_KINDS = ['tvWide', 'tv', 'chase', 'onboard', 'rearChase', 'overhead', 'pit'] as const;
export type CameraKind = (typeof CAMERA_KINDS)[number];

// One thing that happened, as measured. Times are iRacing's SessionTime in seconds, which is also how a replay is
// searched. Words for people are made from these when shown, in their language, and never stored here
export type RaceEvent = {
  type: EventType;
  subtype: string | null;
  t: number; // the moment itself
  start: number;
  end: number;
  lap: number | null;
  pct: number | null; // 0-1 of the lap
  distanceM: number | null;
  place: string | null; // the focus area's name
  turns: number[]; // the corners in that name
  car: number | null; // CarIdx
  others: number[];
  before: Positions | null; // the car's running position
  after: Positions | null;
  incidentPoints: number | null;
  severity: number; // 0-1
  confidence: number; // 0-1
  evidence: Evidence[];
  data: Record<string, number | string | boolean | null>; // the measurements it rests on
  tags: EventTag[];
  involvesUser: boolean;
  importance: number; // 0-100, see importance.ts
  clip: { start: number; end: number; camera: CameraKind };
};

export type RaceDriverInfo = {
  carIdx: number; name: string; carNumber: string | null; customerId: number | null; teamName: string | null; car: string | null;
  carPath: string | null; classId: number | null; className: string | null; classColor: string | null; iRating: number | null;
  license: string | null; isPlayer: boolean;
};
export type RaceGridSlot = { carIdx: number; position: number | null; classPosition: number | null };
export type RaceResultRow = {
  carIdx: number; position: number | null; classPosition: number | null; lapsComplete: number | null; lapsLed: number | null;
  incidents: number | null; bestLapSeconds: number | null; gapSeconds: number | null; reasonOut: string | null;
};

// What the detector needs besides the timeline
export type RaceContext = {
  drivers: RaceDriverInfo[];
  playerCarIdx: number | null;
  grid: RaceGridSlot[];
  results: RaceResultRow[];
  resultsOfficial: boolean;
  standingStart: boolean | null;
  trackLengthM: number | null;
  areas: { name: string; start: number; end: number }[]; // focus areas, 0-1 of the lap
};

// What the page shows about the whole race
export type RaceSummary = {
  detectorVersion: number;
  from: number; // the first and last session times there are samples of
  to: number;
  green: number | null; // the start, or null when the recording joined after it
  checkered: number | null;
  joinedLate: boolean;
  laps: number; // the leader's
  cars: number;
  gridPosition: Positions | null;
  finishPosition: Positions | null;
  finishOfficial: boolean;
  overtakes: number; // by the driver, for position
  overtaken: number;
  battles: number; // the driver's
  incidentPoints: number | null;
  events: number;
  missing: string[]; // what the samples didn't have, e.g. "trackSurface"
  // Every car's running position (overall, in class) at the end of each lap of the leader's, for the chart
  progress: { t: number[]; lap: number[]; cars: { car: number; overall: (number | null)[]; inClass: (number | null)[] }[] };
};
