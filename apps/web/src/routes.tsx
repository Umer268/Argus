import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { LandingPage } from "./landing/LandingPage";
import { AppLayout, PublicLayout } from "./layouts";
import { ErrorState } from "./ui";
import { useAuth } from "./auth/AuthProvider";
import { SignIn } from "./auth/SignIn";
import { AuthLayout } from "./auth/AuthLayout";
import { SignUp } from "./auth/SignUp";
import { ForgotPassword, ResetPassword } from "./auth/PasswordRecovery";

function ProtectedApp() {
  const auth = useAuth();
  const from = useLocation();
  if (auth.status === "loading") return <p className="message" role="status">Checking your session…</p>;
  if (auth.status === "authenticated") return <AppLayout key={auth.user.id} />;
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
        <Route path="dashboard" element={<h1>Dashboard</h1>} />
        <Route path="monitors" element={<h1>Monitors</h1>} />
        <Route path="monitors/:monitorId" element={<h1>Monitor</h1>} />
        <Route path="analytics" element={<h1>Analytics</h1>} />
        <Route path="incidents" element={<h1>Incidents</h1>} />
        <Route path="incidents/:incidentId" element={<h1>Incident</h1>} />
        <Route path="notifications" element={<h1>Notifications</h1>} />
        <Route path="settings" element={<h1>Settings</h1>} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
