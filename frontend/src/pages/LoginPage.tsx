import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { useAuth } from "../auth/AuthContext";

function LoginPage() {
  const { login, user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [branding, setBranding] = useState<{ companyName: string; companyNameAr: string; logoUrl: string; primaryColor: string } | null>(null);

  useEffect(() => {
    fetch("/api/public/branding")
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => setBranding(b))
      .catch(() => setBranding(null));
  }, []);

  if (!loading && user) {
    return <Navigate to={user.mustChangePassword ? "/change-password" : "/"} replace />;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { mustChangePassword } = await login(email, password);
      navigate(mustChangePassword ? "/change-password" : (location.state as { from?: string } | null)?.from ?? "/", { replace: true });
    } catch (err) {
      setError((err as Error).message || "Login failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-sm">
        <div className="card p-8">
          <div className="mb-6 flex flex-col items-center gap-2">
            {branding?.logoUrl ? (
              <img src={branding.logoUrl} alt="Company logo" className="h-14 w-auto" />
            ) : (
              <div
                className="flex h-14 w-14 items-center justify-center rounded-lg text-xl font-bold text-white"
                style={{ backgroundColor: branding?.primaryColor ?? "#1d4ed8" }}
              >
                {(branding?.companyName ?? "OOS").charAt(0)}
              </div>
            )}
            <div className="text-center">
              <h1 className="text-lg font-semibold text-slate-800">{branding?.companyName ?? "OOS Maintenance ERP"}</h1>
              {branding?.companyNameAr ? <p className="text-sm text-slate-400">{branding.companyNameAr}</p> : null}
            </div>
          </div>

          <form onSubmit={submit} className="space-y-4">
            <div>
              <label className="label" htmlFor="email">
                Email
              </label>
              <input
                id="email"
                type="email"
                required
                autoComplete="email"
                className="input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
              />
            </div>
            <div>
              <label className="label" htmlFor="password">
                Password
              </label>
              <input
                id="password"
                type="password"
                required
                autoComplete="current-password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error ? (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                {error}
              </div>
            ) : null}
            <button type="submit" className="btn-primary w-full" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </div>
        <p className="mt-4 text-center text-xs text-slate-400">OOS Maintenance ERP · Gouna Maintenance Project</p>
      </div>
    </div>
  );
}

export default LoginPage;
