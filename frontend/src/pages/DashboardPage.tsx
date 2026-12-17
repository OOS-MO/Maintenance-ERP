import { useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import { Spinner } from "../components/ui";

interface Summary {
  usersTotal: number;
  usersActive: number;
  roles: number;
  activeSessions: number;
  failedLogins24h: number;
  logins7d: number;
  recent: { id: string; module: string; action: string; entityType: string; entityId: string | null; createdAt: string; user: { fullName: string; email: string } | null }[];
}

function KpiCard({ label, value, hint, accent }: { label: string; value: number | string; hint?: string; accent?: string }) {
  return (
    <div className="card p-5">
      <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</div>
      <div className={`mt-2 text-3xl font-semibold ${accent ?? "text-slate-800"}`}>{value}</div>
      {hint ? <div className="mt-1 text-xs text-slate-400">{hint}</div> : null}
    </div>
  );
}

const fmtDate = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

export default function DashboardPage() {
  const { user } = useAuth();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Summary>("/api/dashboard/summary")
      .then(setSummary)
      .catch((e) => setError((e as Error).message));
  }, []);

  if (error) return <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>;
  if (!summary) return <Spinner label="Loading dashboard…" />;

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-slate-800">Welcome back, {user?.fullName?.split(" ")[0]}</h1>
        <p className="text-sm text-slate-500">Foundation module status - operations, accounting and integrations arrive in the next PARTs.</p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="Users" value={summary.usersTotal} hint={`${summary.usersActive} active`} />
        <KpiCard label="Roles" value={summary.roles} />
        <KpiCard label="My sessions" value={summary.activeSessions} hint="active refresh sessions" />
        <KpiCard label="Logins (7d)" value={summary.logins7d} />
        <KpiCard label="Failed logins (24h)" value={summary.failedLogins24h} accent={summary.failedLogins24h > 0 ? "text-amber-600" : undefined} />
        <KpiCard label="System" value="Healthy" hint="foundation online" accent="text-emerald-600" />
      </div>

      <div className="card mt-6 overflow-hidden">
        <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-700">Recent activity</div>
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">When</th>
              <th className="table-th">User</th>
              <th className="table-th">Module</th>
              <th className="table-th">Action</th>
              <th className="table-th">Entity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {summary.recent.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(r.createdAt)}</td>
                <td className="table-td">{r.user?.fullName ?? "—"}</td>
                <td className="table-td">
                  <span className="badge bg-slate-100 text-slate-600">{r.module}</span>
                </td>
                <td className="table-td font-medium text-slate-700">{r.action}</td>
                <td className="table-td text-slate-500">{r.entityType}</td>
              </tr>
            ))}
            {summary.recent.length === 0 ? (
              <tr>
                <td className="table-td text-center text-slate-400" colSpan={5}>
                  No activity yet
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
