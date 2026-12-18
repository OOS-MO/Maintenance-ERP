// Authentication + authorization decorators (RBAC).
//
// Security properties (Master Instructions §9):
// - JWT access tokens are short-lived (TTL from Settings > Security).
// - Refresh tokens are 384-bit random values, stored ONLY as SHA-256
//   hashes, rotated on every refresh, revocable per session.
// - Permissions are resolved server-side from role assignments with a
//   short-lived in-process cache; cache is invalidated on any
//   user/role mutation. Frontend visibility is NEVER a security control.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "./errors.js";
import type { AuthUser, AccessPayload } from "../types.js";

interface CacheEntry {
  permissions: Set<string>;
  roleCodes: string[];
  exp: number;
}

const permCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30_000;

export function invalidatePermissionsFor(userId?: string) {
  if (userId) permCache.delete(userId);
  else permCache.clear();
}

async function resolveUser(app: FastifyInstance, userId: string): Promise<AuthUser> {
  const user = await app.prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
  });
  if (!user || !user.isActive) throw new AppError(401, "UNAUTHORIZED", "Authentication required");

  const cached = permCache.get(userId);
  let permissions: Set<string>;
  let roleCodes: string[];
  if (cached && cached.exp > Date.now()) {
    permissions = cached.permissions;
    roleCodes = cached.roleCodes;
  } else {
    permissions = new Set<string>();
    roleCodes = [];
    for (const ur of user.roles) {
      roleCodes.push(ur.role.code);
      for (const rp of ur.role.permissions) permissions.add(rp.permission.code);
    }
    permCache.set(userId, { permissions, roleCodes, exp: Date.now() + CACHE_TTL_MS });
  }

  return {
    id: user.id,
    tenantId: user.tenantId,
    sessionId: "",
    email: user.email,
    fullName: user.fullName,
    mustChangePassword: user.mustChangePassword,
    permissions,
    roleCodes,
  };
}

export async function authenticate(this: FastifyInstance, req: FastifyRequest, _reply: FastifyReply) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  let payload: AccessPayload;
  try {
    payload = (await req.jwtVerify<AccessPayload>()) as AccessPayload;
  } catch {
    throw new AppError(401, "UNAUTHORIZED", "Invalid or expired access token");
  }
  // T6 (PART 04 §3): an access token is only valid while its session
  // is alive. Without this check a logged-out or revoked session keeps
  // working until the JWT expires (<= 15 minutes). Trade-off: one extra
  // indexed primary-key lookup per authenticated request. Documented in
  // SECURITY.md.
  if (payload.sid) {
    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      select: { revokedAt: true, expiresAt: true },
    });
    if (!session || session.revokedAt || session.expiresAt <= new Date()) {
      throw new AppError(401, "SESSION_REVOKED", "Session expired or revoked - please log in again");
    }
  }
  const user = await resolveUser(this, payload.sub);
  user.sessionId = payload.sid;
  req.user = user;
}

export function installAuth(app: FastifyInstance) {
  app.decorate("authenticate", function (this: FastifyInstance, req: FastifyRequest, reply: FastifyReply) {
    return authenticate.call(this, req, reply);
  });
  /** PART 07: any one of the codes grants access (selectors that need
   * master data from another module's read permission, e.g. storekeepers
   * reading items/warehouses to record receipts and issues). */
  app.decorate("requireAnyPermission", (codes: string[]) => {
    return async function (this: FastifyInstance, req: FastifyRequest, reply: FastifyReply) {
      await authenticate.call(this, req, reply);
      if (!codes.some((c) => req.user?.permissions.has(c))) {
        throw new AppError(403, "FORBIDDEN", `Missing permission: one of ${codes.join(", ")}`);
      }
    }.bind(app);
  });
  app.decorate("requirePermission", (code: string) => {
    return async function (this: FastifyInstance, req: FastifyRequest, reply: FastifyReply) {
      await authenticate.call(this, req, reply);
      if (!req.user?.permissions.has(code)) {
        throw new AppError(403, "FORBIDDEN", `Missing permission: ${code}`);
      }
    }.bind(app);
  });
}
