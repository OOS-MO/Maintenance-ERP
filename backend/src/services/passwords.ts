// Password helpers shared by auth + user modules.
import { randomBytes } from "node:crypto";
import { z } from "zod";

export function passwordPolicySchema(minLength: number, requireUpperLowerDigit: boolean) {
  return z
    .string()
    .min(minLength, `Password must be at least ${minLength} characters`)
    .refine((s) => !requireUpperLowerDigit || /[a-z]/.test(s), "Password must contain a lowercase letter")
    .refine((s) => !requireUpperLowerDigit || /[A-Z]/.test(s), "Password must contain an uppercase letter")
    .refine((s) => !requireUpperLowerDigit || /[0-9]/.test(s), "Password must contain a digit");
}

export function generateTempPassword(): string {
  // Guaranteed policy-compliant: mixed case + digits + randomness.
  return `Oos-${randomBytes(8).toString("base64url")}9A`;
}
