import { useState, type FormEvent } from "react";
import { useAuth } from "../auth/AuthContext";
import { ErrorBanner } from "../components/ui";

export default function ChangePasswordPage() {
  const { user, changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  if (done) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100">
        <div className="card max-w-md p-8 text-center">
          <h1 className="mb-2 text-lg font-semibold text-slate-800">Password updated</h1>
          <p className="mb-6 text-sm text-slate-500">Your password has been changed. Other sessions were signed out.</p>
          <a href="/" className="btn-primary">
            Continue to dashboard
          </a>
        </div>
      </div>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword !== confirm) {
      setError("The new password and confirmation do not match");
      return;
    }
    setBusy(true);
    try {
      await changePassword(currentPassword, newPassword);
      setDone(true);
    } catch (err) {
      setError((err as Error).message || "Password change failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="card w-full max-w-md p-8">
        <h1 className="mb-1 text-lg font-semibold text-slate-800">Change your password</h1>
        <p className="mb-6 text-sm text-slate-500">
          {user?.mustChangePassword
            ? "Your account requires a new password before you can continue."
            : "Update your account password. All other sessions will be signed out."}
        </p>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="current">
              Current password
            </label>
            <input id="current" type="password" required className="input" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="new">
              New password
            </label>
            <input id="new" type="password" required className="input" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            <p className="mt-1 text-xs text-slate-400">At least 8 characters with uppercase, lowercase and a digit.</p>
          </div>
          <div>
            <label className="label" htmlFor="confirm">
              Confirm new password
            </label>
            <input id="confirm" type="password" required className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          <ErrorBanner error={error} />
          <button type="submit" className="btn-primary w-full" disabled={busy}>
            {busy ? "Saving…" : "Change password"}
          </button>
        </form>
      </div>
    </div>
  );
}
