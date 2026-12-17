# ACCOUNTING RULES — OOS Maintenance ERP

**Status: reserved for PART 04 (Accounting Engine).**

Per the Master Instructions (§5):

- This document will be authored when the double-entry accounting engine is
  implemented (PART 04), before any accounting code is written.
- Non-negotiables that will govern PART 04:
  - Every posted journal entry satisfies Total Debits = Total Credits.
  - Every accounting transaction links to its source business document.
  - Duplicate journal posting is prevented (idempotency keys per document).
  - Posted entries are immutable; corrections use reversal/adjustment entries.
  - Posting is transactional; accounting periods can be locked.
  - Multi-currency with base currency **EGP**; transaction currency, exchange
    rate, base equivalent and exchange differences are stored.
  - The technician collections **clearing account** is a first-class account
    (customer pays technician on behalf of the company → clearing → company).
- No accounting treatment will be invented when business policy is unclear;
  open questions will be listed here and answered by the product owner before
  implementation.

The configurable pieces (tax settings, payment methods, currency list) already
persist in the Settings module; their accounting semantics are defined in
PART 04, not here.
