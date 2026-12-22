// The cars Car Enhancement Studio's Generate a 3D vehicle offers (docs/vehicle-asset-studio.md), each by its exact iRacing
// car path, its Car Data name and the catalog photograph sent to Meshy. Pure.

export type GenerationCar = { carKey: string; carName: string; photo: string };

export const GENERATION_CARS: readonly GenerationCar[] = [
  { carKey: 'lamborghinitemerariogt3', carName: 'Lamborghini Temerario GT3', photo: 'assets/carPics/lamborghini-temerario-gt3.jpg' },
  { carKey: 'hyundaivelostern', carName: 'Hyundai Veloster N TCR', photo: 'assets/carPics/hyundai-veloster-n-tcr.jpg' },
  { carKey: 'cadillacctsvr', carName: 'Cadillac CTS-V', photo: 'assets/carPics/cadillac-cts-v.jpg' },
  { carKey: 'jettatdi', carName: 'Volkswagen Jetta TDi', photo: 'assets/carPics/volkswagen-jetta-tdi.jpg' },
  { carKey: 'hyundaielantracn7', carName: 'Hyundai Elantra N TCR', photo: 'assets/carPics/hyundai-elantra-n-tcr.jpg' },
  { carKey: 'audirs3lms', carName: 'Audi RS 3 LMS TCR', photo: 'assets/carPics/audi-rs-3-lms-tcr.jpg' },
  { carKey: 'kiaoptima', carName: 'Kia Optima', photo: 'assets/carPics/kia-optima.jpg' },
  { carKey: 'audirs3lmsgen2', carName: 'Audi RS3 LMS Gen2 TCR', photo: 'assets/carPics/audi-rs3-lms-gen2-tcr.jpg' },
  { carKey: 'hondacivictyper', carName: 'Honda Civic Type R TCR', photo: 'assets/carPics/honda-civic-type-r-tcr.jpg' },
  { carKey: 'renaultcliocup', carName: 'Renault Clio R.S. V', photo: 'assets/carPics/renault-clio-r-s-v.jpg' },
];

export const generationCar = (carKey: unknown) => GENERATION_CARS.find(c => c.carKey === carKey) ?? null;

// Meshy charges this per textured 2K model; MESHY_PILOT_CREDIT_LIMIT caps the credits all generations may reserve
export const CREDITS_PER_MODEL = 30;

// Where a car stands, from its newest generation, its own versions (not a model shared by several cars) and whether
// an enhancement is published on its active one. In order of progress, so the furthest step wins
export type CarProgress = {
  job: { state: string } | null;
  ownModel: { version: number; active: boolean; status: string } | null;
  sharedFrom: string | null; // the file name of the model several cars share that it uses meanwhile
  enhanced: boolean;
};
export type ProgressStage = 'enhanced' | 'active' | 'generated' | 'generating' | 'attention' | 'shared' | 'none';

export function progressStage(p: CarProgress): ProgressStage {
  if (p.ownModel?.active && p.enhanced) return 'enhanced';
  if (p.ownModel?.active) return 'active';
  if (p.ownModel) return 'generated';
  const state = p.job?.state;
  if (state === 'Processing' || state === 'Submitting') return 'generating';
  if (state && state !== 'Submission declined') return 'attention';
  return p.sharedFrom ? 'shared' : 'none';
}

export const STAGE_LABELS: Record<ProgressStage, string> = {
  enhanced: 'Enhanced',
  active: 'Own model, not enhanced',
  generated: 'Generated, not active',
  generating: 'Generating',
  attention: 'Needs attention',
  shared: 'Not generated (shared model)',
  none: 'Not generated',
};
