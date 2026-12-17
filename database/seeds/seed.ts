// ============================================================
// OOS MAINTENANCE ERP - Database Seed (documented entry point)
//
// T2 (PART 04 §3): the seed implementation moved to
// backend/src/seed.ts so @prisma/client and bcryptjs resolve from
// backend/node_modules on a clean checkout (Windows and Linux). This
// file remains the documented seed entry of the delivery structure
// (Master Instructions §13: database/seeds/) and simply re-exports
// the implementation - importing it executes the seed exactly like
// `npm --prefix backend run seed` does.
//
//   tsx database/seeds/seed.ts   (from the repo root)
//   npm --prefix backend run seed
// ============================================================
import "../../backend/src/seed";
