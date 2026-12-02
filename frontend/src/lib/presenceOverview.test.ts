import { describe, expect, it } from "vitest";

import type { DeliverySummary, QuestionWithAnswer } from "./api";
import { questionPresenceNotes } from "./presence";
import { interviewOverview } from "./presenceOverview";

const NORMS = {
  filler_typical_max_per_100_words: 3.636364,
  filler_high_min_per_100_words: 10.931818,
} as const;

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
  it("returns pace followed by the filler note when a level is present", () => {
    expect(questionPresenceNotes(delivery({
      wpm: 140, filler_level: "above_typical", filler_total: 5, filler_per_minute: 5,
      fillers: { um: 5 }, top_filler: "um", ...NORMS,
    }))).toEqual([
      "Pace: ~140 wpm, easy to follow.",
      "Filler words: Acceptable. 5 in 100 words (mostly 'um'), a little above typical. A short silent pause works just as well.",
    ]);
  });

  it("omits pace when the delivery has no measured time but still reports fillers when words exist", () => {
    expect(questionPresenceNotes(delivery({ seconds: 0, filler_total: 2, filler_level: null }))).toEqual([
      "Filler words: 2 in 100 words. Too short to rate.",
    ]);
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

  it("bands typical fillers quietly from summed words and rates", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        filler_total: 2, fillers: { um: 2 }, filler_level: "typical", ...NORMS,
      }) }),
      question(2, { delivery: delivery({
        filler_total: 1, fillers: { um: 1 }, filler_level: "typical", ...NORMS,
      }) }),
    ]);

    expect(overview?.fillers).toEqual({
      total: 3,
      level: "typical",
      rating: "Good",
      perMinute: 1.5,
      breakdown: [
        { term: "um", count: 3 },
      ],
      topQuestion: null,
    });
  });

  it("shows breakdown and the busiest question when fillers are above typical", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        seconds: 30, words: 80, filler_total: 6, fillers: { um: 3, like: 2, uh: 1 },
        filler_level: "above_typical", ...NORMS,
      }) }),
      question(2, { delivery: delivery({
        seconds: 90, words: 80, filler_total: 5, fillers: { like: 2, um: 1, actually: 2 },
        filler_level: "above_typical", ...NORMS,
      }) }),
    ]);

    expect(overview?.fillers).toEqual({
      total: 11,
      level: "above_typical",
      rating: "Acceptable",
      perMinute: 5.5,
      breakdown: [
        { term: "like", count: 4 },
        { term: "um", count: 4 },
        { term: "actually", count: 2 },
      ],
      topQuestion: "Q1 had the most filler words (6).",
    });
  });

  it("rates high fillers as Room to improve", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        filler_total: 12, fillers: { um: 12 }, filler_level: "high", ...NORMS,
      }) }),
      question(2, { delivery: delivery({
        filler_total: 10, fillers: { um: 10 }, filler_level: "high", ...NORMS,
      }) }),
    ]);

    expect(overview?.fillers).toMatchObject({
      total: 22,
      level: "high",
      rating: "Room to improve",
    });
  });

  it("gives no filler band below 60 total words", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        words: 30, filler_total: 8, fillers: { um: 8 }, filler_level: null, ...NORMS,
      }) }),
      question(2, { delivery: delivery({
        words: 25, filler_total: 5, fillers: { um: 5 }, filler_level: null, ...NORMS,
      }) }),
    ]);

    expect(overview?.fillers).toMatchObject({
      total: 13,
      level: null,
      rating: null,
      breakdown: [
        { term: "um", count: 13 },
      ],
    });
  });

  it("returns null for typed-only answers", () => {
    expect(interviewOverview([question(1), question(2, { delivery: null })])).toBeNull();
  });

  it("keeps a row per question when some answers have no delivery data", () => {
    expect(interviewOverview([
      question(1, { delivery: delivery({ filler_level: "typical", ...NORMS }) }), question(2),
    ])).toMatchObject({
      pace: { wpm: 100 },
      fillers: { total: 0, level: "typical", rating: "Good", perMinute: 0, breakdown: [], topQuestion: null },
      rows: [
        { order: 1, wpm: 100, fillers: { count: 0, rating: "Good" } },
        { order: 2, wpm: null, fillers: null },
      ],
    });
  });

  it("shows filler counts and ratings in the table for every measured answer", () => {
    const overview = interviewOverview([
      question(1, { delivery: delivery({
        filler_total: 2, filler_level: "typical", ...NORMS,
      }) }),
      question(2, { delivery: delivery({
        filler_total: 8, filler_level: "above_typical", ...NORMS,
      }) }),
      question(3, { delivery: delivery({
        filler_total: 15, filler_level: "high", ...NORMS,
      }) }),
      question(4, { delivery: delivery({
        words: 20, filler_total: 3, filler_level: null, ...NORMS,
      }) }),
    ]);

    expect(overview?.rows.map(({ order, fillers }) => ({ order, fillers }))).toEqual([
      { order: 1, fillers: { count: 2, rating: "Good" } },
      { order: 2, fillers: { count: 8, rating: "Acceptable" } },
      { order: 3, fillers: { count: 15, rating: "Room to improve" } },
      { order: 4, fillers: { count: 3, rating: null } },
    ]);
  });
});