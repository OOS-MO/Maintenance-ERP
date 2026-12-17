# ERD — OOS Maintenance ERP (PART 01 + PART 02)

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
