import { describe, expect, it } from "vitest";

import type { DeliverySummary } from "./api";
import { fillerNote, fillerRating } from "./presence";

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

describe("fillerRating", () => {
  it("maps each level to the frozen wording", () => {
    expect(fillerRating(delivery({ filler_level: "typical" }))).toBe("Good");
    expect(fillerRating(delivery({ filler_level: "above_typical" }))).toBe("Acceptable");
    expect(fillerRating(delivery({ filler_level: "high" }))).toBe("Room to improve");
  });

  it("returns null when filler_level is missing or null", () => {
    expect(fillerRating(delivery({ filler_total: 3, top_filler: "um" }))).toBeNull();
    expect(fillerRating(delivery({ filler_level: null, filler_total: 3 }))).toBeNull();
  });
});

describe("fillerNote", () => {
  it("returns null when delivery is null or undefined", () => {
    expect(fillerNote(null)).toBeNull();
    expect(fillerNote(undefined)).toBeNull();
  });

  it("returns null when there are no words", () => {
    expect(fillerNote(delivery({ words: 0, filler_level: "typical" }))).toBeNull();
  });

  it("reports count without a rating when filler_level is missing", () => {
    expect(fillerNote(delivery({ filler_total: 3, top_filler: "um" }))).toBe(
      "Filler words: 3 in 100 words. Too short to rate.",
    );
  });

  it("uses singular word when N or W is 1", () => {
    expect(fillerNote(delivery({
      words: 1, filler_level: null, filler_total: 1,
    }))).toBe("Filler words: 1 in 1 word. Too short to rate.");
    expect(fillerNote(delivery({
      filler_level: "typical", words: 50, filler_total: 1,
    }))).toBe(
      "Filler words: Good. 1 in 50 words, within the normal range for natural speech.",
    );
  });

  it("describes typical fillers", () => {
    expect(fillerNote(delivery({ filler_level: "typical", ...NORMS }))).toBe(
      "Filler words: Good. 0 in 100 words, within the normal range for natural speech.",
    );
  });

  it("omits the mostly phrase when filler count is zero even with a top term", () => {
    expect(fillerNote(delivery({
      filler_level: "above_typical",
      filler_total: 0,
      top_filler: "um",
      ...NORMS,
    }))).toBe(
      "Filler words: Acceptable. 0 in 100 words, a little above typical. A short silent pause works just as well.",
    );
  });

  it("describes above-typical fillers with the top term", () => {
    expect(fillerNote(delivery({
      filler_level: "above_typical",
      filler_total: 5,
      top_filler: "um",
      ...NORMS,
    }))).toBe(
      "Filler words: Acceptable. 5 in 100 words (mostly 'um'), a little above typical. A short silent pause works just as well.",
    );
  });

  it("omits the mostly phrase when there is no top_filler", () => {
    expect(fillerNote(delivery({
      filler_level: "above_typical",
      filler_total: 5,
      top_filler: null,
      ...NORMS,
    }))).toBe(
      "Filler words: Acceptable. 5 in 100 words, a little above typical. A short silent pause works just as well.",
    );
  });

  it("describes high fillers with the top term", () => {
    expect(fillerNote(delivery({
      filler_level: "high",
      filler_total: 14,
      top_filler: "like",
      ...NORMS,
    }))).toBe(
      "Filler words: Room to improve. 14 in 100 words (mostly 'like'). Try pausing silently while you think.",
    );
  });
});