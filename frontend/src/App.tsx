import { Navigate, Route, Routes, useLocation } from "react-router";
import Layout from "./components/Layout";
import { useAuth } from "./auth/AuthContext";
import LoginPage from "./pages/LoginPage";
import ChangePasswordPage from "./pages/ChangePasswordPage";
import DashboardPage from "./pages/DashboardPage";
import BiPage from "./pages/BiPage";
import UsersPage from "./pages/UsersPage";
import RolesPage from "./pages/RolesPage";
import SettingsPage from "./pages/SettingsPage";
import AuditPage from "./pages/AuditPage";
// PART 02 - Master data
import CustomersPage from "./pages/master/CustomersPage";
import CustomerDetailPage from "./pages/master/CustomerDetailPage";
import PropertiesPage from "./pages/master/PropertiesPage";
import PropertyDetailPage from "./pages/master/PropertyDetailPage";
import TechniciansPage from "./pages/master/TechniciansPage";
import TechnicianDetailPage from "./pages/master/TechnicianDetailPage";
import AvailabilityCalendarPage from "./pages/master/AvailabilityCalendarPage";
import LeaveManagementPage from "./pages/master/LeaveManagementPage";
import IncentivesPage from "./pages/master/IncentivesPage";
import SuppliersPage from "./pages/master/SuppliersPage";
import ServiceCategoriesPage from "./pages/master/ServiceCategoriesPage";
import ServiceCatalogPage from "./pages/master/ServiceCatalogPage";
import InventoryItemsPage from "./pages/master/InventoryItemsPage";
import ItemCategoriesPage from "./pages/master/ItemCategoriesPage";
import UomsPage from "./pages/master/UomsPage";
import WarehousesPage from "./pages/master/WarehousesPage";
import GoodsReceiptsPage from "./pages/inventory/GoodsReceiptsPage";
import GoodsIssuesPage from "./pages/inventory/GoodsIssuesPage";
import StockBalancesPage from "./pages/inventory/StockBalancesPage";
import StockTransfersPage from "./pages/inventory/StockTransfersPage";
import StockCountsPage from "./pages/inventory/StockCountsPage";
// PART 03 - Operations
import RequestsPage from "./pages/ops/RequestsPage";
import RequestDetailPage from "./pages/ops/RequestDetailPage";
import InspectionsPage from "./pages/ops/InspectionsPage";
import WorkOrdersPage from "./pages/ops/WorkOrdersPage";
import WorkOrderDetailPage from "./pages/ops/WorkOrderDetailPage";
import WorkOrderCostingReportPage from "./pages/ops/WorkOrderCostingReportPage";
import SchedulingPage from "./pages/ops/SchedulingPage";
import OpsDashboardPage from "./pages/ops/OpsDashboardPage";
// PART 04 - Commercial
import CommercialDashboardPage from "./pages/commercial/CommercialDashboardPage";
import QuotationsPage from "./pages/commercial/QuotationsPage";
import QuotationFormPage from "./pages/commercial/QuotationFormPage";
import QuotationDetailPage from "./pages/commercial/QuotationDetailPage";
import PriceListPage from "./pages/commercial/PriceListPage";
import PricingRulesPage from "./pages/commercial/PricingRulesPage";
import InspectionFeesPage from "./pages/commercial/InspectionFeesPage";
// PART 05 - Accounting
import AccountingDashboardPage from "./pages/accounting/AccountingDashboardPage";
import FinanceDashboardPage from "./pages/finance/FinanceDashboardPage";
import InvoicesPage from "./pages/finance/InvoicesPage";
import InvoiceDetailPage from "./pages/finance/InvoiceDetailPage";
import ReceiptsPage from "./pages/finance/ReceiptsPage";
import PaymentsPage from "./pages/finance/PaymentsPage";
import SupplierBillsPage from "./pages/finance/SupplierBillsPage";
import ExpensesPage from "./pages/finance/ExpensesPage";
import AdjustmentsPage from "./pages/finance/AdjustmentsPage";
import FinanceReportsPage from "./pages/finance/ReportsPage";
import ChartOfAccountsPage from "./pages/accounting/ChartOfAccountsPage";
import JournalEntriesPage from "./pages/accounting/JournalEntriesPage";
import JournalEntryDetailPage from "./pages/accounting/JournalEntryDetailPage";
import JournalFormPage from "./pages/accounting/JournalFormPage";
import FiscalPeriodsPage from "./pages/accounting/FiscalPeriodsPage";
import LedgerPage from "./pages/accounting/LedgerPage";
import AgingPage from "./pages/accounting/AgingPage";
import CashBankPage from "./pages/accounting/CashBankPage";
import ReportsPage from "./pages/accounting/ReportsPage";
import AccountingSettingsPage from "./pages/accounting/AccountingSettingsPage";
import EventsPage from "./pages/accounting/EventsPage";
import { Spinner } from "./components/ui";

