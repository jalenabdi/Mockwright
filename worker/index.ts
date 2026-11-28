interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  API_HEALTH_URL: string;
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    try {
      await fetch(env.API_HEALTH_URL, { signal: AbortSignal.timeout(10_000) });
    } catch {
      // A slow or unavailable API can be retried on the next scheduled run.
    }
  },
};
