import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { LandingPage } from "./landing/LandingPage";
import { AppLayout, PublicLayout } from "./layouts";
import { ErrorState } from "./ui";
import { useAuth } from "./auth/AuthProvider";
import { SignIn } from "./auth/SignIn";
import { AuthLayout } from "./auth/AuthLayout";
import { SignUp } from "./auth/SignUp";
import { ForgotPassword, ResetPassword } from "./auth/PasswordRecovery";
import { Dashboard } from "./dashboard/Dashboard";
import { MonitorsPage } from "./pages/MonitorsPage";
import { MonitorDetailsPage } from "./pages/MonitorDetailsPage";
import { AnalyticsPage } from "./pages/AnalyticsPage";
import { IncidentsPage } from "./pages/IncidentsPage";
import { IncidentDetailsPage } from "./pages/IncidentDetailsPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { SettingsPage } from "./pages/SettingsPage";

function ProtectedApp() {
  const auth = useAuth();
  const from = useLocation();
  if (auth.status === "loading") return <p className="message" role="status">Checking your session…</p>;
  if (auth.status === "authenticated") return <AppLayout key={auth.user.id} user={auth.user} />;
  return <Navigate to="/signin" replace state={{ from }} />;
}

function NotFound() {
  return (
    <ErrorState
      title="Page not found"
      action={<Link to="/" className="btn secondary">Home</Link>}
    />
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route index element={<LandingPage />} />
      <Route element={<AuthLayout />}>
        <Route path="signin" element={<SignIn />} />
        <Route path="signup" element={<SignUp />} />
        <Route path="forgot-password" element={<ForgotPassword />} />
        <Route path="reset-password" element={<ResetPassword />} />
      </Route>
      <Route element={<PublicLayout />}>
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="app" element={<ProtectedApp />}>
        <Route index element={<Navigate to="dashboard" replace />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="monitors" element={<MonitorsPage />} />
        <Route path="monitors/:monitorId" element={<MonitorDetailsPage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="incidents" element={<IncidentsPage />} />
        <Route path="incidents/:incidentId" element={<IncidentDetailsPage />} />
        <Route path="notifications" element={<NotificationsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
