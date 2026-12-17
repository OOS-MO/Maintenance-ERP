# PRICE LIST GUIDE — PART 04 §2

## Model

A **service price** (`ServicePrice`) row is immutable history. Every price
change closes the previous cycle (sets `effectiveTo`) and inserts a new row
in the same transaction — the price at any moment in time is therefore
always reconstructable, and historical quotations keep referencing the
exact price that produced them (see the price snapshot in
[QUOTATION_RULES.md](QUOTATION_RULES.md)).

Fields: `serviceId`, `priceType` (`FIXED` | `RANGE` | `ON_INSPECTION` |
`NOT_PRICED`), `minPrice`/`maxPrice` (RANGE), `fixedPrice` (FIXED),
`warrantyDays?`, `effectiveFrom`/`effectiveTo?`, `status`
(`ACTIVE` | `RETIRED`), `notes?`, audit fields. Exactly **one ACTIVE row
per service** is enforced by a partial unique index; a service with no
ACTIVE row is *unpriced*.

## Price types

| Type | Meaning | Quotation behaviour |
| --- | --- | --- |
| `FIXED` | One price (`fixedPrice`) | Line unit price resolved from the list + surcharge rules |
| `RANGE` | `minPrice` … `maxPrice` | Officer picks a unit price inside the range; outside requires an out-of-range justification (§7) |
| `ON_INSPECTION` | Priced after inspection | Officer enters the unit price manually (no list price) |
| `NOT_PRICED` | Not sold | Quotation lines for this service are rejected |

## Endpoints (all money as strings)

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| GET | `/api/pricing/prices` | `pricing.view` | Paged price history (filter by service/status) |
| POST | `/api/pricing/prices` | `pricing.manage` | Publish a new price (closes the current cycle) |
| POST | `/api/pricing/prices/:id/close` | `pricing.manage` | Retire a price without replacement |
| GET | `/api/pricing/prices/resolve` | `pricing.view` | Resolve the effective price for a service (`404 PRICE_NOT_FOUND` if unpriced) |
| GET | `/api/pricing/price-list` | `pricing.view` | Current effective price of every service (list page) |
| GET | `/api/pricing/price-list/print` | `quotations.export` | Printable price list (AR/EN) |

## Concurrency

Two officers publishing a price for the same service at the same moment
are serialized by a PostgreSQL advisory lock (`pricing:price:<serviceId>`):
exactly one cycle survives, the loser receives `409 PRICE_CYCLE_CONFLICT`.
Closing and republishing in one request is atomic — the service is never
left price-less unless explicitly closed.

## UI

**Commercial → Price List** shows every service with its current effective
price, type and warranty; "Set price" opens the publish dialog which
closes the old cycle transparently. **Printable view** renders the
bilingual (EN/AR) customer-facing price sheet — internal fields
(`internalCost`, margins) never appear on it.
