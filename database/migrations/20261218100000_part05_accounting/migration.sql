-- ============================================================
-- PART 05 - Accounting Engine (v0.5.0)
--
-- New tables: Account, FiscalYear, FiscalPeriod, JournalEntry,
-- JournalLine, PostingRule, ExchangeRate, CostCenter,
-- CostCenterLink, AccountingEvent, CashBankAccount,
-- TechnicianCashRemittance (+fee links), AR/AP/Technician open items.
-- Additive columns: InspectionFee.journalEntryId,
-- TechnicianReward.journalEntryId (unique).
--
-- Defence in depth (PART 05 §5/§9):
--  * CHECK: a POSTED entry is balanced in tx AND base currency
--  * CHECK: line amounts are non-negative, debit XOR credit > 0
--  * TRIGGER: POSTED/REVERSED entries + their lines are immutable
--    (only sanctioned change: status POSTED -> REVERSED, no other
--    column change; status/updatedAt/updatedBy are exempt)
--  * TRIGGER: journal lines may only hit ACTIVE, postable accounts
--  * TRIGGER: account code/type/parent immutable once used
--  * TRIGGER: fiscal periods (and years) of a tenant never overlap
--  * UNIQUE (tenantId, idempotencyKey) - duplicate posting impossible
-- ============================================================

-- ------------------------- Enums -----------------------------

CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE');
CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE "NormalSide" AS ENUM ('DEBIT', 'CREDIT');
CREATE TYPE "FiscalYearStatus" AS ENUM ('OPEN', 'CLOSED');
CREATE TYPE "PeriodStatus" AS ENUM ('OPEN', 'SOFT_CLOSED', 'LOCKED');
CREATE TYPE "JournalEntryStatus" AS ENUM ('DRAFT', 'POSTED', 'REVERSED');
CREATE TYPE "JournalSourceType" AS ENUM ('INSPECTION_FEE_COLLECTION', 'INSPECTION_FEE_WAIVER_REVERSAL', 'INSPECTION_FEE_CANCEL_REVERSAL', 'TECHNICIAN_REWARD', 'TECHNICIAN_CASH_REMITTANCE', 'MANUAL', 'OPENING_BALANCE', 'INVOICE', 'RECEIPT', 'PAYMENT', 'SUPPLIER_BILL', 'EXPENSE');
CREATE TYPE "PostingRuleStatus" AS ENUM ('ACTIVE', 'DISABLED', 'PENDING_POLICY');
CREATE TYPE "CostCenterType" AS ENUM ('SERVICE_CATEGORY', 'COMPOUND', 'OTHER');
CREATE TYPE "AccountingEventStatus" AS ENUM ('PENDING', 'POSTED', 'SKIPPED_BY_RULE', 'PENDING_POLICY', 'FAILED');
CREATE TYPE "CashAccountKind" AS ENUM ('CASH', 'BANK');
CREATE TYPE "RemittanceMethod" AS ENUM ('CASH', 'BANK_TRANSFER');
CREATE TYPE "RemittanceStatus" AS ENUM ('DRAFT', 'RECEIVED', 'CANCELLED');
CREATE TYPE "OpenItemStatus" AS ENUM ('OPEN', 'SETTLED', 'CANCELLED');

-- ------------------------- Chart of accounts -----------------------------

CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "type" "AccountType" NOT NULL,
    "parentId" TEXT,
    "isPostable" BOOLEAN NOT NULL DEFAULT true,
    "isControl" BOOLEAN NOT NULL DEFAULT false,
    "normalSide" "NormalSide" NOT NULL,
    "isCash" BOOLEAN NOT NULL DEFAULT false,
    "isBank" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT,
    "allowManualPosting" BOOLEAN NOT NULL DEFAULT true,
    "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "description" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Account_tenantId_code_key" ON "Account"("tenantId", "code");
CREATE INDEX "Account_tenantId_type_idx" ON "Account"("tenantId", "type");
CREATE INDEX "Account_tenantId_status_idx" ON "Account"("tenantId", "status");
CREATE INDEX "Account_parentId_idx" ON "Account"("parentId");

ALTER TABLE "Account" ADD CONSTRAINT "Account_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Account" ADD CONSTRAINT "Account_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Fiscal periods -----------------------------

