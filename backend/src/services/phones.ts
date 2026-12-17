// ============================================================
// Phone normalization (PART 02 - customers/technicians/suppliers)
//
// Egypt-focused but generic: returns a comparable digit string used
// ONLY for duplicate-detection queries and availability matching.
// Phones are never unique constraints (multiple customer records may
// legitimately share a contact number).
//
// Canonical form for Egyptian numbers = national significant number
// without the leading 0 and without the country code:
//   "+20 100 123 4567", "00201001234567", "01001234567"
//   all normalize to "1001234567".
// ============================================================

/**
 * Normalize a phone number to a comparable digit string.
 * Returns null when the input contains no usable number.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  let digits = trimmed.replace(/\D+/g, "");
  if (!digits) return null;

  // International dialing prefix
  if (digits.startsWith("00")) digits = digits.slice(2);

  // Egyptian numbers: with country code "20" + 10-digit NSN (12 digits)
  if (digits.length === 12 && digits.startsWith("20")) digits = digits.slice(2);
  // Local form "0" + 10-digit NSN (11 digits) -> strip the leading 0
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);

  if (digits.length < 6) return null;
  // Sanity ceiling: longer than any real E.164 number (15 digits)
  if (digits.length > 15) return null;
  return digits;
}

/**
 * Standard E.164 rendering for a normalized Egyptian number, for
 * future WhatsApp/Facebook channel matching.
 */
export function toE164(normalized: string, defaultCountry = "20"): string {
  return `+${defaultCountry}${normalized.replace(/^0/, "")}`;
}
