import { Navigate, Route, Routes, useLocation } from "react-router";
import Layout from "./components/Layout";
import { useAuth } from "./auth/AuthContext";
import LoginPage from "./pages/LoginPage";
import ChangePasswordPage from "./pages/ChangePasswordPage";
import DashboardPage from "./pages/DashboardPage";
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
// PART 03 - Operations
import RequestsPage from "./pages/ops/RequestsPage";
import RequestDetailPage from "./pages/ops/RequestDetailPage";
import InspectionsPage from "./pages/ops/InspectionsPage";
import WorkOrdersPage from "./pages/ops/WorkOrdersPage";
import WorkOrderDetailPage from "./pages/ops/WorkOrderDetailPage";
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
      {/* PART 03 - Operations */}
      <Route path="/operations/dashboard" element={<RequireAuth permission="operations_dashboard.view"><OpsDashboardPage /></RequireAuth>} />
      <Route path="/operations/requests" element={<RequireAuth permission="service_requests.view"><RequestsPage /></RequireAuth>} />
      <Route path="/operations/requests/:id" element={<RequireAuth permission="service_requests.view"><RequestDetailPage /></RequireAuth>} />
      <Route path="/operations/inspections" element={<RequireAuth permission="inspections.view"><InspectionsPage /></RequireAuth>} />
      <Route path="/operations/work-orders" element={<RequireAuth permission="work_orders.view"><WorkOrdersPage /></RequireAuth>} />
      <Route path="/operations/work-orders/:id" element={<RequireAuth permission="work_orders.view"><WorkOrderDetailPage /></RequireAuth>} />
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
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