CREATE TABLE "FiscalYear" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "FiscalYearStatus" NOT NULL DEFAULT 'OPEN',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FiscalYear_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FiscalYear_dates_check" CHECK ("startDate" < "endDate")
);

CREATE UNIQUE INDEX "FiscalYear_tenantId_label_key" ON "FiscalYear"("tenantId", "label");
CREATE INDEX "FiscalYear_tenantId_startDate_idx" ON "FiscalYear"("tenantId", "startDate");

ALTER TABLE "FiscalYear" ADD CONSTRAINT "FiscalYear_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "FiscalPeriod" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "yearId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "status" "PeriodStatus" NOT NULL DEFAULT 'OPEN',
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lockReason" TEXT,
    "reopenCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FiscalPeriod_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "FiscalPeriod_dates_check" CHECK ("startDate" < "endDate")
);

CREATE UNIQUE INDEX "FiscalPeriod_yearId_sequence_key" ON "FiscalPeriod"("yearId", "sequence");
CREATE INDEX "FiscalPeriod_tenantId_startDate_endDate_idx" ON "FiscalPeriod"("tenantId", "startDate", "endDate");
CREATE INDEX "FiscalPeriod_tenantId_status_idx" ON "FiscalPeriod"("tenantId", "status");

ALTER TABLE "FiscalPeriod" ADD CONSTRAINT "FiscalPeriod_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FiscalPeriod" ADD CONSTRAINT "FiscalPeriod_yearId_fkey" FOREIGN KEY ("yearId") REFERENCES "FiscalYear"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Journal entries -----------------------------

CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entryNumber" TEXT NOT NULL,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "periodId" TEXT NOT NULL,
    "status" "JournalEntryStatus" NOT NULL DEFAULT 'DRAFT',
    "sourceType" "JournalSourceType" NOT NULL,
    "sourceId" TEXT,
    "sourceNumber" TEXT,
    "idempotencyKey" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "exchangeRate" DECIMAL(18,8) NOT NULL DEFAULT 1,
    "totalDebit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "totalCredit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "baseTotalDebit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "baseTotalCredit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reversalOfId" TEXT,
    "reversalReason" TEXT,
    "overrideReason" TEXT,
    "postedBy" TEXT,
    "postedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "JournalEntry_totals_nonneg" CHECK ("totalDebit" >= 0 AND "totalCredit" >= 0 AND "baseTotalDebit" >= 0 AND "baseTotalCredit" >= 0),
    CONSTRAINT "JournalEntry_posted_balanced" CHECK (
        "status" <> 'POSTED'
        OR ("totalDebit" = "totalCredit" AND "baseTotalDebit" = "baseTotalCredit")
    )
);

CREATE UNIQUE INDEX "JournalEntry_tenantId_entryNumber_key" ON "JournalEntry"("tenantId", "entryNumber");
CREATE UNIQUE INDEX "JournalEntry_tenantId_idempotencyKey_key" ON "JournalEntry"("tenantId", "idempotencyKey");
CREATE INDEX "JournalEntry_tenantId_entryDate_idx" ON "JournalEntry"("tenantId", "entryDate");
CREATE INDEX "JournalEntry_tenantId_periodId_status_idx" ON "JournalEntry"("tenantId", "periodId", "status");
CREATE INDEX "JournalEntry_tenantId_sourceType_sourceId_idx" ON "JournalEntry"("tenantId", "sourceType", "sourceId");
CREATE INDEX "JournalEntry_reversalOfId_idx" ON "JournalEntry"("reversalOfId");

ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "FiscalPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalEntry" ADD CONSTRAINT "JournalEntry_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "JournalLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "debit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "fxRate" DECIMAL(18,8) NOT NULL DEFAULT 1,
    "baseDebit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "baseCredit" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "description" TEXT,
    "costCenterId" TEXT,
    "customerId" TEXT,
    "technicianId" TEXT,
    "supplierId" TEXT,
    "propertyId" TEXT,
    "serviceCategoryId" TEXT,
    "quotationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "JournalLine_amounts_check" CHECK (
        "debit" >= 0 AND "credit" >= 0
        AND (("debit" > 0 AND "credit" = 0) OR ("credit" > 0 AND "debit" = 0))
        AND "baseDebit" >= 0 AND "baseCredit" >= 0
    )
);

