import { describe, expect, it } from "vitest";

import type { DeliverySummary, QuestionWithAnswer } from "./api";
import { questionPresenceNotes } from "./presence";
import { interviewOverview } from "./presenceOverview";

function delivery(overrides: Partial<DeliverySummary> = {}): DeliverySummary {
  return {
    words: 100, seconds: 60, wpm: 100, seconds_source: "speech",
    filler_total: 0, filler_per_minute: 0, fillers: {}, top_filler: null,
    ...overrides,
  };
}

function question(order: number, presence: QuestionWithAnswer["presence"] = null): QuestionWithAnswer {
  return {
    id: order, question_order: order, question_text: "What happened?",
    answer_text: "I shipped the feature.", has_recording: false, follow_ups: [], presence,
  };
}

describe("questionPresenceNotes", () => {
  it("returns pace followed by the existing filler note", () => {
    expect(questionPresenceNotes(delivery({
      wpm: 140, filler_total: 2, filler_per_minute: 2, fillers: { um: 2 }, top_filler: "um",
    }))).toEqual([
      "Pace: ~140 wpm, easy to follow.",
      "Filler words: 2 (about 2 per minute). Most were “um”.",
    ]);
  });

  it("omits pace when the delivery has no measured time", () => {
    expect(questionPresenceNotes(delivery({ seconds: 0 }))).toEqual(["Filler words: none detected."]);
  });
});

describe("interviewOverview", () => {
  it("weights pace by duration and shows the band, duration, and question range", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({ words: 40, seconds: 15, wpm: 160 }) }),
      question(2, { delivery: delivery({ words: 100, seconds: 45, wpm: 133.33 }) }),
    ]);

    expect(overview?.pace).toMatchObject({
      wpm: 140, band: "easy to follow", seconds: 60, duration: "1 min of speaking",
      range: "From ~133 wpm on Q2 to ~160 wpm on Q1.",
      timingNote: null,
    });
  });

  it("notes when some answers used the clock", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery() }),
      question(2, { delivery: delivery({ seconds_source: "timer" }) }),
    ]);

    expect(overview?.pace?.timingNote).toMatch(/some answers were timed by the clock/);
  });

  it("totals fillers, weights their rate by time, and orders the top five with alphabetical ties", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        seconds: 30, filler_total: 10, fillers: { um: 5, like: 2, uh: 2, so: 1 },
      }) }),
      question(2, { delivery: delivery({
        seconds: 90, filler_total: 7, fillers: { like: 2, um: 1, actually: 3, basically: 1 },
      }) }),
    ]);

    expect(overview?.fillers).toEqual({
      total: 17,
      perMinute: 8.5,
      breakdown: [
        { term: "um", count: 6 }, { term: "like", count: 4 }, { term: "actually", count: 3 },
        { term: "uh", count: 2 }, { term: "basically", count: 1 },
      ],
      comparison: "Q1 had the most filler words (10). Q2 had the fewest (7).",
    });
  });

  it("returns null for typed-only answers", () => {
    expect(interviewOverview([question(1), question(2, { delivery: null })])).toBeNull();
  });

  it("keeps a row per question when some answers have no delivery data", () => {
    expect(interviewOverview([
      question(1, { delivery: delivery() }), question(2),
    ])).toMatchObject({
      pace: { wpm: 100 },
      fillers: { total: 0, perMinute: 0, breakdown: [], comparison: null },
      rows: [
        { order: 1, wpm: 100, fillers: 0 },
        { order: 2, wpm: null, fillers: null },
      ],
    });
  });
});
