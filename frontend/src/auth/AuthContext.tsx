import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, setAccessToken, tryRefresh } from "../api/client";

export interface AuthState {
  id: string;
  email: string;
  fullName: string;
  mustChangePassword: boolean;
  roles: string[];
  permissions: string[];
}

interface AuthContextValue {
  user: AuthState | null;
  loading: boolean;
  hasPermission: (code: string) => boolean;
  login: (email: string, password: string) => Promise<{ mustChangePassword: boolean }>;
  logout: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthState | null>(null);
  const [loading, setLoading] = useState(true);

  // Restore session on app load (refresh cookie -> new access token -> profile)
  useEffect(() => {
    (async () => {
      const ok = await tryRefresh();
      if (ok) {
        try {
          const me = await api<AuthState>("/api/auth/me");
          setUser(me);
        } catch {
          setAccessToken(null);
        }
      }
      setLoading(false);
    })();
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const body = await api<{ accessToken: string; user: { id: string; email: string; fullName: string; mustChangePassword: boolean; roles: { code: string }[] } }>(
      "/api/auth/login",
      { method: "POST", body: JSON.stringify({ email, password }) }
    );
    setAccessToken(body.accessToken);
    const me = await api<AuthState>("/api/auth/me");
    setUser(me);
    return { mustChangePassword: me.mustChangePassword };
  }, []);

  const logout = useCallback(async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore network failures on logout
    }
    setAccessToken(null);
    setUser(null);
  }, []);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await api("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setUser((u) => (u ? { ...u, mustChangePassword: false } : u));
    const me = await api<AuthState>("/api/auth/me");
    setUser(me);
  }, []);

  const refreshProfile = useCallback(async () => {
    const me = await api<AuthState>("/api/auth/me");
    setUser(me);
  }, []);

  const hasPermission = useCallback((code: string) => Boolean(user?.permissions.includes(code)), [user]);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, hasPermission, login, logout, changePassword, refreshProfile }),
    [user, loading, hasPermission, login, logout, changePassword, refreshProfile]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
