import type { PresenceReading } from "./presenceMetrics";

export type PresenceWorkerRequest =
  | { type: "init"; assetBase: string }
  | { type: "frame"; bitmap: ImageBitmap; timestamp: number };

export type PresenceWorkerReply =
  | { type: "ready" }
  | { type: "unavailable" }
  | { type: "sample"; reading: PresenceReading; inferenceMs: number };
