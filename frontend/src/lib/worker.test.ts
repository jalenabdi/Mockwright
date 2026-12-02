import { afterEach, expect, it, vi } from "vitest";
import worker from "../../../worker/index";

const healthUrl = "https://api.example.invalid/health";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("forwards the original deep-link request and returns the asset response", async () => {
  const request = new Request("https://mockwright.example.invalid/interviews/42?from=history", {
    headers: { "Sec-Fetch-Mode": "navigate" },
  });
  const assetResponse = new Response(null, { headers: { "Content-Type": "text/html" } });
  const fetchAsset = vi.fn(async () => assetResponse);

  const response = await worker.fetch(request, { ASSETS: { fetch: fetchAsset }, API_HEALTH_URL: healthUrl });

  expect(response).toBe(assetResponse);
  expect(fetchAsset).toHaveBeenCalledExactlyOnceWith(request);
});

it("pings the configured health URL once per scheduled event with a timeout", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const fetchHealth = vi.fn(async () => new Response(null));
  vi.stubGlobal("fetch", fetchHealth);

  await worker.scheduled({}, { ASSETS: { fetch: vi.fn() }, API_HEALTH_URL: healthUrl });

  expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000);
  expect(fetchHealth).toHaveBeenCalledExactlyOnceWith(healthUrl, { signal: timeout.mock.results[0].value });
});
