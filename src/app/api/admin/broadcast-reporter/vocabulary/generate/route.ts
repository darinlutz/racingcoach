import { NextResponse } from 'next/server';
import { isAiModel } from '@/lib/aiModelList';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { generatePhrases } from '@/lib/reporter/generate';
import { searchReporterVocabulary } from '@/lib/reporter/store';
import { isVocabCategory } from '@/lib/reporter/vocabulary';
import { BodyTooLargeError, readJsonLimited } from '@/lib/requestBody';

// Generate with AI: proposes new phrases for one category ({ category, count, guidance?, model? }), not saved until the
// Admin adds the ones they want. Admin role only, 404 otherwise.
export async function POST(request: Request) {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    const body = await readJsonLimited(request, 8 * 1024);
    if (!isVocabCategory(body?.category)) return NextResponse.json({ error: a.t.invalidEntry }, { status: 400 });
    const existing = (await searchReporterVocabulary({ category: body.category })).map((p) => p.phrase);
    const phrases = await generatePhrases({
      category: body.category,
      count: Number(body.count) || 10,
      guidance: typeof body.guidance === 'string' ? body.guidance : '',
      existing,
      model: isAiModel(body.model) ? body.model : undefined,
    });
    return NextResponse.json({ phrases }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: a.t.tooLarge }, { status: 413 });
    console.error('Trackside Reporter phrase generation error:', error);
    return NextResponse.json({ error: a.t.labFailed }, { status: 500 });
  }
}