CREATE UNIQUE INDEX "JournalLine_entryId_lineNo_key" ON "JournalLine"("entryId", "lineNo");
CREATE INDEX "JournalLine_tenantId_accountId_idx" ON "JournalLine"("tenantId", "accountId");
CREATE INDEX "JournalLine_costCenterId_idx" ON "JournalLine"("costCenterId");
CREATE INDEX "JournalLine_entryId_idx" ON "JournalLine"("entryId");

ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_serviceCategoryId_fkey" FOREIGN KEY ("serviceCategoryId") REFERENCES "ServiceCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------- Posting rules / FX / cost centers -----------------------------

CREATE TABLE "PostingRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" "PostingRuleStatus" NOT NULL DEFAULT 'ACTIVE',
    "template" JSONB NOT NULL,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PostingRule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PostingRule_tenantId_code_key" ON "PostingRule"("tenantId", "code");
CREATE INDEX "PostingRule_tenantId_eventType_idx" ON "PostingRule"("tenantId", "eventType");

ALTER TABLE "PostingRule" ADD CONSTRAINT "PostingRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "ExchangeRate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExchangeRate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExchangeRate_rate_positive" CHECK ("rate" > 0)
);

CREATE UNIQUE INDEX "ExchangeRate_tenantId_currency_date_key" ON "ExchangeRate"("tenantId", "currency", "date");

ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CostCenter" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "type" "CostCenterType" NOT NULL,
    "parentId" TEXT,
    "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CostCenter_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CostCenter_tenantId_code_key" ON "CostCenter"("tenantId", "code");
CREATE INDEX "CostCenter_tenantId_type_idx" ON "CostCenter"("tenantId", "type");

ALTER TABLE "CostCenter" ADD CONSTRAINT "CostCenter_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostCenter" ADD CONSTRAINT "CostCenter_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CostCenterLink" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "costCenterId" TEXT NOT NULL,
    "serviceCategoryId" TEXT,
    "propertyId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CostCenterLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CostCenterLink_tenantId_serviceCategoryId_key" ON "CostCenterLink"("tenantId", "serviceCategoryId");
CREATE INDEX "CostCenterLink_costCenterId_idx" ON "CostCenterLink"("costCenterId");
CREATE INDEX "CostCenterLink_propertyId_idx" ON "CostCenterLink"("propertyId");

ALTER TABLE "CostCenterLink" ADD CONSTRAINT "CostCenterLink_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CostCenterLink" ADD CONSTRAINT "CostCenterLink_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CostCenter exists now: the deferred journal-line dimension FK
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_costCenterId_fkey" FOREIGN KEY ("costCenterId") REFERENCES "CostCenter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ------------------------- Accounting events (outbox) -----------------------------

CREATE TABLE "AccountingEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "sourceNumber" TEXT,
    "payload" JSONB,
    "status" "AccountingEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "journalEntryId" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AccountingEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccountingEvent_tenantId_eventType_sourceId_key" ON "AccountingEvent"("tenantId", "eventType", "sourceId");
CREATE INDEX "AccountingEvent_tenantId_status_createdAt_idx" ON "AccountingEvent"("tenantId", "status", "createdAt");

ALTER TABLE "AccountingEvent" ADD CONSTRAINT "AccountingEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountingEvent" ADD CONSTRAINT "AccountingEvent_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Cash / bank accounts -----------------------------

CREATE TABLE "CashBankAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "kind" "CashAccountKind" NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameAr" TEXT,
    "accountId" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "openingBalance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CashBankAccount_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CashBankAccount_tenantId_code_key" ON "CashBankAccount"("tenantId", "code");
CREATE INDEX "CashBankAccount_tenantId_kind_idx" ON "CashBankAccount"("tenantId", "kind");

ALTER TABLE "CashBankAccount" ADD CONSTRAINT "CashBankAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CashBankAccount" ADD CONSTRAINT "CashBankAccount_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Technician cash remittances -----------------------------

