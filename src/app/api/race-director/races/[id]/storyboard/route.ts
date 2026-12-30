import { answer, pageRoute } from '@/lib/raceDirector/pageRoute';
import { readJsonLimited } from '@/lib/requestBody';
import { planHighlights } from '@/lib/raceDirector/store';

type Params = { params: Promise<{ id: string }> };

// The storyboard these highlight options (HighlightOptions in highlights.ts) give. Nothing is saved, and no AI call made
export const POST = async (request: Request, { params }: Params) =>
  pageRoute({ ids: [(await params).id] }, async (user, [id]) => answer(await planHighlights(user.id, id, await readJsonLimited(request, 16 * 1024).catch(() => null)), 'storyboard'));
