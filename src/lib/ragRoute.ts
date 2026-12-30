import { execFile } from 'node:child_process';
import path from 'node:path';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { NextResponse } from 'next/server';
import { MEMBERSHIP_LEVEL } from './accountStatus';
import { isAiOutOfCredits } from './aiErrors';
import { aiModelCategoryOf, chatModel, getAiModel, type AiFeature } from './aiModels';
import { withAiUsage } from './aiTokenUsage';
import { aiRateLimit, type RateLimitedFeature } from './rateLimits';
import { isAdmin } from './roles';
import { getCurrentUser } from './session';
import { getEnableAiFeatures, getShowPricing } from './siteSettings';
import { checkedAnswer, languageCheck, namesIn } from './answerChecks';
import { aiLanguageRule } from './i18n/languages';
import { apiText, getLanguage } from './i18n/server';
import { getUnits } from './unitsServer';
import { configuredEmbeddingModel } from './engineering/embeddings';
import { JSON_BODY_LIMIT, readJsonLimited } from './requestBody';
import { cleanAnswer } from './answerMarkup';

// Runs a Python script in src/ with a JSON payload on its stdin (the --stdin argument says so; an argument can't
// be over 128 KB on Linux, and the payload can carry every car) and resolves with the JSON object it prints.
// Rejects with the script's error message.
export function runPythonJson<T extends { error?: string }>(
  scriptFile: string,
  payload: unknown,
  timeoutMs = 60000
): Promise<T> {
  const scriptPath = path.join(process.cwd(), 'src', scriptFile);

  return new Promise<T>((resolve, reject) => {
    const child = execFile(
      'python',
      [scriptPath, '--stdin'],
      {
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        let parsed: T | undefined;
        try {
          parsed = JSON.parse(stdout.trim());
        } catch {
          parsed = undefined;
        }

        if (parsed?.error) {
          reject(new Error(parsed.error));
          return;
        }

        if (error) {
          let message = stderr.trim() || error.message;
          try {
            message = JSON.parse(stderr.trim()).error || message;
          } catch {
            // stderr wasn't the script's JSON error; keep the raw text.
          }
          reject(new Error(message));
          return;
        }

        if (!parsed) {
          reject(new Error('Script returned no result'));
          return;
        }

        resolve(parsed);
      }
    );
    // A script that exits before reading all of it closes the pipe; its exit is reported above instead
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(payload));
  });
}

// Builds the GET/POST handlers for a RAG tab backed by a Python script in src/ that reads a JSON payload from stdin
// and builds the prompt ({ promptOnly: true } answers { system, prompt, references }). The answer is written by
// modelFeature's model from the Admin page's AI Model Control (chatModel, so the Local AI Server Mode's routing
// applies too, and its tokens are added to the call's AiUsage row), and the rows are ranked with the Admin page's
// embedding model (Race Engineering Knowledge's, configuredEmbeddingModel); the page has no model choice of its own.
// feature is what the Admin page's Rate Limiting counts its calls as. While Enable AI Features is off, every POST gets
// 403 { code: 'aiFeaturesDisabled' }. Visitors who aren't signed in get 401. With notForBronze, Bronze members (other
// than Admins) get 403 { code: 'membershipRequired', showPricing } before any AI call, which opens the page's
// MembershipRequiredDialog. GET answers the caller's model as model. payload adds to what the script is sent, e.g.
// data from the database.
export function createRagRoute(
  scriptFile: string,
  feature: RateLimitedFeature,
  timeoutMs: number,
  {
    notForBronze = false,
    modelFeature,
    payload,
  }: { notForBronze?: boolean; modelFeature: AiFeature; payload?: () => Promise<Record<string, unknown>> }
) {
  async function GET() {
    const user = await getCurrentUser();
    const model = await withAiUsage(null, aiModelCategoryOf(user), () => getAiModel(modelFeature));
    return NextResponse.json({ model });
  }

  async function POST(request: Request) {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    const query = typeof body?.query === 'string' ? body.query.trim().slice(0, 4000) : '';

    if (!query) {
      return NextResponse.json({ error: 'Missing query' }, { status: 400 });
    }

    const user = await getCurrentUser();
    if (!(await getEnableAiFeatures())) {
      return NextResponse.json({ error: 'AI features are turned off', code: 'aiFeaturesDisabled' }, { status: 403 });
    }
    if (!user) {
      return NextResponse.json({ error: (await apiText()).logInAi }, { status: 401 });
    }
    if (notForBronze && user.membershipLevel === MEMBERSHIP_LEVEL.bronze && !isAdmin(user.role)) {
      return NextResponse.json(
        { error: 'Not available for Bronze members', code: 'membershipRequired', showPricing: await getShowPricing() },
        { status: 403 }
      );
    }
    const limit = await aiRateLimit(request, feature, user);
    if (limit.response) return limit.response;

    try {
      const language = await getLanguage(user);
      const extra = (await payload?.()) ?? {};
      const result = await runPythonJson<{
        system?: string;
        prompt?: string;
        references?: string[];
        error?: string;
      }>(
        scriptFile,
        // units: the user's Preferred Units, for scripts that show measurements (racecar_analysis_rag.py);
        // languageRule: added to the system prompt so the answer is in the user's Preferred Language
        {
          ...extra,
          query,
          embeddingModel: configuredEmbeddingModel(),
          units: await getUnits(user),
          promptOnly: true,
          languageRule: aiLanguageRule(language),
        },
        timeoutMs
      );

      if (!result.system || !result.prompt) {
        await limit.refund();
        return NextResponse.json({ error: 'Script returned no prompt' }, { status: 500 });
      }
      const { system, prompt } = result;
      const check = await languageCheck(language, namesIn(extra));
      const response = await limit.track(async () => {
        const model = await chatModel(modelFeature, 0);
        const messages = [new SystemMessage(system), new HumanMessage(prompt)];
        const reply = await model.invoke(messages);
        // A user of another language gets one rewrite of an answer with English words in it (src/lib/answerChecks.ts)
        return checkedAnswer(
          reply.text.trim(),
          async (feedback) => (await model.invoke([...messages, reply, new HumanMessage(feedback)])).text.trim(),
          check
        ).catch(() => reply.text.trim());
      });

      if (!response) {
        return NextResponse.json({ error: 'The model returned no answer' }, { status: 500 });
      }

      return NextResponse.json({ response: cleanAnswer(response), references: result.references ?? [] });
    } catch (error) {
      await limit.refund();
      if (isAiOutOfCredits(error)) {
        return NextResponse.json({ error: (await apiText()).aiOutOfCredits }, { status: 503 });
      }
      // Logged, never sent: it can be the script's traceback or the provider's own message
      console.error(`${scriptFile} error:`, error);
      return NextResponse.json({ error: (await apiText()).failedRequest }, { status: 500 });
    }
  }

  return { GET, POST };
}
