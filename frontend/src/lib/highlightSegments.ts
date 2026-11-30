import type { AnswerHighlight } from "./api";

export type HighlightSegment =
  | { text: string; highlight: AnswerHighlight; highlightIndex: number }
  | { text: string; highlight?: undefined; highlightIndex?: undefined };

type Match = {
  start: number;
  end: number;
  highlight: AnswerHighlight;
  highlightIndex: number;
};

/**
 * Splits answer text around exact highlight quotes.
 *
 * Matches earlier in the answer take precedence over overlapping matches.
 * Ties preserve the order supplied by the grader.
 */
export function highlightSegments(text: string, highlights: AnswerHighlight[]): HighlightSegment[] {
  const matches = highlights
    .map((highlight, highlightIndex): Match | null => {
      if (!highlight.quote) return null;
      const start = text.indexOf(highlight.quote);
      if (start === -1) return null;
      return {
        start,
        end: start + highlight.quote.length,
        highlight,
        highlightIndex,
      };
    })
    .filter((match): match is Match => match !== null)
    .sort((a, b) => a.start - b.start || a.highlightIndex - b.highlightIndex);

  const accepted: Match[] = [];
  let previousEnd = 0;
  for (const match of matches) {
    if (match.start < previousEnd) continue;
    accepted.push(match);
    previousEnd = match.end;
  }

  if (!accepted.length) return [{ text }];

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const match of accepted) {
    if (match.start > cursor) segments.push({ text: text.slice(cursor, match.start) });
    segments.push({
      text: text.slice(match.start, match.end),
      highlight: match.highlight,
      highlightIndex: match.highlightIndex,
    });
    cursor = match.end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments;
}
