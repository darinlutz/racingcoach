import { Fragment } from 'react';
import { parseAnswer, type AnswerSection, type Inline } from '@/lib/answerMarkup';

// A written AI answer (Racecar Analysis) laid out like Debrief Coach's debrief: a short opening in the red banner,
// then a card per section with its heading in bold, its paragraphs and its bullet lists. The text is parsed from
// Markdown (src/lib/answerMarkup.ts) and rendered as React text, never as HTML.

// An opening this short (one paragraph) goes in the banner; a longer one is a card like the rest
const BANNER_MAX_CHARS = 400;

function Runs({ runs }: { runs: Inline[] }) {
  return (
    <>
      {runs.map((run, i) =>
        run.bold ? (
          <strong key={i} className="font-semibold">
            {run.text}
          </strong>
        ) : run.italic ? (
          <em key={i}>{run.text}</em>
        ) : (
          <Fragment key={i}>{run.text}</Fragment>
        )
      )}
    </>
  );
}

function Blocks({ blocks }: { blocks: AnswerSection['blocks'] }) {
  return (
    <div className="space-y-2 text-sm text-foreground leading-relaxed">
      {blocks.map((block, i) => {
        if (block.kind === 'paragraph') {
          return (
            <p key={i}>
              <Runs runs={block.text} />
            </p>
          );
        }
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul';
          return (
            <List key={i} className={`${block.ordered ? 'list-decimal' : 'list-disc'} pl-5 space-y-1`}>
              {block.items.map((item, j) => (
                <li key={j}>
                  <Runs runs={item} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <div key={i} className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              {block.header.length > 0 && (
                <thead>
                  <tr>
                    {block.header.map((cell, j) => (
                      <th key={j} className="border-b border-border px-2 py-1.5 font-semibold">
                        <Runs runs={cell} />
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody>
                {block.rows.map((row, j) => (
                  <tr key={j} className="border-b border-border/60 last:border-0">
                    {row.map((cell, k) => (
                      <td key={k} className="px-2 py-1.5 align-top">
                        <Runs runs={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

export default function AnalysisAnswer({ text }: { text: string }) {
  const sections = parseAnswer(text);
  const [first, ...rest] = sections;
  const opening =
    first &&
    first.heading === null &&
    first.blocks.length === 1 &&
    first.blocks[0].kind === 'paragraph' &&
    first.blocks[0].text.reduce((n, run) => n + run.text.length, 0) <= BANNER_MAX_CHARS
      ? first.blocks[0].text
      : null;

  return (
    <div className="space-y-4">
      {opening && (
        <div className="px-5 py-4 rounded-lg bg-gradient-to-r from-primary to-primary-strong text-white">
          <p className="text-base font-semibold leading-relaxed">
            <Runs runs={opening} />
          </p>
        </div>
      )}
      {(opening ? rest : sections).map((section, i) => (
        <section key={i} className="px-5 py-4 bg-card border border-border rounded-lg">
          {section.heading && (
            <h3 className="font-bold text-foreground mb-2">
              <Runs runs={section.heading} />
            </h3>
          )}
          <Blocks blocks={section.blocks} />
        </section>
      ))}
    </div>
  );
}
