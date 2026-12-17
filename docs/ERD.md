# ERD — OOS Maintenance ERP

_PART 01 (Foundation) + Part 02 (Master Data) + PART 04 (commercial) +
PART 05 (accounting) additions. PART 03 operational tables are documented in
DATABASE_SCHEMA.md / DATABASE_CHANGES.md._

```mermaid
erDiagram
    TENANT ||--o{ USER : "has"
    TENANT ||--o{ ROLE : "has"
    TENANT ||--o{ SETTING : "has"
    TENANT ||--o{ DOCUMENT_SEQUENCE : "has"
    TENANT ||--o{ STORED_FILE : "has"
    TENANT ||--o{ AUDIT_LOG : "has"

    USER ||--o{ USER_ROLE : ""
    ROLE ||--o{ USER_ROLE : ""
    ROLE ||--o{ ROLE_PERMISSION : ""
    PERMISSION ||--o{ ROLE_PERMISSION : ""
    USER ||--o{ SESSION : "opens"
    USER ||--o{ AUDIT_LOG : "acts (author)"

    TENANT {
        string id PK
        string name
        string slug UK
        boolean isDefault
    }
    USER {
        string id PK
        string tenantId FK
        string email
        string passwordHash
        string fullName
        string phone
        boolean isActive
        boolean mustChangePassword
        int failedLoginCount
        datetime lockedUntil
        datetime lastLoginAt
        string createdBy
        string updatedBy
        datetime deletedAt
    }
    ROLE {
        string id PK
        string tenantId FK
        string code
        string name
        string description
        boolean isSystem
        datetime deletedAt
    }
    PERMISSION {
        string id PK
        string code UK
        string module
        string description
    }
    USER_ROLE {
        string userId PK_FK
        string roleId PK_FK
    }
    ROLE_PERMISSION {
        string roleId PK_FK
        string permissionId PK_FK
    }
    SESSION {
        string id PK
        string userId FK
        string refreshHash UK
        datetime expiresAt
        datetime revokedAt
        string ip
        string userAgent
        datetime lastUsedAt
    }
    SETTING {
        string id PK
        string tenantId FK
        string module
        string key
        json value
        string updatedBy
    }
    AUDIT_LOG {
        string id PK
        string tenantId FK
        string userId FK "nullable"
        string module
        string action
        string entityType
        string entityId
        json before
        json after
        string ip
        string userAgent
        datetime createdAt
    }
    DOCUMENT_SEQUENCE {
        string id PK
        string tenantId FK
        string docType
        string prefix
        int nextNumber
        int padding
        enum resetPolicy
        string lastResetPeriod
    }
    STORED_FILE {
        string id PK
        string tenantId FK
        string originalName
        string storageKey UK
        string url
        string mimeType
        int sizeBytes
        string uploadedBy
    }
```

## PART 02 — Master data

