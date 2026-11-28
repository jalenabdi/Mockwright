import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, useLocation } from "react-router";

import { api, getToken, setToken, UNAUTHORIZED_EVENT, type User } from "./api";

interface AuthState {
  user: User | null;
  token: string | null;
  loading: boolean;
  wakingServer: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

interface Session {
  token: string;
  user?: User | null; // undefined while /auth/me is pending
}

const AuthContext = createContext<AuthState | null>(null);

export const WAKING_SERVER_MESSAGE = "Waking up the server, this can take up to a minute…";

export function useWakingServer(pending: boolean): boolean {
  const [delayed, setDelayed] = useState(false);

  useEffect(() => {
    if (!pending) {
      setDelayed(false);
      return;
    }
    const timer = window.setTimeout(() => setDelayed(true), 3_000);
    return () => window.clearTimeout(timer);
  }, [pending]);

  return pending && delayed;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => {
    const token = getToken();
    return token ? { token } : null;
  });
  const token = session?.token ?? null;
  const user = session?.user ?? null;
  const loading = session !== null && session.user === undefined;
  const wakingServer = useWakingServer(loading);

  useEffect(() => {
    if (!session || session.user !== undefined) return;
    let cancelled = false;
    api
      .me()
      // A 401 clears the token through UNAUTHORIZED_EVENT. Any other failure
      // (server briefly down) keeps the user signed in.
      .catch(() => null)
      .then((me) => {
        if (!cancelled) {
          setSession((current) => current === session ? { ...session, user: me } : current);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session]);

  useEffect(() => {
    const onUnauthorized = () => setSession(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const { access_token } = await api.login(email.trim(), password);
    setToken(access_token);
    setSession({ token: access_token });
  }, []);

  const register = useCallback(async (email: string, password: string) => {
    const { access_token, id, email: registeredEmail } = await api.register(email.trim(), password);
    if (!access_token) throw new Error("Your account was created. Log in to continue.");
    setToken(access_token);
    setSession({ token: access_token, user: { id, email: registeredEmail } });
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setSession(null);
  }, []);

  const value = useMemo(
    () => ({ user, token, loading, wakingServer, login, register, logout }),
    [user, token, loading, wakingServer, login, register, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>.");
  return value;
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { token, loading, wakingServer } = useAuth();
  const location = useLocation();
  if (!token) {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (loading) return <FullPageSpinner message={wakingServer ? WAKING_SERVER_MESSAGE : undefined} />;
  return <>{children}</>;
}

export function FullPageSpinner({ label = "Loading", message }: { label?: string; message?: string }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center" role="status" aria-live="polite">
      <span className="spinner size-6 rounded-full border-2 border-line-strong border-t-fg" />
      <span className={message ? "text-[14px] text-muted" : "sr-only"}>{message ?? label}</span>
    </div>
  );
}
