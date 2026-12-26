import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { LandingPage } from "./landing/LandingPage";
import { AppLayout, PublicLayout } from "./layouts";
import { ErrorState } from "./ui";

function SignInRedirect() {
  const from = useLocation();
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

type AppRoutesProps = {
  session?: { userId: string } | null;
};

export function AppRoutes({ session }: AppRoutesProps) {
  return (
    <Routes>
      <Route index element={<LandingPage />} />
      <Route element={<PublicLayout />}>
        <Route path="signin" element={<h1>Sign in</h1>} />
        <Route path="signup" element={<h1>Sign up</h1>} />
        <Route path="forgot-password" element={<h1>Forgot password</h1>} />
        <Route path="reset-password" element={<h1>Reset password</h1>} />
        <Route path="*" element={<NotFound />} />
      </Route>
      <Route path="app" element={session ? <AppLayout /> : <SignInRedirect />}>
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