```mermaid
erDiagram
    TENANT ||--o{ CUSTOMER : "has"
    TENANT ||--o{ PROPERTY : "has"
    TENANT ||--o{ TECHNICIAN : "has"
    TENANT ||--o{ SKILL : "has"
    TENANT ||--o{ SERVICE_AREA : "has"
    TENANT ||--o{ SUPPLIER : "has"
    TENANT ||--o{ SERVICE_CATEGORY : "has"
    TENANT ||--o{ SERVICE : "has"
    TENANT ||--o{ ITEM_CATEGORY : "has"
    TENANT ||--o{ UNIT_OF_MEASUREMENT : "has"
    TENANT ||--o{ WAREHOUSE : "has"
    TENANT ||--o{ INVENTORY_ITEM : "has"
    TENANT ||--o{ ATTACHMENT : "has"
    STORED_FILE ||--o{ ATTACHMENT : "linked by"

    CUSTOMER ||--o{ PROPERTY : "owns / manages"
    SKILL ||--o{ TECHNICIAN : "specialization of"
    SKILL ||--o{ TECHNICIAN_SKILL : ""
    SKILL ||--o{ SERVICE_SKILL : ""
    TECHNICIAN ||--o{ TECHNICIAN_SKILL : ""
    TECHNICIAN ||--o{ TECHNICIAN_SERVICE_AREA : ""
    SERVICE_AREA ||--o{ TECHNICIAN_SERVICE_AREA : ""
    TECHNICIAN ||--o{ TECHNICIAN_AGREEMENT : "signs"
    TECHNICIAN ||--o{ TECHNICIAN_LEAVE : "takes"
    TECHNICIAN ||--o{ TECHNICIAN_REWARD : "receives"
    SERVICE_CATEGORY ||--o{ SERVICE : "groups"
    SERVICE ||--o{ SERVICE_SKILL : "requires"
    ITEM_CATEGORY ||--o{ INVENTORY_ITEM : "groups"
    UNIT_OF_MEASUREMENT ||--o{ INVENTORY_ITEM : "measures"
    SUPPLIER ||--o{ SUPPLIER_CONTACT : "has"
    SUPPLIER ||--o{ INVENTORY_ITEM : "preferred for"

    CUSTOMER {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        enum customerType
        string firstName
        string lastName
        string companyName
        string nameAr
        string nameEn
        string primaryPhone
        string primaryPhoneNormalized
        string externalWhatsappId
        string externalFacebookId
        enum status
    }
    PROPERTY {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        string customerId FK
        string name
        enum propertyType
        string compound
        string zone
        string building
        string unitNumber
        float latitude
        float longitude
        enum status
    }
    TECHNICIAN {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        string fullName
        string mobile
        enum technicianType
        string specializationId FK
        datetime joiningDate
        enum status
        json workSchedule
    }
    TECHNICIAN_LEAVE {
        string id PK
        string technicianId FK
        datetime startDate
        datetime endDate
        enum leaveType
        enum status
        string approvedBy
        datetime approvalDate
    }
    TECHNICIAN_REWARD {
        string id PK
        string technicianId FK
        enum recordType
        decimal amount
        string currency
        enum direction
        string relatedWorkOrderRef
        enum approvalStatus
        string approvedBy
        datetime approvalDate
    }
    SUPPLIER {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        string name
        string taxRegistrationNumber
        enum supplierType
        string paymentTerms
        enum status
    }
    SERVICE {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        string categoryId FK
        string nameEn
        string nameAr
        int estimatedDurationMinutes
        enum status
    }
    INVENTORY_ITEM {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        string categoryId FK
        string uomId FK
        string preferredSupplierId FK
        enum itemType
        decimal minStockLevel
        decimal reorderLevel
        enum status
    }
    WAREHOUSE {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        string nameEn
        boolean isMain
        boolean isActive
    }
    ATTACHMENT {
        string id PK
        string tenantId FK
        enum entityType
        string entityId
        string fileId FK
        string uploadedBy
    }
```

Notes:
- `ATTACHMENT.entityType` ∈ CUSTOMER | PROPERTY | TECHNICIAN — a polymorphic
  link (service-layer validation, see DATABASE_SCHEMA.md).
- Join tables (`TECHNICIAN_SKILL`, `TECHNICIAN_SERVICE_AREA`, `SERVICE_SKILL`,
  `SUPPLIER_CONTACT`) are PK-pair/cascaded rows and omitted from the attribute
  blocks above for readability.
- Full column-level documentation lives in `DATABASE_SCHEMA.md`; the Prisma
  schema is the source of truth.

---

# PART 04 additions — commercial layer

```mermaid
erDiagram
    SERVICE ||--o{ SERVICE_PRICE : "priced by (immutable periods)"
    TENANT ||--o{ PRICING_RULE : "has"
    TENANT ||--o{ INSPECTION_FEE : "has"
    TENANT ||--o{ QUOTATION : "has"
    SERVICE_REQUEST ||--o{ INSPECTION_FEE : "may carry one active"
    INSPECTION ||--o{ INSPECTION_FEE : "may produce"
    WORK_ORDER ||--o{ INSPECTION_FEE : "INSPECTION-type only"
    CUSTOMER ||--o{ QUOTATION : "receives"
    PROPERTY ||--o{ QUOTATION : "for"
    SERVICE_REQUEST |o--o{ QUOTATION : "optional link"
    INSPECTION_FEE |o--o| QUOTATION : "deducted in (unique)"
    QUOTATION ||--o{ QUOTATION_LINE : "has"
    QUOTATION ||--o{ QUOTATION_EVENT : "has"
    QUOTATION |o--o{ QUOTATION : "supersedes (rev n+1)"
    QUOTATION |o--o| WORK_ORDER : "converted to / linked"

    SERVICE_PRICE {
        string id PK
        string serviceId FK
        enum priceType
        decimal minPrice
        decimal maxPrice
        decimal fixedPrice
        int warrantyDays
        datetime effectiveFrom
        datetime effectiveTo
        enum status
    }
    PRICING_RULE {
        string id PK
        string code UK
        enum type
        json condition
        enum adjustmentType
        decimal value
        enum appliesTo
        enum stacking
        decimal capPercent
        enum status
        datetime effectiveFrom
        datetime effectiveTo
    }
    INSPECTION_FEE {
        string id PK
        string feeNumber UK
        string serviceRequestId FK
        string inspectionId FK
        string workOrderId FK
        string customerId FK
        string propertyId FK
        decimal amount
        enum status
        enum collectedBy
        string deductedInQuotationId FK
    }
    QUOTATION {
        string id PK
        string quotationNumber UK
        int revision
        string supersedesId FK
        string serviceRequestId FK
        string inspectionFeeId FK
        string customerId FK
        string propertyId FK
        string categoryId FK
        string workOrderId FK
        enum priority
        enum status
        datetime validUntil
        enum decisionChannel
        decimal subtotal
        decimal surchargeTotal
        decimal partsTotal
        decimal inspectionFeeTotal
        decimal discountTotal
        decimal taxTotal
        decimal grandTotal
    }
    QUOTATION_LINE {
        string id PK
        string quotationId FK
        enum lineType
        string serviceId FK
        string inspectionFeeId FK
        decimal quantity
        decimal unitPrice
        decimal internalCost
        json priceSnapshot
    }
    QUOTATION_EVENT {
        string id PK
        string quotationId FK
        string type
        string userId
    }
```

