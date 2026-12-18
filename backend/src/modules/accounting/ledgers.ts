// ============================================================
// PART 05 - Module D: Ledgers, Aging & Reconciliation
//
//  GET /api/accounting/ledger?accountId&from&to   general ledger by
//                                                 account (opening,
//                                                 movements, closing)
//  GET /api/accounting/aging/customers            AR aging buckets
//  GET /api/accounting/aging/suppliers            AP aging buckets
//  GET /api/accounting/aging/technicians          payable aging buckets
//  GET /api/accounting/reconciliation             control accounts vs
//                                                 subledger balances
//
// Aging buckets: 0-30 / 31-60 / 61-90 / 90+ days by due date vs the
// as-of date (resolved in the company timezone). All amounts base
// currency, POSTED entries only.
// ============================================================
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../plugins/errors.js";
import { D } from "../commercial/money.js";

const querySchema = z.object({
  accountId: z.string().min(1),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const agingQuery = z.object({ asOf: z.coerce.date().optional() });

const BUCKETS: { key: string; label: string; min: number; max: number }[] = [
  { key: "b0_30", label: "0-30 days", min: -99999, max: 30 },
  { key: "b31_60", label: "31-60 days", min: 31, max: 60 },
  { key: "b61_90", label: "61-90 days", min: 61, max: 90 },
  { key: "b90plus", label: "90+ days", min: 91, max: 999999 },
];

export default async function ledgerRoutes(app: FastifyInstance) {
  // ---------------- General ledger ----------------
  app.get("/ledger", { preHandler: [app.requirePermission("accounting.ledger.view")] }, async (req) => {
    const q = querySchema.parse(req.query);
    const tenantId = req.user!.tenantId;
    const account = await app.prisma.account.findFirst({ where: { id: q.accountId, tenantId } });
    if (!account) throw new AppError(404, "NOT_FOUND", "Account not found");

    // opening balance = movement strictly before `from`
    const openingWhere = {
      tenantId,
      accountId: account.id,
      entry: { status: { in: ["POSTED", "REVERSED"] } as never, deletedAt: null, ...(q.from ? { entryDate: { lt: q.from } } : {}) },
    };
    const opening = await app.prisma.journalLine.aggregate({ where: openingWhere, _sum: { baseDebit: true, baseCredit: true } });
    let openingNet = new D(opening._sum.baseDebit ?? 0).minus(new D(opening._sum.baseCredit ?? 0));

    const movementWhere = {
      tenantId,
      accountId: account.id,
      entry: {
        status: { in: ["POSTED", "REVERSED"] } as never,
        deletedAt: null,
        ...(q.from || q.to ? { entryDate: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
      },
    };
    const lines = await app.prisma.journalLine.findMany({
      where: movementWhere,
      orderBy: [{ entry: { entryDate: "asc" } }, { lineNo: "asc" }],
      include: { entry: { select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true, sourceId: true, sourceNumber: true } } },
    });

    let running = openingNet;
    const rows = lines.map((l) => {
      const net = new D(l.baseDebit).minus(new D(l.baseCredit));
      running = running.plus(net);
      return {
        lineId: l.id,
        entryId: l.entry.id,
        entryNumber: l.entry.entryNumber,
        entryDate: l.entry.entryDate,
        description: l.description ?? l.entry.description,
        debit: l.baseDebit.toString(),
        credit: l.baseCredit.toString(),
        balance: running.toString(),
      };
    });
    return {
      account: { id: account.id, code: account.code, nameEn: account.nameEn, type: account.type, isControl: account.isControl },
      openingBalance: openingNet.toString(),
      movements: rows,
      totalDebit: lines.reduce((acc, l) => acc.plus(new D(l.baseDebit)), new D(0)).toString(),
      totalCredit: lines.reduce((acc, l) => acc.plus(new D(l.baseCredit)), new D(0)).toString(),
      closingBalance: running.toString(),
    };
  });

  // ---------------- Aging ----------------
  async function aging(tenantId: string, kind: "customers" | "suppliers" | "technicians", asOf: Date) {
    if (kind === "customers") {
      const items = await app.prisma.customerOpenItem.findMany({
        where: { tenantId, status: "OPEN" },
        include: { customer: { select: { id: true, code: true, firstName: true, lastName: true, companyName: true } } },
      });
      return bucketize(
        items.map((i) => ({
          party: i.customer ? `${i.customer.code} ${i.customer.companyName ?? `${i.customer.firstName} ${i.customer.lastName}`}` : i.customerId,
          partyId: i.customerId,
          dueDate: i.dueDate,
          openAmount: i.openAmount,
          originType: i.originType,
          originNumber: i.originNumber,
        })),
        asOf
      );
    }
    if (kind === "suppliers") {
      const items = await app.prisma.supplierOpenItem.findMany({
        where: { tenantId, status: "OPEN" },
        include: { supplier: { select: { id: true, code: true, nameEn: true } } },
      });
      return bucketize(
        items.map((i) => ({ party: i.supplier ? `${i.supplier.code} ${i.supplier.nameEn}` : i.supplierId, partyId: i.supplierId, dueDate: i.dueDate, openAmount: i.openAmount, originType: i.originType, originNumber: i.originNumber })),
        asOf
      );
    }
    const items = await app.prisma.technicianOpenItem.findMany({
      where: { tenantId, status: "OPEN" },
      include: { technician: { select: { id: true, code: true, fullName: true } } },
    });
    return bucketize(
      items.map((i) => ({ party: i.technician ? `${i.technician.code} ${i.technician.fullName}` : i.technicianId, partyId: i.technicianId, dueDate: i.dueDate, openAmount: i.openAmount, originType: i.originType, originNumber: i.originNumber })),
      asOf
    );
  }

  function bucketize(
    items: { party: string; partyId: string; dueDate: Date; openAmount: unknown; originType: string; originNumber: string | null }[],
    asOf: Date
  ) {
    const buckets: Record<string, { label: string; total: string; parties: Record<string, string> }> = {};
    for (const b of BUCKETS) buckets[b.key] = { label: b.label, total: "0", parties: {} };
    const detail: { party: string; partyId: string; dueDate: string; daysOverdue: number; bucket: string; openAmount: string; originType: string; originNumber: string | null }[] = [];
    for (const item of items) {
      const days = Math.floor((asOf.getTime() - item.dueDate.getTime()) / 86_400_000);
      const bucket = BUCKETS.find((b) => days <= b.max && days >= b.min) ?? BUCKETS[BUCKETS.length - 1];
      const amount = new D(item.openAmount as string);
      buckets[bucket.key].total = new D(buckets[bucket.key].total).plus(amount).toString();
      buckets[bucket.key].parties[item.party] = new D(buckets[bucket.key].parties[item.party] ?? "0").plus(amount).toString();
      detail.push({
        party: item.party,
        partyId: item.partyId,
        dueDate: item.dueDate.toISOString(),
        daysOverdue: days,
        bucket: bucket.label,
        openAmount: amount.toString(),
        originType: item.originType,
        originNumber: item.originNumber,
      });
    }
    return { asOf: asOf.toISOString(), buckets, detail };
  }

  app.get("/aging/customers", { preHandler: [app.requirePermission("accounting.ledger.view")] }, async (req) => {
    const q = agingQuery.parse(req.query);
    return aging(req.user!.tenantId, "customers", q.asOf ?? new Date());
  });
  app.get("/aging/suppliers", { preHandler: [app.requirePermission("accounting.ledger.view")] }, async (req) => {
    const q = agingQuery.parse(req.query);
    return aging(req.user!.tenantId, "suppliers", q.asOf ?? new Date());
  });
  app.get("/aging/technicians", { preHandler: [app.requirePermission("accounting.ledger.view")] }, async (req) => {
    const q = agingQuery.parse(req.query);
    return aging(req.user!.tenantId, "technicians", q.asOf ?? new Date());
  });

  // ---------------- Control-account reconciliation ----------------
  // Invariants (docs/ACCOUNTING_RULES.md §8):
  //  * AR control 1200 balance = Σ customer open items (PART 05: both 0)
  //  * AP control 2110 balance = Σ supplier open items (PART 05: both 0)
  //  * Technician payable 2120 balance = Σ technician open items
  //    (incentives) - posted deductions not yet applied at settlement
  //  * Clearing 1150 balance = collected technician fees - remittances
  //    (returned by the dedicated /clearing endpoint)
  app.get("/reconciliation", { preHandler: [app.requirePermission("accounting.ledger.view")] }, async (req) => {
    const tenantId = req.user!.tenantId;
    const controls = ["1200", "2110", "2120"];
    const result: Record<string, unknown>[] = [];
    for (const code of controls) {
      const account = await app.prisma.account.findFirst({ where: { tenantId, code } });
      if (!account) continue;
      const rows = await app.prisma.journalLine.aggregate({
        where: { tenantId, accountId: account.id, entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null } },
        _sum: { baseDebit: true, baseCredit: true },
      });
      const controlBalance = new D(rows._sum.baseDebit ?? 0).minus(new D(rows._sum.baseCredit ?? 0));
      let subledger = new D(0);
      let subledgerLabel = "";
      if (code === "1200") {
        const agg = await app.prisma.customerOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } });
        subledger = new D(agg._sum.openAmount ?? 0);
        subledgerLabel = "customer open items";
      } else if (code === "2110") {
        const agg = await app.prisma.supplierOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } });
        subledger = new D(agg._sum.openAmount ?? 0);
        subledgerLabel = "supplier open items";
      } else {
        const agg = await app.prisma.technicianOpenItem.aggregate({ where: { tenantId, status: "OPEN" }, _sum: { openAmount: true } });
        subledger = new D(agg._sum.openAmount ?? 0);
        // deductions posted to 2120 (debits) that are not yet applied at
        // settlement reduce the payable - see docs/LEDGERS_AND_AGING.md
        const deductionRows = await app.prisma.journalLine.aggregate({
          where: {
            tenantId,
            accountId: account.id,
            debit: { gt: 0 },
            entry: { status: { in: ["POSTED", "REVERSED"] }, deletedAt: null, sourceType: "TECHNICIAN_REWARD" },
          },
          _sum: { baseDebit: true },
        });
        const deductions = new D(deductionRows._sum.baseDebit ?? 0);
        const expected = subledger.minus(deductions).negated(); // payable = CREDIT balance
        result.push({
          account: `${code} ${account.nameEn}`,
          controlBalance: controlBalance.toString(),
          openItems: subledger.toString(),
          unappliedDeductions: deductions.toString(),
          subledgerFormula: "open items - unapplied deductions (credit balance)",
          subledger: expected.toString(),
          reconciled: controlBalance.equals(expected),
        });
        continue;
      }
      result.push({
        account: `${code} ${account.nameEn}`,
        controlBalance: controlBalance.toString(),
        subledger: subledger.toString(),
        subledgerLabel,
        reconciled: controlBalance.equals(subledger),
      });
    }
    return { controls: result };
  });
}
