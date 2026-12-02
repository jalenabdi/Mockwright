import { describe, expect, it } from "vitest";

import { formatTimestamp, recordingSeekTarget } from "./recordingSeek";

describe("formatTimestamp", () => {
  it("formats seconds as minutes and zero-padded seconds", () => {
    expect(formatTimestamp(83.9)).toBe("1:23");
    expect(formatTimestamp(5)).toBe("0:05");
  });

  it("clamps negative timestamps to zero", () => {
    expect(formatTimestamp(-4)).toBe("0:00");
  });
});

describe("recordingSeekTarget", () => {
  it("starts one second before the highlight", () => {
    expect(recordingSeekTarget(83)).toBe(82);
  });

  it("does not seek before the recording starts", () => {
    expect(recordingSeekTarget(0.5)).toBe(0);
  });
});
