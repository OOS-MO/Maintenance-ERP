# PART 10 Implementation Report — FIFO Valuation (v0.10.0)

## Scope delivered

FIFO as a full alternative to the moving weighted average, per the task:

- Setting **`inventory.valuation.method = WEIGHTED_AVERAGE | FIFO`**.
- New table **`StockLayer`** (item, warehouse, remaining quantity, remaining
  value, unit cost, layer date, source-document trace).
- Issue cost consumes the **oldest layers first**; full-quantity issues take
  the **full remaining value** (no rounding residue).
- Changing the method while stock exists returns **409**
  (`VALUATION_METHOD_LOCKED`).
- Tests: FIFO example, residue, ledger = valuation.

## Design

Everything still flows through the PART 07 stock core - `moveStock` gains a
FIFO branch (`moveStockFifo`), and a new method-aware **`issueCost`**
replaces the direct `lineCost` calls in issues / transfers / counts, so
estimates and applied costs are identical under both methods. The
weighted-average path is bit-for-bit unchanged (all PART 07-09 tests green).

Movement classification under FIFO:

| Movement | Rule |
|---|---|
| Inbound (+qty): RECEIPT, SUPPLIER_BILL PARTS, TRANSFER_IN, ISSUE_REVERSAL (goods return), count surplus | creates a **layer** carrying the move's value |
| Generic outbound (-qty): ISSUE, TRANSFER_OUT, count shortage | consumes the **oldest layers first**; a fully consumed layer gives its exact remaining value; issuing everything takes the full remaining value |
| Document-specific outbound reversal: RECEIPT_REVERSAL, TRANSFER_IN_REVERSAL, count surplus reversal | consumes **the layer the document created** at its stored value |

Why the last rule matters: reversals mirror the ORIGINAL journal amounts
(`reverseFinance`), so the stock value change must equal the original
amount. Under FIFO, consuming "oldest first" on a reversal could remove a
different value than the journal - breaking the 1400 ledger = valuation
invariant. Consuming the document's own layer keeps them identical; when
that layer was already (partially) issued the reversal is blocked with 409
`INSUFFICIENT_STOCK_TO_REVERSE` ("reverse the issues first") - a stricter
but value-correct rule, documented in INVENTORY_RULES.md §2b.

Invariants asserted after every test step:

1. stock valuation report total == net of the Inventory 1400 ledger;
2. every `StockBalance.value` == sum of its `StockLayer.remainingValue`.

## Method switch

`PUT /api/settings/inventory` now rejects a `valuation.method` change with
**409 `VALUATION_METHOD_LOCKED`** while any stock balance has quantity on
hand (settings/routes.ts). Switching on an empty warehouse works both ways.
The zod enum extends to `["WEIGHTED_AVERAGE", "FIFO"]`; tenants without the
row keep the documented default.

## Files changed

- `database/schema/schema.prisma` (+ `StockLayer`, Tenant relation)
- `database/migrations/20261223000000_part10_fifo_valuation/` (new table only,
  generated the PART 07 way)
- `backend/src/modules/inventory/stock.ts` — `valuationMethod`, `issueCost`,
  `consumeLayersFifo`, `moveStockFifo`, shared `finishMove`
- `backend/src/modules/inventory/issues.ts`, `transfers.ts`, `counts.ts` —
  cost via `issueCost` (method-aware), comments
- `backend/src/services/settings.ts` — enum + comment
- `backend/src/modules/settings/routes.ts` — method-switch guard
- `backend/tests/inventory-fifo.test.ts` (7 tests)
- docs: `INVENTORY_RULES.md` §2/§2b + limitations, `CHANGELOG.md` 0.10.0,
  `IMPLEMENTATION_ROADMAP.md`, this report

## Tests

- `tests/inventory-fifo.test.ts`: classic FIFO example (10 @ 100 + 10 @ 120;
  issues cost 500.00 then 1100.00, layer rows verified), no-residue
  full-quantity rule (3 @ 100.00 -> 33.33 + 66.67 == 100.00), goods return
  as a new layer at the issued cost, strict own-layer reversal (receipt
  reversal blocked after its layer was issued, allowed while intact),
  transfers consume/create layers, count shortage costs from layers and
  posts the net journal, method lock (409 while stock exists).
- **Full suite: 47 files / 425 tests green** (was 46 / 418). Backend
  `tsc --noEmit` clean. No frontend changes (the settings module has no
  hard-coded valuation widget; the API accepts the new value).

## Known limitations

- No re-costing migration between methods: the switch requires empty stock.
- Strict FIFO reversal rule: a receipt / transfer / count-surplus reversal
  needs its own layer intact, even when the total quantity is on hand.
- Layers are an internal costing structure; no user-facing layer report yet
  (the balances / movements / valuation reports are unchanged).
- `avgCost` on the balance is informational under FIFO (blended average);
  it is not used for costing.
