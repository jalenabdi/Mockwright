import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createTestHarness, experimental_readRawConfig } from "wrangler";

const root = fileURLToPath(new URL("../", import.meta.url));
const { rawConfig } = experimental_readRawConfig({
  config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
});

test("Wrangler schedules the health ping every ten minutes", () => {
  assert.deepEqual(rawConfig.triggers?.crons, ["*/10 * * * *"]);
  assert.equal(new URL(rawConfig.vars.API_HEALTH_URL).pathname, "/health");
});

test("a browser navigation to an interview deep link serves the built index.html", { timeout: 30_000 }, async (t) => {
  const server = createTestHarness({
    root,
    workers: [{
      config: {
        ...rawConfig,
        // CI builds the frontend before starting the local Worker.
        build: undefined,
        vars: { ...rawConfig.vars, API_HEALTH_URL: "https://api.example.invalid/health" },
      },
    }],
  });
  t.after(() => server.close());
  await server.listen();

  const response = await server.fetch("/interviews/42?from=history", {
    headers: { "Sec-Fetch-Mode": "navigate" },
    redirect: "manual",
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/);
  assert.equal(await response.text(), await readFile(new URL("./dist/index.html", import.meta.url), "utf8"));
});
