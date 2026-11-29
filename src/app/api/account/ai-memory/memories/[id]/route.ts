import { NextResponse } from 'next/server';
import { changeOwnMemory, deleteOwnMemory } from '@/lib/memory/myMemories';
import { errorText, failure, signedIn, writeAllowed } from '@/lib/memory/myMemoriesRoute';
import { parseOwnMemory } from '@/lib/memory/myMemoriesRules';
import { isUuid } from '@/lib/memory/rules';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';

type Ctx = { params: Promise<{ id: string }> };

// One of the signed-in user's own memories (My Memories, the Account page's AI Memory card). PUT
// { content, kind, expectedVersion } changes it (409 conflict when it changed meanwhile); DELETE deletes it
// permanently. A memory that isn't in the user's own space answers 404, as if it didn't exist.

export async function PUT(request: Request, ctx: Ctx) {
  const session = await signedIn();
  if (session instanceof NextResponse) return session;
  const { user, t } = session;
  try {
    const { id } = await ctx.params;
    if (!isUuid(id)) return NextResponse.json({ error: errorText(t, 'notFound'), code: 'notFound' }, { status: 404 });
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    const parsed = parseOwnMemory(body ?? {});
    if (!parsed.ok) return NextResponse.json({ error: errorText(t, parsed.reason), code: parsed.reason }, { status: 400 });
    const expectedVersion = Number(body.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return NextResponse.json({ error: errorText(t, 'conflict'), code: 'conflict' }, { status: 409 });
    const refused = await writeAllowed(user, t);
    if (refused) return refused;
    return NextResponse.json({ memory: await changeOwnMemory(user.id, id, parsed.input, expectedVersion) });
  } catch (error) {
    return failure(error, t, 'change');
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  const session = await signedIn();
  if (session instanceof NextResponse) return session;
  try {
    const { id } = await ctx.params;
    if (!isUuid(id)) return NextResponse.json({ error: errorText(session.t, 'notFound'), code: 'notFound' }, { status: 404 });
    await deleteOwnMemory(session.user.id, id);
    return NextResponse.json({ deleted: true });
  } catch (error) {
    return failure(error, session.t, 'delete');
  }
}