function RequireAuth({ children, permission }: { children: React.ReactNode; permission?: string }) {
  const { user, loading, hasPermission } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Spinner label="Restoring session…" />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (permission && !hasPermission(permission)) {
    return (
      <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
        You do not have permission to view this page ({permission}).
      </div>
    );
  }
  return <Layout>{children}</Layout>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/change-password" element={<ChangePasswordPage />} />
      <Route path="/" element={<RequireAuth permission="dashboard.view"><DashboardPage /></RequireAuth>} />
      <Route path="/users" element={<RequireAuth permission="users.read"><UsersPage /></RequireAuth>} />
      <Route path="/roles" element={<RequireAuth permission="roles.read"><RolesPage /></RequireAuth>} />
      <Route path="/settings" element={<RequireAuth permission="settings.read"><SettingsPage /></RequireAuth>} />
      <Route path="/audit" element={<RequireAuth permission="audit.read"><AuditPage /></RequireAuth>} />
      {/* PART 02 - Master data */}
      <Route path="/customers" element={<RequireAuth permission="customers.read"><CustomersPage /></RequireAuth>} />
      <Route path="/customers/:id" element={<RequireAuth permission="customers.read"><CustomerDetailPage /></RequireAuth>} />
      <Route path="/properties" element={<RequireAuth permission="properties.read"><PropertiesPage /></RequireAuth>} />
      <Route path="/properties/:id" element={<RequireAuth permission="properties.read"><PropertyDetailPage /></RequireAuth>} />
      <Route path="/technicians" element={<RequireAuth permission="technicians.read"><TechniciansPage /></RequireAuth>} />
      <Route path="/technicians/availability" element={<RequireAuth permission="technicians.read"><AvailabilityCalendarPage /></RequireAuth>} />
      <Route path="/technicians/leaves" element={<RequireAuth permission="technicians.read"><LeaveManagementPage /></RequireAuth>} />
      <Route path="/technicians/incentives" element={<RequireAuth permission="technicians.rewards.read"><IncentivesPage /></RequireAuth>} />
      <Route path="/technicians/:id" element={<RequireAuth permission="technicians.read"><TechnicianDetailPage /></RequireAuth>} />
      <Route path="/suppliers" element={<RequireAuth permission="suppliers.read"><SuppliersPage /></RequireAuth>} />
      <Route path="/services" element={<RequireAuth permission="services.read"><ServiceCatalogPage /></RequireAuth>} />
      <Route path="/services/categories" element={<RequireAuth permission="services.read"><ServiceCategoriesPage /></RequireAuth>} />
      <Route path="/inventory" element={<RequireAuth permission="inventory.master.read"><InventoryItemsPage /></RequireAuth>} />
      <Route path="/inventory/categories" element={<RequireAuth permission="inventory.master.read"><ItemCategoriesPage /></RequireAuth>} />
      <Route path="/inventory/uoms" element={<RequireAuth permission="inventory.master.read"><UomsPage /></RequireAuth>} />
      <Route path="/inventory/warehouses" element={<RequireAuth permission="inventory.master.read"><WarehousesPage /></RequireAuth>} />
      <Route path="/inventory/receipts" element={<RequireAuth permission="inventory.transactions.view"><GoodsReceiptsPage /></RequireAuth>} />
      <Route path="/inventory/issues" element={<RequireAuth permission="inventory.transactions.view"><GoodsIssuesPage /></RequireAuth>} />
      <Route path="/inventory/transfers" element={<RequireAuth permission="inventory.transactions.view"><StockTransfersPage /></RequireAuth>} />
      <Route path="/inventory/counts" element={<RequireAuth permission="inventory.transactions.view"><StockCountsPage /></RequireAuth>} />
      <Route path="/inventory/stock" element={<RequireAuth permission="inventory.transactions.view"><StockBalancesPage /></RequireAuth>} />
      {/* PART 03 - Operations */}
      <Route path="/operations/dashboard" element={<RequireAuth permission="operations_dashboard.view"><OpsDashboardPage /></RequireAuth>} />
      <Route path="/bi" element={<RequireAuth permission="bi.view"><BiPage /></RequireAuth>} />
      <Route path="/operations/requests" element={<RequireAuth permission="service_requests.view"><RequestsPage /></RequireAuth>} />
      <Route path="/operations/requests/:id" element={<RequireAuth permission="service_requests.view"><RequestDetailPage /></RequireAuth>} />
      <Route path="/operations/inspections" element={<RequireAuth permission="inspections.view"><InspectionsPage /></RequireAuth>} />
      <Route path="/operations/work-orders" element={<RequireAuth permission="work_orders.view"><WorkOrdersPage /></RequireAuth>} />
      <Route path="/operations/work-orders/:id" element={<RequireAuth permission="work_orders.view"><WorkOrderDetailPage /></RequireAuth>} />
      <Route path="/operations/costing" element={<RequireAuth permission="work_orders.view"><WorkOrderCostingReportPage /></RequireAuth>} />
      <Route path="/operations/scheduling" element={<RequireAuth permission="scheduling.view"><SchedulingPage /></RequireAuth>} />
      {/* PART 04 - Commercial */}
      <Route path="/commercial/dashboard" element={<RequireAuth permission="commercial_dashboard.view"><CommercialDashboardPage /></RequireAuth>} />
      <Route path="/commercial/quotations" element={<RequireAuth permission="quotations.view"><QuotationsPage /></RequireAuth>} />
      <Route path="/commercial/quotations/new" element={<RequireAuth permission="quotations.create"><QuotationFormPage /></RequireAuth>} />
      <Route path="/commercial/quotations/:id/edit" element={<RequireAuth permission="quotations.update"><QuotationFormPage /></RequireAuth>} />
      <Route path="/commercial/quotations/:id" element={<RequireAuth permission="quotations.view"><QuotationDetailPage /></RequireAuth>} />
      <Route path="/commercial/price-list" element={<RequireAuth permission="pricing.view"><PriceListPage /></RequireAuth>} />
      <Route path="/commercial/rules" element={<RequireAuth permission="pricing.view"><PricingRulesPage /></RequireAuth>} />
      <Route path="/commercial/inspection-fees" element={<RequireAuth permission="inspection_fees.view"><InspectionFeesPage /></RequireAuth>} />
      {/* PART 05 - Accounting */}
      <Route path="/accounting" element={<RequireAuth permission="accounting.dashboard.view"><AccountingDashboardPage /></RequireAuth>} />
      <Route path="/accounting/journal-entries" element={<RequireAuth permission="accounting.journal.view"><JournalEntriesPage /></RequireAuth>} />
      <Route path="/accounting/journal-entries/new" element={<RequireAuth permission="accounting.journal.create"><JournalFormPage /></RequireAuth>} />
      <Route path="/accounting/journal-entries/:id" element={<RequireAuth permission="accounting.journal.view"><JournalEntryDetailPage /></RequireAuth>} />
      <Route path="/accounting/fiscal-periods" element={<RequireAuth permission="accounting.period.view"><FiscalPeriodsPage /></RequireAuth>} />
      <Route path="/accounting/ledger" element={<RequireAuth permission="accounting.ledger.view"><LedgerPage /></RequireAuth>} />
      <Route path="/accounting/aging" element={<RequireAuth permission="accounting.ledger.view"><AgingPage /></RequireAuth>} />
      <Route path="/accounting/cash" element={<RequireAuth permission="accounting.cash.view"><CashBankPage /></RequireAuth>} />
      <Route path="/accounting/reports" element={<RequireAuth permission="accounting.reports.view"><ReportsPage /></RequireAuth>} />
      <Route path="/accounting/events" element={<RequireAuth permission="accounting.dashboard.view"><EventsPage /></RequireAuth>} />
      <Route path="/accounting/coa" element={<RequireAuth permission="accounting.coa.view"><ChartOfAccountsPage /></RequireAuth>} />
      <Route path="/accounting/settings" element={<RequireAuth permission="accounting.settings.manage"><AccountingSettingsPage /></RequireAuth>} />
      {/* PART 06 - Finance */}
      <Route path="/finance" element={<RequireAuth permission="finance_dashboard.view"><FinanceDashboardPage /></RequireAuth>} />
      <Route path="/finance/invoices" element={<RequireAuth permission="invoices.view"><InvoicesPage /></RequireAuth>} />
      <Route path="/finance/invoices/:id" element={<RequireAuth permission="invoices.view"><InvoiceDetailPage /></RequireAuth>} />
      <Route path="/finance/receipts" element={<RequireAuth permission="receipts.view"><ReceiptsPage /></RequireAuth>} />
      <Route path="/finance/payments" element={<RequireAuth permission="payments.view"><PaymentsPage /></RequireAuth>} />
      <Route path="/finance/supplier-bills" element={<RequireAuth permission="supplier_bills.view"><SupplierBillsPage /></RequireAuth>} />
      <Route path="/finance/expenses" element={<RequireAuth permission="expenses.view"><ExpensesPage /></RequireAuth>} />
      <Route path="/finance/adjustments" element={<RequireAuth permission="invoices.view"><AdjustmentsPage /></RequireAuth>} />
      <Route path="/finance/reports" element={<RequireAuth permission="invoices.view"><FinanceReportsPage /></RequireAuth>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