Notes:
- `SERVICE_PRICE` — partial unique index: exactly one ACTIVE row per
  service; edits close the old cycle and insert a successor.
- `INSPECTION_FEE` — partial unique index: one PENDING/COLLECTED fee per
  `serviceRequestId`; `deductedInQuotationId` unique = one-time deduction.
- `QUOTATION` — `(quotationNumber, revision)` unique; `supersedesId`
  builds the revision chain; totals Decimal(14,2) server-computed.
- `WORK_ORDER` gains `quotationId` (unique), `executedWithoutApproval`,
  `supplementalRequired` (commercial gates, PART 04 §10).
- New sequence: `INF` (inspection fees) alongside the existing QUO/SR/INSP/WO.

---

# PART 05 additions — accounting engine

```mermaid
erDiagram
    TENANT ||--o{ ACCOUNT : "has"
    ACCOUNT |o--o{ ACCOUNT : "parent of (self-hierarchy)"
    TENANT ||--o{ FISCAL_YEAR : "has"
    FISCAL_YEAR ||--o{ FISCAL_PERIOD : "contains (monthly)"
    FISCAL_PERIOD ||--o{ JOURNAL_ENTRY : "posts in"
    JOURNAL_ENTRY ||--o{ JOURNAL_LINE : "has"
    ACCOUNT ||--o{ JOURNAL_LINE : "debited / credited by"
    JOURNAL_ENTRY |o--o{ JOURNAL_ENTRY : "reverses (reversalOf, unique)"
    ACCOUNTING_EVENT ||--o| JOURNAL_ENTRY : "produces (nullable while pending)"
    TENANT ||--o{ ACCOUNTING_EVENT : "has"
    TENANT ||--o{ POSTING_RULE : "has"
    TENANT ||--o{ EXCHANGE_RATE : "has"
    TENANT ||--o{ COST_CENTER : "has"
    COST_CENTER |o--o{ COST_CENTER : "parent of"
    SERVICE_CATEGORY ||--o| COST_CENTER_LINK : "linked by (unique per tenant)"
    COST_CENTER ||--o{ COST_CENTER_LINK : "referenced by"
    COST_CENTER |o--o{ JOURNAL_LINE : "dimension on"
    TENANT ||--o{ CASH_BANK_ACCOUNT : "has"
    ACCOUNT ||--o| CASH_BANK_ACCOUNT : "backed by (1101/1110)"
    TENANT ||--o{ TECHNICIAN_CASH_REMITTANCE : "has"
    TECHNICIAN ||--o{ TECHNICIAN_CASH_REMITTANCE : "remits"
    TECHNICIAN_CASH_REMITTANCE ||--o{ TECHNICIAN_CASH_REMITTANCE_FEE : "settles"
    INSPECTION_FEE ||--o{ TECHNICIAN_CASH_REMITTANCE_FEE : "remitted as"
    JOURNAL_ENTRY ||--o| TECHNICIAN_CASH_REMITTANCE : "posted on receive"
    CUSTOMER ||--o{ CUSTOMER_OPEN_ITEM : "owes"
    SUPPLIER ||--o{ SUPPLIER_OPEN_ITEM : "owed to"
    TECHNICIAN ||--o{ TECHNICIAN_OPEN_ITEM : "payable to (rewards)"
    INSPECTION_FEE |o--o| JOURNAL_ENTRY : "posted collection (unique link)"
    TECHNICIAN_REWARD |o--o| JOURNAL_ENTRY : "posted incentive/deduction (unique link)"

    ACCOUNT {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        enum type
        string parentId FK "self"
        enum status
        boolean isPostable
        boolean isCash
        boolean isBank
        boolean isControl
    }
    FISCAL_YEAR {
        string id PK
        string tenantId FK
        string label UK_per_tenant
        datetime startDate
        datetime endDate
        enum status
    }
    FISCAL_PERIOD {
        string id PK
        string tenantId FK
        string yearId FK
        int sequence
        datetime startDate
        datetime endDate
        enum status "OPEN SOFT_CLOSED LOCKED CLOSED"
        int reopenCount
    }
    JOURNAL_ENTRY {
        string id PK
        string tenantId FK
        string entryNumber UK_per_tenant
        string periodId FK
        datetime entryDate
        enum status "DRAFT POSTED REVERSED"
        enum sourceType
        string sourceId
        string sourceNumber
        string currency
        decimal exchangeRate
        string idempotencyKey UK_per_tenant
        string reversalOfId FK "self, unique"
        decimal totalDebit
        decimal baseTotalDebit
    }
    JOURNAL_LINE {
        string id PK
        string tenantId FK
        string entryId FK
        int lineNo
        string accountId FK
        decimal debit
        decimal credit
        decimal baseDebit
        decimal baseCredit
        string costCenterId FK
        string customerId FK
        string technicianId FK
        string supplierId FK
        string quotationId FK
    }
    ACCOUNTING_EVENT {
        string id PK
        string tenantId FK
        enum eventType
        string sourceId
        enum status "PENDING POSTED PENDING_POLICY FAILED SKIPPED_BY_RULE"
        json payload
        string journalEntryId FK
        string lastError
    }
    POSTING_RULE {
        string id PK
        string tenantId FK
        string code UK_per_tenant
        enum eventType
        enum status "ACTIVE INACTIVE PENDING_POLICY"
        json template
    }
    EXCHANGE_RATE {
        string id PK
        string tenantId FK
        string currency
        datetime date
        decimal rate
    }
    CASH_BANK_ACCOUNT {
        string id PK
        string tenantId FK
        enum kind "CASH BANK"
        string accountId FK
        string name
        string currency
    }
    TECHNICIAN_CASH_REMITTANCE {
        string id PK
        string tenantId FK
        string remittanceNumber UK_per_tenant
        string technicianId FK
        enum method "CASH BANK_TRANSFER"
        decimal amount
        enum status "DRAFT RECEIVED CANCELLED"
        string journalEntryId FK
    }
    TECHNICIAN_CASH_REMITTANCE_FEE {
        string remittanceId PK_FK
        string feeId PK_FK
    }
    CUSTOMER_OPEN_ITEM {
        string id PK
        string tenantId FK
        string customerId FK
        enum originType
        decimal amount
        enum status "OPEN SETTLED"
    }
    TECHNICIAN_OPEN_ITEM {
        string id PK
        string tenantId FK
        string technicianId FK
        enum originType "TECHNICIAN_REWARD"
        decimal amount
        enum status
    }
```

