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

/** Auth headers for raw fetch calls (file downloads) that bypass `api()`. */
export function authHeaders(): Record<string, string> {
  return accessToken ? { authorization: `Bearer ${accessToken}` } : {};
}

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

export async function uploadFile(file: File): Promise<{ id: string; url: string; contentPath: string; originalName: string; sizeBytes: number }> {
  return uploadTo("/api/files/upload", file) as Promise<{ id: string; url: string; contentPath: string; originalName: string; sizeBytes: number }>;
}

/**
 * T4 (PART 04): stored files are served by the authenticated
 * GET /api/files/:id/content endpoint, so a plain <a href> cannot be
 * used. This fetches the blob with the Bearer token and opens it in a
 * new tab via a temporary object URL.
 */
export async function openStoredFile(fileId: string, fallbackName = "file"): Promise<void> {
  const headers = new Headers();
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  const res = await fetch(`/api/files/${fileId}/content`, { headers, credentials: "include" });
  if (!res.ok) {
    throw new ApiError(res.status, "FILE_FETCH_FAILED", "Could not load the file");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Authenticated object URL for embedding (e.g. <img src>) - the
 * caller must revoke the returned URL when done. */
export async function fetchStoredObjectUrl(fileId: string): Promise<string> {
  const headers = new Headers();
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  const res = await fetch(`/api/files/${fileId}/content`, { headers, credentials: "include" });
  if (!res.ok) {
    throw new ApiError(res.status, "FILE_FETCH_FAILED", "Could not load the file");
  }
  return URL.createObjectURL(await res.blob());
}

/** Parse "/api/files/<id>/content" (or a legacy value) into a file id. */
export function fileContentId(contentPath: string | null | undefined): string | null {
  if (!contentPath) return null;
  const m = /\/api\/files\/([A-Za-z0-9]+)\/content/.exec(contentPath);
  return m ? m[1] : null;
}

/**
 * PART 05: authenticated file download (report CSV exports). Fetches the
 * blob with the Bearer token and triggers a browser download through a
 * temporary <a download> + object URL.
 */
export async function downloadFile(path: string, fallbackName: string): Promise<void> {
  const headers = new Headers();
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);
  const res = await fetch(path, { headers, credentials: "include" });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? "DOWNLOAD_FAILED", err?.message ?? "Download failed");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  a.download = match?.[1] ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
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
