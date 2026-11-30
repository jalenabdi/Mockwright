import { describe, expect, it } from "vitest";

import type { AnswerHighlight } from "./api";
import { highlightSegments } from "./highlightSegments";

function highlight(quote: string, kind: AnswerHighlight["kind"] = "strength"): AnswerHighlight {
  return { kind, quote, note: `Note for ${quote}`, part: 0 };
}

describe("highlightSegments", () => {
  it("splits text around exact quotes and keeps answer order", () => {
    const later = highlight("measurable result", "deduction");
    const earlier = highlight("I led the rollout", "strength");

    expect(highlightSegments(
      "First, I led the rollout and delivered a measurable result.",
      [later, earlier],
    )).toEqual([
      { text: "First, " },
      { text: "I led the rollout", highlight: earlier, highlightIndex: 1 },
      { text: " and delivered a " },
      { text: "measurable result", highlight: later, highlightIndex: 0 },
      { text: "." },
    ]);
  });

  it("lets the earlier match win when quotes overlap", () => {
    const laterStart = highlight("brown fox", "fix");
    const earlierStart = highlight("quick brown", "strength");

    expect(highlightSegments("The quick brown fox.", [laterStart, earlierStart])).toEqual([
      { text: "The " },
      { text: "quick brown", highlight: earlierStart, highlightIndex: 1 },
      { text: " fox." },
    ]);
  });

  it("uses grader order when overlapping quotes start together", () => {
    const first = highlight("clear result", "strength");
    const second = highlight("clear", "fix");

    expect(highlightSegments("A clear result.", [first, second])).toEqual([
      { text: "A " },
      { text: "clear result", highlight: first, highlightIndex: 0 },
      { text: "." },
    ]);
  });

  it("skips quotes that are not found", () => {
    expect(highlightSegments("Saved answer.", [highlight("missing quote")])).toEqual([
      { text: "Saved answer." },
    ]);
  });

  it("returns plain text when there are no highlights", () => {
    expect(highlightSegments("Saved answer.", [])).toEqual([{ text: "Saved answer." }]);
  });
});
