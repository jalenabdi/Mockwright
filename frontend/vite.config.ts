import { createReadStream, readdirSync } from "node:fs";
import { cp } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const WASM_PATH = "mediapipe/wasm";
const wasmDir = fileURLToPath(new URL("./node_modules/@mediapipe/tasks-vision/wasm", import.meta.url));

function mediaPipeWasm(): Plugin {
  return {
    name: "mediapipe-wasm",
    configureServer(server) {
      const files = new Set(readdirSync(wasmDir));
      server.middlewares.use(`${server.config.base}${WASM_PATH}`, (request, response, next) => {
        const file = request.url?.split("?")[0].slice(1);
        if (!file || !files.has(file)) return next();
        const stream = createReadStream(resolve(wasmDir, file));
        stream.once("error", next);
        stream.once("open", () => {
          response.setHeader("Content-Type", file.endsWith(".wasm") ? "application/wasm" : "text/javascript");
          stream.pipe(response);
        });
      });
    },
    async writeBundle({ dir }) {
      await cp(wasmDir, resolve(dir ?? "dist", WASM_PATH), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), mediaPipeWasm()],
  worker: { rolldownOptions: { output: { codeSplitting: false } } },
  server: { port: 5173 },
});