CREATE TABLE "TechnicianCashRemittance" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "remittanceNumber" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "method" "RemittanceMethod" NOT NULL,
    "reference" TEXT,
    "receivedBy" TEXT,
    "receivedAt" TIMESTAMP(3),
    "status" "RemittanceStatus" NOT NULL DEFAULT 'DRAFT',
    "journalEntryId" TEXT,
    "notes" TEXT,
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TechnicianCashRemittance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TechnicianCashRemittance_amount_positive" CHECK ("amount" > 0)
);

CREATE UNIQUE INDEX "TechnicianCashRemittance_tenantId_remittanceNumber_key" ON "TechnicianCashRemittance"("tenantId", "remittanceNumber");
CREATE UNIQUE INDEX "TechnicianCashRemittance_journalEntryId_key" ON "TechnicianCashRemittance"("journalEntryId");
CREATE INDEX "TechnicianCashRemittance_tenantId_technicianId_status_idx" ON "TechnicianCashRemittance"("tenantId", "technicianId", "status");

ALTER TABLE "TechnicianCashRemittance" ADD CONSTRAINT "TechnicianCashRemittance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TechnicianCashRemittance" ADD CONSTRAINT "TechnicianCashRemittance_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TechnicianCashRemittance" ADD CONSTRAINT "TechnicianCashRemittance_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "TechnicianCashRemittanceFee" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "remittanceId" TEXT NOT NULL,
    "feeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TechnicianCashRemittanceFee_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TechnicianCashRemittanceFee_remittanceId_feeId_key" ON "TechnicianCashRemittanceFee"("remittanceId", "feeId");
CREATE INDEX "TechnicianCashRemittanceFee_feeId_idx" ON "TechnicianCashRemittanceFee"("feeId");

ALTER TABLE "TechnicianCashRemittanceFee" ADD CONSTRAINT "TechnicianCashRemittanceFee_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TechnicianCashRemittanceFee" ADD CONSTRAINT "TechnicianCashRemittanceFee_remittanceId_fkey" FOREIGN KEY ("remittanceId") REFERENCES "TechnicianCashRemittance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TechnicianCashRemittanceFee" ADD CONSTRAINT "TechnicianCashRemittanceFee_feeId_fkey" FOREIGN KEY ("feeId") REFERENCES "InspectionFee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Open items (AR / AP / technician) -----------------------------

CREATE TABLE "CustomerOpenItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "originType" TEXT NOT NULL,
    "originId" TEXT NOT NULL,
    "originNumber" TEXT,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "originalAmount" DECIMAL(14,2) NOT NULL,
    "openAmount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" "OpenItemStatus" NOT NULL DEFAULT 'OPEN',
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerOpenItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerOpenItem_amounts_check" CHECK ("originalAmount" >= 0 AND "openAmount" >= 0 AND "openAmount" <= "originalAmount")
);

CREATE UNIQUE INDEX "CustomerOpenItem_tenantId_originType_originId_key" ON "CustomerOpenItem"("tenantId", "originType", "originId");
CREATE INDEX "CustomerOpenItem_tenantId_customerId_status_idx" ON "CustomerOpenItem"("tenantId", "customerId", "status");
CREATE INDEX "CustomerOpenItem_tenantId_dueDate_idx" ON "CustomerOpenItem"("tenantId", "dueDate");

ALTER TABLE "CustomerOpenItem" ADD CONSTRAINT "CustomerOpenItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerOpenItem" ADD CONSTRAINT "CustomerOpenItem_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "SupplierOpenItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "originType" TEXT NOT NULL,
    "originId" TEXT NOT NULL,
    "originNumber" TEXT,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "originalAmount" DECIMAL(14,2) NOT NULL,
    "openAmount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" "OpenItemStatus" NOT NULL DEFAULT 'OPEN',
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupplierOpenItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SupplierOpenItem_amounts_check" CHECK ("originalAmount" >= 0 AND "openAmount" >= 0 AND "openAmount" <= "originalAmount")
);

CREATE UNIQUE INDEX "SupplierOpenItem_tenantId_originType_originId_key" ON "SupplierOpenItem"("tenantId", "originType", "originId");
CREATE INDEX "SupplierOpenItem_tenantId_supplierId_status_idx" ON "SupplierOpenItem"("tenantId", "supplierId", "status");
CREATE INDEX "SupplierOpenItem_tenantId_dueDate_idx" ON "SupplierOpenItem"("tenantId", "dueDate");

