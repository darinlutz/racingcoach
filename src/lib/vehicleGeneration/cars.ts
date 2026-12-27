// The cars Car Enhancement Studio's Generate a 3D vehicle offers (docs/vehicle-asset-studio.md), each by its exact iRacing
// car path, its Car Data name and the catalog photograph sent to Meshy. Pure.
//
// A template (template set) is one model several cars share: generated from its GT3 car's photograph, held by that
// car (carName, whose own car path is holderKey) and assigned in the studio to any number of other cars, which it is
// shared with (shared_car_ids and their car paths). Its carKey only names the generation; it is never a car path.

export type GenerationCar = { carKey: string; carName: string; photo: string; template?: string; holderKey?: string };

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
  { carKey: 'mclaren_gt_template', template: 'McLaren_GT_Template', carName: 'McLaren 720S GT3 EVO', holderKey: 'mclaren720sgt3',
    photo: 'assets/carPics/mclaren-720s-gt3-evo.jpg' },
  { carKey: 'mercedes_gt_template', template: 'Mercedes_GT_Template', carName: 'Mercedes-AMG GT3 2020', holderKey: 'mercedesamgevogt3',
    photo: 'assets/carPics/mercedes-amg-gt3-2020.jpg' },
  { carKey: 'ferrari_gt_template', template: 'Ferrari_GT_Template', carName: 'Ferrari 296 GT3', holderKey: 'ferrari296gt3',
    photo: 'assets/carPics/ferrari-296-gt3.jpg' },
  { carKey: 'bmw_gt_template', template: 'BMW_GT_Template', carName: 'BMW M4 GT3 EVO', holderKey: 'bmwm4gt3',
    photo: 'assets/carPics/bmw-m4-gt3-evo.jpg' },
  { carKey: 'ford_gt_template', template: 'Ford_GT_Template', carName: 'Ford Mustang GT3', holderKey: 'fordmustanggt3',
    photo: 'assets/carPics/ford-mustang-gt3.jpg' },
  { carKey: 'chevrolet_gt_template', template: 'Chevrolet_GT_Template', carName: 'Chevrolet Corvette Z06 GT3.R',
    holderKey: 'chevyvettez06rgt3', photo: 'assets/carPics/chevrolet-corvette-z06-gt3-r.jpg' },
  { carKey: 'astonmartin_gt_template', template: 'AstonMartin_GT_Template', carName: 'Aston Martin Vantage GT3 EVO',
    holderKey: 'amvantageevogt3', photo: 'assets/carPics/aston-martin-vantage-gt3-evo.jpg' },
];

// The name a generation goes by: a template's, else its car's
export const generationLabel = (car: GenerationCar) => car.template ?? car.carName;

// States in which a generation holds no credits and may be started: declined by Meshy, or a template whose cars were
// assigned before it was generated
export const IDLE_STATES = ['Submission declined', 'Not generated'] as const;
export const isIdle = (state: string | null | undefined) => !state || (IDLE_STATES as readonly string[]).includes(state);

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
  if (!isIdle(state)) return 'attention';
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
