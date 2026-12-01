import { readCars } from '@/lib/carData';
import { createRagRoute } from '@/lib/ragRoute';
import { readTracksForAnalysis } from '@/lib/trackAnalysis';

// For every signed-in member, Bronze included. The answer is written by the model picked for Racecar Analysis in the
// Admin page's AI Model Control (or the local model the Local AI Server Mode routes it to), and the rows are ranked
// with the Admin page's embedding model. Longer limit: the prompt carries every car and track row, which a local model
// can take a while to process. The cars are Car Data's (racingcoach."Cars") and the tracks Track Data's
// (trackAnalysis.ts), so changes in the Cars tab and Track and Focus Area Maintenance are in the next answer.
export const { GET, POST } = createRagRoute('racecar_analysis_rag.py', 'racecarAnalysis', 360000, {
  modelFeature: 'racecarAnalysis',
  payload: async () => {
    const [cars, tracks] = await Promise.all([readCars(), readTracksForAnalysis()]);
    return { cars, tracks };
  },
});