ALTER TABLE "SupplierOpenItem" ADD CONSTRAINT "SupplierOpenItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SupplierOpenItem" ADD CONSTRAINT "SupplierOpenItem_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "TechnicianOpenItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "originType" TEXT NOT NULL,
    "originId" TEXT NOT NULL,
    "originNumber" TEXT,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "originalAmount" DECIMAL(14,2) NOT NULL,
    "openAmount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EGP',
    "status" "OpenItemStatus" NOT NULL DEFAULT 'OPEN',
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TechnicianOpenItem_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TechnicianOpenItem_amounts_check" CHECK ("originalAmount" >= 0 AND "openAmount" >= 0 AND "openAmount" <= "originalAmount")
);

CREATE UNIQUE INDEX "TechnicianOpenItem_tenantId_originType_originId_key" ON "TechnicianOpenItem"("tenantId", "originType", "originId");
CREATE INDEX "TechnicianOpenItem_tenantId_technicianId_status_idx" ON "TechnicianOpenItem"("tenantId", "technicianId", "status");
CREATE INDEX "TechnicianOpenItem_tenantId_dueDate_idx" ON "TechnicianOpenItem"("tenantId", "dueDate");

ALTER TABLE "TechnicianOpenItem" ADD CONSTRAINT "TechnicianOpenItem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TechnicianOpenItem" ADD CONSTRAINT "TechnicianOpenItem_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "Technician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Additive columns on existing tables -----------------------------

ALTER TABLE "InspectionFee" ADD COLUMN "journalEntryId" TEXT;
CREATE INDEX "InspectionFee_journalEntryId_idx" ON "InspectionFee"("journalEntryId");
ALTER TABLE "InspectionFee" ADD CONSTRAINT "InspectionFee_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TechnicianReward" ADD COLUMN "journalEntryId" TEXT;
CREATE UNIQUE INDEX "TechnicianReward_journalEntryId_key" ON "TechnicianReward"("journalEntryId");
ALTER TABLE "TechnicianReward" ADD CONSTRAINT "TechnicianReward_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ------------------------- Behavioural triggers -----------------------------

-- POSTED/REVERSED journal entries are immutable. The ONLY sanctioned
-- change is status POSTED -> REVERSED (performed by the reversal
-- routine; status/updatedAt/updatedBy are exempt). Every other
-- UPDATE and every DELETE of a posted/reversed entry is rejected.
CREATE OR REPLACE FUNCTION "journal_entry_immutable"() RETURNS trigger AS $$
BEGIN
    IF OLD."status" IN ('POSTED', 'REVERSED') THEN
        IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'posted journal entries are immutable - delete rejected (%)', OLD."entryNumber";
        END IF;
        IF OLD."status" = 'REVERSED' THEN
            RAISE EXCEPTION 'reversed journal entries are immutable (%)', OLD."entryNumber";
        END IF;
        IF NEW."status" <> 'REVERSED' THEN
            RAISE EXCEPTION 'posted journal entry % may only be marked REVERSED, never modified', OLD."entryNumber";
        END IF;
        IF ROW(
            NEW."entryNumber", NEW."entryDate", NEW."periodId", NEW."sourceType", NEW."sourceId", NEW."sourceNumber",
            NEW."idempotencyKey", NEW."description", NEW."currency", NEW."exchangeRate",
            NEW."totalDebit", NEW."totalCredit", NEW."baseTotalDebit", NEW."baseTotalCredit",
            NEW."reversalOfId", NEW."reversalReason", NEW."overrideReason",
            NEW."postedBy", NEW."postedAt", NEW."createdBy", NEW."createdAt", NEW."deletedAt"
        ) IS DISTINCT FROM ROW(
            OLD."entryNumber", OLD."entryDate", OLD."periodId", OLD."sourceType", OLD."sourceId", OLD."sourceNumber",
            OLD."idempotencyKey", OLD."description", OLD."currency", OLD."exchangeRate",
            OLD."totalDebit", OLD."totalCredit", OLD."baseTotalDebit", OLD."baseTotalCredit",
            OLD."reversalOfId", OLD."reversalReason", OLD."overrideReason",
            OLD."postedBy", OLD."postedAt", OLD."createdBy", OLD."createdAt", OLD."deletedAt"
        ) THEN
            RAISE EXCEPTION 'posted journal entry % is immutable - only the status transition POSTED->REVERSED is allowed', OLD."entryNumber";
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "JournalEntry_immutable" BEFORE UPDATE OR DELETE ON "JournalEntry"
FOR EACH ROW EXECUTE FUNCTION "journal_entry_immutable"();