Notes:
- `ACCOUNT` — seeded template codes 1000..5450; control accounts (1150
  Technician Cash Clearing, 1200 AR, 2110 AP-Suppliers, 2120 Technician
  Payable) are excluded from manual journal entry; `code`/`type`/`parent`
  immutable once journal history exists (DB trigger).
- `JOURNAL_ENTRY` — POSTED entries balance in transaction AND base currency
  (CHECK); POSTED/REVERSED rows and their lines are immutable (triggers); the
  sole sanctioned change is the status transition POSTED→REVERSED performed
  by the reversal routine; `(tenantId, idempotencyKey)` unique.
- `ACCOUNTING_EVENT` — unique `(tenantId, eventType, sourceId)`; the row is
  written in the same transaction as the business change (outbox), processed
  after commit; FAILED events are retryable, never silently dropped.
- `TECHNICIAN_CASH_REMITTANCE_FEE` — PK-pair rows (omitted from the attribute
  block); only outstanding, non-remitted fees of the same technician are
  accepted (over-remittance rejected).
- `CUSTOMER_OPEN_ITEM` / `SUPPLIER_OPEN_ITEM` exist with aging endpoints but
  hold no rows in PART 05 (no AR/AP documents until PART 06).
- Full column-level documentation lives in `DATABASE_SCHEMA.md`; the Prisma
  schema is the source of truth.
