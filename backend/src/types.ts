import { PrismaClient } from "@prisma/client";

export interface AuthUser {
  id: string;
  tenantId: string;
  sessionId: string;
  email: string;
  fullName: string;
  mustChangePassword: boolean;
  permissions: Set<string>;
  roleCodes: string[];
}

/** JWT access-token payload (signed by @fastify/jwt) */
export interface AccessPayload {
  sub: string; // user id
  tid: string; // tenant id
  sid: string; // session id
}

declare module "fastify" {
  interface FastifyInstance {
    prisma: PrismaClient;
    /** Verifies the Bearer JWT and attaches req.user */
    authenticate: (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => Promise<void>;
    /** Returns a preHandler enforcing the given permission code */
    requirePermission: (code: string) => (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => Promise<void>;
    requireAnyPermission: (codes: string[]) => (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => Promise<void>;
    /** Throws AppError with statusCode + machine-readable code */
    AppError: new (statusCode: number, code: string, message: string) => Error;
  }
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: AccessPayload;
    user: AuthUser;
  }
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}