-- Journal lines of a non-DRAFT entry can never be updated or deleted.
CREATE OR REPLACE FUNCTION "journal_line_guard"() RETURNS trigger AS $$
DECLARE
    parent_status TEXT;
    the_entry_id TEXT;
BEGIN
    the_entry_id := CASE WHEN TG_OP = 'UPDATE' THEN NEW."entryId" ELSE OLD."entryId" END;
    SELECT "status"::text INTO parent_status FROM "JournalEntry" WHERE "id" = the_entry_id;
    IF parent_status IS NULL THEN
        RAISE EXCEPTION 'journal entry not found for line';
    END IF;
    IF parent_status <> 'DRAFT' THEN
        RAISE EXCEPTION 'journal lines of a % journal entry are immutable', parent_status;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "JournalLine_guard" BEFORE UPDATE OR DELETE ON "JournalLine"
FOR EACH ROW EXECUTE FUNCTION "journal_line_guard"();

-- A journal line may only reference an ACTIVE, postable account of the
-- same tenant (parent/non-postable accounts are rejected).
CREATE OR REPLACE FUNCTION "journal_line_account_check"() RETURNS trigger AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "Account" a
        WHERE a."id" = NEW."accountId" AND a."tenantId" = NEW."tenantId"
          AND a."isPostable" = true AND a."status" = 'ACTIVE'
    ) THEN
        RAISE EXCEPTION 'journal line account must be an ACTIVE, postable account of the same tenant';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "JournalLine_account_check" BEFORE INSERT ON "JournalLine"
FOR EACH ROW EXECUTE FUNCTION "journal_line_account_check"();

-- Account code/type/parent are immutable once the account has journal history.
CREATE OR REPLACE FUNCTION "account_change_guard"() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "JournalLine" l WHERE l."accountId" = OLD."id") THEN
        IF OLD."code" <> NEW."code" THEN
            RAISE EXCEPTION 'account code % is immutable once the account has journal history', OLD."code";
        END IF;
        IF OLD."type" <> NEW."type" OR OLD."parentId" IS DISTINCT FROM NEW."parentId" THEN
            RAISE EXCEPTION 'account type/parent are immutable once the account has journal history (account %)', OLD."code";
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Account_change_guard" BEFORE UPDATE ON "Account"
FOR EACH ROW EXECUTE FUNCTION "account_change_guard"();

-- Fiscal periods of one tenant never overlap (half-open ranges).
CREATE OR REPLACE FUNCTION "period_no_overlap"() RETURNS trigger AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "FiscalPeriod" p
        WHERE p."tenantId" = NEW."tenantId" AND p."id" <> NEW."id"
          AND NOT (NEW."endDate" <= p."startDate" OR NEW."startDate" >= p."endDate")
    ) THEN
        RAISE EXCEPTION 'fiscal periods of a tenant must not overlap';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "FiscalPeriod_no_overlap" BEFORE INSERT OR UPDATE ON "FiscalPeriod"
FOR EACH ROW EXECUTE FUNCTION "period_no_overlap"();

-- Fiscal years of one tenant never overlap (half-open ranges).
CREATE OR REPLACE FUNCTION "year_no_overlap"() RETURNS trigger AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "FiscalYear" y
        WHERE y."tenantId" = NEW."tenantId" AND y."id" <> NEW."id"
          AND NOT (NEW."endDate" <= y."startDate" OR NEW."startDate" >= y."endDate")
    ) THEN
        RAISE EXCEPTION 'fiscal years of a tenant must not overlap';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "FiscalYear_no_overlap" BEFORE INSERT OR UPDATE ON "FiscalYear"
FOR EACH ROW EXECUTE FUNCTION "year_no_overlap"();
