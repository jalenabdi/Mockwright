// @vitest-environment jsdom

import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { API_URL } from "./api";
import { AuthProvider, RequireAuth, WAKING_SERVER_MESSAGE } from "./auth";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("pings health once per page load across Strict Mode and client-side navigation", async () => {
  const fetchHealth = vi.fn().mockRejectedValue(new Error("API is still starting"));
  vi.stubGlobal("fetch", fetchHealth);

  for (const pageLoad of [1, 2]) {
    // Re-import the app modules to model a fresh page load and module cache.
    vi.resetModules();
    const { LogIn, SignUp } = await import("../pages/Auth");
    const { AuthProvider: PageAuthProvider } = await import("./auth");
    const router = createMemoryRouter(
      [
        { path: "/login", element: <LogIn /> },
        { path: "/signup", element: <SignUp /> },
      ],
      { initialEntries: ["/login"] },
    );

    await act(async () => {
      root.render(
        <StrictMode key={pageLoad}>
          <PageAuthProvider><RouterProvider router={router} /></PageAuthProvider>
        </StrictMode>,
      );
    });
    expect(fetchHealth).toHaveBeenCalledTimes(pageLoad);
    expect(fetchHealth).toHaveBeenNthCalledWith(pageLoad, `${API_URL}/health`, { cache: "no-store" });

    await act(async () => { await router.navigate("/signup"); });
    expect(container.querySelector("h1")?.textContent).toBe("Create your account.");
    expect(fetchHealth).toHaveBeenCalledTimes(pageLoad);
  }
});

it("shows the waking message at 3 seconds and clears it when the session loads", async () => {
  localStorage.setItem("mockwright.token", "test-token");
  let resolveSession!: (response: Response) => void;
  const session = new Promise<Response>((resolve) => { resolveSession = resolve; });
  const fetchSession = vi.fn(() => session);
  vi.stubGlobal("fetch", fetchSession);
  const router = createMemoryRouter([
    { path: "/interviews/42", element: <RequireAuth>Interview 42</RequireAuth> },
  ], { initialEntries: ["/interviews/42"] });

  await act(async () => {
    root.render(<AuthProvider><RouterProvider router={router} /></AuthProvider>);
  });
  expect(fetchSession).toHaveBeenCalledWith(`${API_URL}/auth/me`, expect.anything());

  act(() => { vi.advanceTimersByTime(2_999); });
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Loading");

  act(() => { vi.advanceTimersByTime(1); });
  expect(container.querySelector('[role="status"]')?.textContent).toBe(WAKING_SERVER_MESSAGE);

  await act(async () => {
    resolveSession(Response.json({ id: 1, email: "ada@example.com" }));
  });
  expect(container.textContent).toBe("Interview 42");
});
