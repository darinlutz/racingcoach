import { NextResponse } from 'next/server';
import { addOwnMemory, listOwnMemories } from '@/lib/memory/myMemories';
import { errorText, failure, signedIn, writeAllowed } from '@/lib/memory/myMemoriesRoute';
import { parseOwnMemory } from '@/lib/memory/myMemoriesRules';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

// My Memories (the Account page's AI Memory card): the signed-in user's own memories, never anyone else's or the
// shared ones. GET lists them; POST { content, kind } adds one (kind: OWN_MEMORY_KINDS in myMemoriesRules.ts).
// Both need the user's AI Memory consent (403 notOptedIn).

export async function GET() {
  const session = await signedIn();
  if (session instanceof NextResponse) return session;
  try {
    return NextResponse.json(await listOwnMemories(session.user.id));
  } catch (error) {
    return failure(error, session.t, 'list');
  }
}

export async function POST(request: Request) {
  const session = await signedIn();
  if (session instanceof NextResponse) return session;
  const { user, t } = session;
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    const parsed = parseOwnMemory(body ?? {});
    if (!parsed.ok) return NextResponse.json({ error: errorText(t, parsed.reason), code: parsed.reason }, { status: 400 });
    const refused = await writeAllowed(user, t);
    if (refused) return refused;
    return NextResponse.json(await addOwnMemory(user.id, parsed.input));
  } catch (error) {
    return failure(error, t, 'add');
  }
}
