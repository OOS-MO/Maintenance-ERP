// Centralized error handling + the AppError contract.
import type { FastifyInstance, FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";

export class AppError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string
  ) {
    super(message);
  }
}

export function installErrorHandler(app: FastifyInstance) {
  app.decorate("AppError", AppError);
  app.setErrorHandler((err: FastifyError | AppError | ZodError, req: FastifyRequest, reply: FastifyReply) => {
    // Zod validation failures -> 400 with issue list
    if (err instanceof ZodError) {
      return reply.status(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
      });
    }

    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
    }

    // Prisma known errors
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002") {
        return reply.status(409).send({ error: { code: "DUPLICATE", message: "A record with the same unique value already exists" } });
      }
      if (err.code === "P2025") {
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Record not found" } });
      }
    }

    // Fastify rate limit (has statusCode 429) and body limit (413)
    const anyErr = err as FastifyError & { statusCode?: number };
    if (typeof anyErr.statusCode === "number" && anyErr.statusCode >= 400 && anyErr.statusCode < 500 && anyErr.statusCode !== 401) {
      return reply.status(anyErr.statusCode).send({
        error: { code: `HTTP_${anyErr.statusCode}`, message: anyErr.message || "Request failed" },
      });
    }

    req.log.error({ err }, "Unhandled error");
    return reply.status(500).send({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  });
}
