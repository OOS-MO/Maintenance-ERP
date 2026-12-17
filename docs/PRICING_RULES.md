# PRICING RULES — PART 04 §6

## Principles

1. **Pure engine.** `backend/src/modules/commercial/rules-engine.ts` is a
   deterministic pure function (`evaluateRules(context) → matches`): no
   database, no clock reads, no side effects. It is fully unit-tested
   (21 cases in `tests/commercial-rules.test.ts`).
2. **The Gouna plan is configuration, never code.** Urgent +30 %,
   evening, Friday and holiday percentages live in
   `settings.surcharges` (Settings → Pricing) and can be changed or
   zeroed at runtime. No surcharge is hard-coded.
3. **Explicit rules override settings defaults.** An explicit
   `PricingRule` row of a given type always wins over the settings
   default of the same type — the default is the fallback, both are
   never applied together.
4. **All boundaries in the company timezone.** Evening windows, Friday
   and holiday evaluation use `localization.timezone`
   (default `Africa/Cairo`).

## Rule row (`PricingRule`)

| Field | Values | Meaning |
| --- | --- | --- |
| `code` | unique per tenant | Stable reference used by snapshots |
| `type` | `PRIORITY_SURCHARGE`, `TIME_WINDOW_SURCHARGE`, `CATEGORY_MULTIPLIER`, `CUSTOMER_SURCHARGE` | What triggers the rule |
| `condition` | JSON | Type-specific match (priority list, weekday/time window, category list, customer list) |
| `adjustmentType` | `PERCENT`, `FIXED` | Percentage of the applicable base or a flat amount |
| `value` | Decimal(14,2) | The percent or the flat amount |
| `appliesTo` | `SERVICE_TOTAL`, `PARTS`, `LINE` | Which lines the adjustment applies to |
| `stacking` | `SUM`, `MAX` | How several matched rules of the same type combine (SUM adds percents, MAX keeps the largest) |
| `capPercent` | Decimal(5,2)? | Per-rule cap on the combined surcharge |
| `status` | `ACTIVE`, `INACTIVE` | Inactive rules never evaluate |
| `effectiveFrom`/`effectiveTo` | dates | Lazy evaluation at read time (§8) |

## Evaluation order (decision D12)

1. **Service price** — the ACTIVE `ServicePrice` cycle for the line's
   service (FIXED base, or the technician's final price inside RANGE
   bounds). See [PRICE_LIST_GUIDE.md](PRICE_LIST_GUIDE.md).
2. **Priority surcharge** — explicit rules whose condition matches the
   quotation priority; else the settings default:
   `surcharges.urgentPercent` applied when the priority is in
   `urgentPriorities`, and (when `sameDayOnly`) the scheduled slot is
   on the same local calendar day.
3. **Time-window surcharge** — explicit rules matching the local
   weekday/time window; else the settings defaults:
   `eveningPercent` between `eveningFrom`/`eveningTo`, `fridayPercent`
   on local Fridays, `holidayPercent` on configured `holidays`.
4. **Caps** — per-rule `capPercent` first, then the global
   `surcharges.capPercent` (settings).
5. **Discount & tax** — applied by the totals calculator
   (`money.ts`), not the engine.

Percent and FIXED adjustments of the same match set never mix: percent
rules stack per their `stacking` policy; a FIXED rule applies its flat
amount. The chosen adjustments and their inputs are stored in the line's
`priceSnapshot` — the quotation never recomputes history.

## Endpoints

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| GET | `/api/pricing/rules` | `pricing.view` | List rules (paged, filter status/type) |
| POST | `/api/pricing/rules` | `pricing.rules.manage` | Create a rule (unique `code`) |
| PATCH | `/api/pricing/rules/:id` | `pricing.rules.manage` | Update a rule |
| POST | `/api/pricing/rules/:id/status` | `pricing.rules.manage` | Activate / deactivate |
| POST | `/api/pricing/rules/evaluate` | `pricing.view` | Stateless preview — what would match for a context (used by the quotation form) |
| GET | `/api/pricing/surcharges/defaults` | `pricing.view` | The effective settings defaults (flattened, zeroed if disabled) |

## UI

**Commercial → Pricing Rules** manages rule rows; the quotation form's
rules preview calls `rules/evaluate` live so the officer sees exactly
which surcharges will be applied (e.g. *"Urgent same-day visit (+30 %)"*)
before saving. The preview is informational — the server recomputes
everything with `Decimal` arithmetic at save time (HALF_UP, 2 decimals).
