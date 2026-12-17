// API client: fetch wrapper with in-memory access token + automatic
// refresh-cookie rotation on 401. Never stores tokens in localStorage.
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
  }
}

let accessToken: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

// Single-flight refresh: the server rotates the refresh cookie on every
// /api/auth/refresh call, so two CONCURRENT refreshes would race - the
// second request would send the already-rotated cookie and fail, logging
// the user out. PART 02 pages fire several parallel list queries; all
// 401-retries and the session-restore must share one in-flight refresh.
let refreshInflight: Promise<boolean> | null = null;

export async function tryRefresh(): Promise<boolean> {
  if (refreshInflight) return refreshInflight;
  refreshInflight = (async () => {
    try {
      const res = await fetch("/api/auth/refresh", {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) return false;
      const body = await res.json();
      accessToken = body.accessToken ?? null;
      return Boolean(accessToken);
    } catch {
      return false;
    } finally {
      // allow the next refresh cycle after this one settles
      refreshInflight = null;
    }
  })();
  return refreshInflight;
}

export async function api<T = unknown>(path: string, options: RequestInit = {}, retry = true): Promise<T> {
  const headers = new Headers(options.headers);
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");

  const res = await fetch(path, { ...options, headers, credentials: "include" });

  if (res.status === 401 && retry) {
    // login/refresh failures must not loop
    if (!path.startsWith("/api/auth/")) {
      const refreshed = await tryRefresh();
      if (refreshed) return api<T>(path, options, false);
    }
  }

  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? `HTTP_${res.status}`, err?.message ?? res.statusText);
  }
  return body as T;
}

export async function uploadFile(file: File): Promise<{ id: string; url: string; originalName: string; sizeBytes: number }> {
  return uploadTo("/api/files/upload", file) as Promise<{ id: string; url: string; originalName: string; sizeBytes: number }>;
}

/**
 * Generic authenticated multipart upload (PART 02: used for
 * /api/attachments/:entityType/:entityId and /api/files/upload).
 */
export async function uploadTo<T = unknown>(url: string, file: File, fieldName = "file"): Promise<T> {
  const headers = new Headers();
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  const form = new FormData();
  form.append(fieldName, file);
  const res = await fetch(url, { method: "POST", headers, body: form, credentials: "include" });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "UPLOAD_FAILED", err?.message ?? "Upload failed");
  }
  return body as T;
}
