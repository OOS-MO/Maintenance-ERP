import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { Pagination, Spinner } from "../components/ui";

interface AuditRow {
  id: string;
  module: string;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
  user: { id: string; fullName: string; email: string } | null;
}
interface PageData {
  items: AuditRow[];
  total: number;
  page: number;
  limit: number;
}

const LIMIT = 15;

export default function AuditPage() {
  const [data, setData] = useState<PageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [module, setModule] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<AuditRow | null>(null);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
      if (module) params.set("module", module);
      if (action) params.set("action", action);
      if (from) params.set("from", new Date(`${from}T00:00:00Z`).toISOString());
      if (to) params.set("to", new Date(`${to}T23:59:59Z`).toISOString());
      setData(await api<PageData>(`/api/audit?${params}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [page, module, action, from, to]);

  useEffect(() => {
    load();
  }, [load]);

  const fmtDate = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-slate-800">Audit Logs</h1>
        <p className="text-sm text-slate-500">Immutable trail of security-relevant events. Entries cannot be edited or deleted.</p>
      </div>

      {error ? <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div>
            <label className="label">Module</label>
            <select className="input max-w-40 !py-1.5" value={module} onChange={(e) => { setPage(1); setModule(e.target.value); }}>
              <option value="">All</option>
              <option value="auth">auth</option>
              <option value="users">users</option>
              <option value="roles">roles</option>
              <option value="settings">settings</option>
              <option value="files">files</option>
            </select>
          </div>
          <div>
            <label className="label">Action</label>
            <input className="input max-w-44 !py-1.5" placeholder="e.g. USER_CREATED" value={action} onChange={(e) => { setPage(1); setAction(e.target.value); }} />
          </div>
          <div>
            <label className="label">From</label>
            <input type="date" className="input !py-1.5" value={from} onChange={(e) => { setPage(1); setFrom(e.target.value); }} />
          </div>
          <div>
            <label className="label">To</label>
            <input type="date" className="input !py-1.5" value={to} onChange={(e) => { setPage(1); setTo(e.target.value); }} />
          </div>
          <button className="btn-secondary !py-1.5 text-xs" onClick={() => { setModule(""); setAction(""); setFrom(""); setTo(""); setPage(1); }}>
            Clear filters
          </button>
        </div>

        {!data ? (
          <Spinner />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">When</th>
                <th className="table-th">User</th>
                <th className="table-th">Module</th>
                <th className="table-th">Action</th>
                <th className="table-th">Entity</th>
                <th className="table-th">IP</th>
                <th className="table-th text-right">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="table-td whitespace-nowrap text-slate-500">{fmtDate(row.createdAt)}</td>
                  <td className="table-td">
                    <div className="font-medium text-slate-700">{row.user?.fullName ?? "—"}</div>
                  </td>
                  <td className="table-td">
                    <span className="badge bg-slate-100 text-slate-600">{row.module}</span>
                  </td>
                  <td className="table-td font-medium text-slate-700">{row.action}</td>
                  <td className="table-td text-slate-500">{row.entityType}</td>
                  <td className="table-td font-mono text-xs text-slate-400">{row.ip ?? "—"}</td>
                  <td className="table-td text-right">
                    <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => setDetail(row)} disabled={!row.before && !row.after}>
                      View
                    </button>
                  </td>
                </tr>
              ))}
              {data.items.length === 0 ? (
                <tr>
                  <td className="table-td py-8 text-center text-slate-400" colSpan={7}>
                    No audit entries match the filters
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
        {data ? <Pagination page={data.page} limit={data.limit} total={data.total} onPageChange={setPage} /> : null}
      </div>

      {detail ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setDetail(null)}>
          <div className="max-h-[80vh] w-full max-w-2xl overflow-auto rounded-lg bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-800">
                {detail.module} · {detail.action}
              </h2>
              <button className="btn-secondary !px-3 !py-1 text-xs" onClick={() => setDetail(null)}>
                Close
              </button>
            </div>
            {detail.before ? (
              <div className="mb-4">
                <div className="label">Before</div>
                <pre className="overflow-auto rounded-md bg-slate-50 p-3 text-xs text-slate-600 ring-1 ring-slate-200">{JSON.stringify(detail.before, null, 2)}</pre>
              </div>
            ) : null}
            {detail.after ? (
              <div>
                <div className="label">After</div>
                <pre className="overflow-auto rounded-md bg-slate-50 p-3 text-xs text-slate-600 ring-1 ring-slate-200">{JSON.stringify(detail.after, null, 2)}</pre>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
