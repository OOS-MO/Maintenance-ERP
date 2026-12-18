import { NavLink, useNavigate } from "react-router";
import { useAuth } from "../auth/AuthContext";

interface NavItem {
  to: string;
  label: string;
  permission: string;
  icon: React.ReactNode;
}

interface NavGroup {
  title?: string;
  items: NavItem[];
}

const icon = (d: string) => (
  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

const NAV: NavGroup[] = [
  {
    items: [
      { to: "/", label: "Dashboard", permission: "dashboard.view", icon: icon("M3 12l9-9 9 9M5 10v10a1 1 0 001 1h4v-6h4v6h4a1 1 0 001-1V10") },
      { to: "/operations/dashboard", label: "Operations Dashboard", permission: "operations_dashboard.view", icon: icon("M3 3v18h18M7 15l4-4 3 3 5-6") },
      { to: "/bi", label: "BI Dashboards", permission: "bi.view", icon: icon("M4 20V10M10 20V4M16 20v-6M22 20H2") },
    ],
  },
  {
    title: "Operations",
    items: [
      { to: "/operations/requests", label: "Service Requests", permission: "service_requests.view", icon: icon("M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M9 13h6M9 17h4") },
      { to: "/operations/inspections", label: "Inspections", permission: "inspections.view", icon: icon("M9 3h6M10 3v3L7 14a4 4 0 008 0l-3-8V3M12 14v0") },
      { to: "/operations/work-orders", label: "Work Orders", permission: "work_orders.view", icon: icon("M9 12h6m-6 4h4M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z") },
      { to: "/operations/costing", label: "Work-Order Costing", permission: "work_orders.view", icon: icon("M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6") },
      { to: "/operations/scheduling", label: "Scheduling & Dispatch", permission: "scheduling.view", icon: icon("M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z") },
    ],
  },
  {
    title: "Commercial",
    items: [
      { to: "/commercial/dashboard", label: "Commercial Dashboard", permission: "commercial_dashboard.view", icon: icon("M3 3v18h18M7 14l3-3 3 2 4-5") },
      { to: "/commercial/quotations", label: "Quotations", permission: "quotations.view", icon: icon("M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2zM9 7h6M9 11h6M9 15h4") },
      { to: "/commercial/price-list", label: "Price List", permission: "pricing.view", icon: icon("M6 2h12M6 22h12M6 2a2 2 0 00-2 2v16a2 2 0 002 2M18 2a2 2 0 012 2v16a2 2 0 01-2 2M9 8h6M9 8l-2 4a2 2 0 104 0l-2-4") },
      { to: "/commercial/rules", label: "Pricing Rules", permission: "pricing.view", icon: icon("M4 6h16M4 12h10M4 18h7M17 15l3 3M20 15l-3 3") },
      { to: "/commercial/inspection-fees", label: "Inspection Fees", permission: "inspection_fees.view", icon: icon("M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6") },
    ],
  },
  {
    title: "Accounting",
    items: [
      { to: "/accounting", label: "Accounting Dashboard", permission: "accounting.dashboard.view", icon: icon("M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18") },
      { to: "/accounting/journal-entries", label: "Journal Entries", permission: "accounting.journal.view", icon: icon("M4 4h16v16H4zM8 9h8M8 13h8M8 17h5") },
      { to: "/accounting/fiscal-periods", label: "Fiscal Periods", permission: "accounting.period.view", icon: icon("M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2zM8 14h3M13 18h3") },
      { to: "/accounting/ledger", label: "General Ledger", permission: "accounting.ledger.view", icon: icon("M4 19.5A2.5 2.5 0 016.5 17H20M2 2h20v20H2zM7 7h10M7 11h10M7 15h6") },
      { to: "/accounting/aging", label: "Aging", permission: "accounting.ledger.view", icon: icon("M12 8v4l3 3M21 12a9 9 0 11-18 0 9 9 0 0118 0z") },
      { to: "/accounting/cash", label: "Cash & Clearing", permission: "accounting.cash.view", icon: icon("M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6") },
      { to: "/accounting/reports", label: "Reports", permission: "accounting.reports.view", icon: icon("M3 3v18h18M7 14l3-3 3 2 4-5") },
      { to: "/accounting/events", label: "Events Queue", permission: "accounting.dashboard.view", icon: icon("M13 2L3 14h7l-1 8 10-12h-7l1-8z") },
      { to: "/accounting/coa", label: "Chart of Accounts", permission: "accounting.coa.view", icon: icon("M12 3v18M3 8h18M3 16h18M6 5l4 3-4 3M18 13l-4 3 4 3") },
      { to: "/accounting/settings", label: "Accounting Settings", permission: "accounting.settings.manage", icon: icon("M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H2a2 2 0 110-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V2a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z") },
    ],
  },
  {
    title: "Finance",
    items: [
      { to: "/finance", label: "Finance Dashboard", permission: "finance_dashboard.view", icon: icon("M3 3h18v18H3zM3 15h18M15 3v12") },
      { to: "/finance/invoices", label: "Invoices", permission: "invoices.view", icon: icon("M6 2h9l5 5v15H6zM14 2v5h5M9 13h6M9 17h6") },
      { to: "/finance/receipts", label: "Receipts", permission: "receipts.view", icon: icon("M2 7h20v10H2zM2 11h20M6 15h4") },
      { to: "/finance/payments", label: "Payments", permission: "payments.view", icon: icon("M12 1v22M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6") },
      { to: "/finance/supplier-bills", label: "Supplier Bills", permission: "supplier_bills.view", icon: icon("M4 4h16v16H4zM8 9h8M8 13h8M8 17h5") },
      { to: "/finance/expenses", label: "Expenses", permission: "expenses.view", icon: icon("M14 2H6a2 2 0 00-2 2v16h12V6zM12 11h6M12 15h6M12 19h4") },
      { to: "/finance/adjustments", label: "Credit Notes & Refunds", permission: "invoices.view", icon: icon("M3 12a9 9 0 1018 0 9 9 0 00-18 0zM8 12h8") },
      { to: "/finance/reports", label: "Finance Reports", permission: "invoices.view", icon: icon("M3 3v18h18M7 14l3-3 3 2 4-5") },
    ],
  },
  {
    title: "Inventory",
    items: [
      { to: "/inventory/receipts", label: "Goods Receipts", permission: "inventory.transactions.view", icon: icon("M12 3v12M7 10l5 5 5-5M4 21h16") },
      { to: "/inventory/issues", label: "Stock Issues", permission: "inventory.transactions.view", icon: icon("M12 15V3M7 8l5-5 5 5M4 21h16") },
      { to: "/inventory/transfers", label: "Stock Transfers", permission: "inventory.transactions.view", icon: icon("M4 7h13l-3-3M20 17H7l3 3") },
      { to: "/inventory/counts", label: "Stock Counts", permission: "inventory.transactions.view", icon: icon("M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 104 0M9 5a2 2 0 014 0M9 12l2 2 4-4") },
      { to: "/inventory/stock", label: "Stock Levels", permission: "inventory.transactions.view", icon: icon("M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10") },
    ],
  },
  {
    title: "Master Data",
    items: [
      { to: "/customers", label: "Customers", permission: "customers.read", icon: icon("M17 21v-2a4 4 0 00-4-4H7a4 4 0 00-4 4v2M9 7a4 4 0 108 0 4 4 0 00-8 0") },
      { to: "/properties", label: "Properties", permission: "properties.read", icon: icon("M3 21V9l9-6 9 6v12M3 21h18M9 21v-6h6v6") },
      { to: "/technicians", label: "Technicians", permission: "technicians.read", icon: icon("M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z") },
      { to: "/technicians/availability", label: "Availability Calendar", permission: "technicians.read", icon: icon("M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2z") },
      { to: "/technicians/leaves", label: "Leave Management", permission: "technicians.read", icon: icon("M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7zM12 15a3 3 0 100-6 3 3 0 000 6z") },
      { to: "/technicians/incentives", label: "Incentives & Deductions", permission: "technicians.rewards.read", icon: icon("M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 000-7.78z") },
      { to: "/suppliers", label: "Suppliers", permission: "suppliers.read", icon: icon("M20 7h-4V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2H4a2 2 0 00-2 2v10a2 2 0 002 2h16a2 2 0 002-2V9a2 2 0 00-2-2zM10 5h4v2h-4V5z") },
      { to: "/services", label: "Service Catalog", permission: "services.read", icon: icon("M4 6h16M4 12h16M4 18h10") },
      { to: "/services/categories", label: "Service Categories", permission: "services.read", icon: icon("M4 6h16M4 12h10M4 18h7") },
      { to: "/inventory", label: "Inventory Items", permission: "inventory.master.read", icon: icon("M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z") },
      { to: "/inventory/categories", label: "Item Categories", permission: "inventory.master.read", icon: icon("M6 3v12M6 15a3 3 0 003 3h9M18 21V9a3 3 0 00-3-3H6") },
      { to: "/inventory/uoms", label: "Units of Measurement", permission: "inventory.master.read", icon: icon("M7 21V3M7 3l12 4-12 4M3 7h4M3 17h4") },
      { to: "/inventory/warehouses", label: "Warehouses", permission: "inventory.master.read", icon: icon("M3 21V8l9-5 9 5v13M3 21h18M9 21v-6h6v6") },
    ],
  },
  {
    title: "System",
    items: [
      { to: "/users", label: "Users", permission: "users.read", icon: icon("M17 21v-2a4 4 0 00-4-4H7a4 4 0 00-4 4v2M9 7a4 4 0 108 0 4 4 0 00-8 0") },
      { to: "/roles", label: "Roles & Permissions", permission: "roles.read", icon: icon("M12 2l3 7h7l-5.5 4.5L18 21l-6-4-6 4 1.5-7.5L2 9h7z") },
      { to: "/settings", label: "Settings", permission: "settings.read", icon: icon("M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H2a2 2 0 110-4h.09A1.65 1.65 0 004.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V2a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z") },
      { to: "/audit", label: "Audit Logs", permission: "audit.read", icon: icon("M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8zM14 2v6h6M8 13h8M8 17h5") },
    ],
  },
];

export default function Layout({ children }: { children: React.ReactNode }) {
  const { user, logout, hasPermission } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="flex min-h-screen">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-4">
          <div className="flex h-8 w-8 items-center justify-center rounded bg-blue-700 text-sm font-bold text-white">O</div>
          <div>
            <div className="text-sm font-semibold leading-tight text-slate-800">OOS Maintenance</div>
            <div className="text-[11px] leading-tight text-slate-400">ERP · Gouna Project</div>
          </div>
        </div>
        <nav className="flex-1 space-y-3 overflow-y-auto p-3">
          {NAV.map((group, gi) => {
            const items = group.items.filter((i) => hasPermission(i.permission));
            if (items.length === 0) return null;
            return (
              <div key={gi} className="space-y-1">
                {group.title ? (
                  <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">{group.title}</div>
                ) : null}
                {items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === "/"}
                    className={({ isActive }) =>
                      `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition ${
                        isActive ? "bg-blue-50 text-blue-700" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      }`
                    }
                  >
                    {item.icon}
                    {item.label}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="border-t border-slate-200 p-4">
          <div className="truncate text-sm font-medium text-slate-700">{user?.fullName}</div>
          <div className="truncate text-xs text-slate-400">{user?.roles.join(", ") || user?.email}</div>
          <button className="btn-secondary mt-3 w-full !py-1.5 text-xs" onClick={() => logout().then(() => navigate("/login"))}>
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-x-auto p-8">{children}</main>
    </div>
  );
}
