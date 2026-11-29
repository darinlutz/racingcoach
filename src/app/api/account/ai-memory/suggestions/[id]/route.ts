import { NextResponse } from 'next/server';
import { discardOwnSuggestion, keepOwnSuggestion } from '@/lib/memory/myMemories';
import { errorText, failure, signedIn, writeAllowed } from '@/lib/memory/myMemoriesRoute';
import { isUuid } from '@/lib/memory/rules';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

type Ctx = { params: Promise<{ id: string }> };

// One memory suggested from the signed-in user's Driver Radio (My Memories, the Account page's AI Memory card):
// PUT { decision: 'keep' } makes it one of their memories, { decision: 'discard' } drops it. Only a suggestion in the
// user's own space can be decided; any other answers 404, as if it didn't exist.
export async function PUT(request: Request, ctx: Ctx) {
  const session = await signedIn();
  if (session instanceof NextResponse) return session;
  const { user, t } = session;
  try {
    const { id } = await ctx.params;
    if (!isUuid(id)) return NextResponse.json({ error: errorText(t, 'notFound'), code: 'notFound' }, { status: 404 });
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    if (body?.decision === 'discard') {
      await discardOwnSuggestion(user.id, id);
      return NextResponse.json({ discarded: true });
    }
    if (body?.decision !== 'keep') return NextResponse.json({ error: errorText(t, 'failed') }, { status: 400 });
    const refused = await writeAllowed(user, t);
    if (refused) return refused;
    return NextResponse.json({ memory: await keepOwnSuggestion(user.id, id) });
  } catch (error) {
    return failure(error, t, 'suggestion');
  }
}
