import {
  Activity,
  Bell,
  ChartNoAxesCombined,
  LayoutDashboard,
  LogOut,
  Settings,
  TriangleAlert,
} from "lucide-react";
import { Link, NavLink, Outlet, useNavigate } from "react-router";
import { useAuth } from "./auth/AuthProvider";

export function Brand({ size = 32 }: { size?: number }) {
  return (
    <Link to="/" className="brand" onClick={() => window.scrollTo(0, 0)}>
      <svg width={size} height={size} viewBox="0 0 36 36" aria-hidden="true">
        <path d="M4 29 16 6M14 29 23 12M24 29 30 18" fill="none"
          stroke="currentColor" strokeWidth="5" strokeLinecap="round" />
      </svg>
      Argus
    </Link>
  );
}

export function PublicLayout() {
  return (
    <div className="wrap">
      <header className="masthead">
        <Brand />
        <nav aria-label="Account" className="flex gap-2.5">
          <Link className="btn small secondary" to="/signin">Sign in</Link>
          <Link className="btn small primary" to="/signup">Sign up</Link>
        </nav>
      </header>
      <main><Outlet /></main>
    </div>
  );
}

const navigation = [
  { path: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { path: "monitors", label: "Monitors", icon: Activity },
  { path: "analytics", label: "Analytics", icon: ChartNoAxesCombined },
  { path: "incidents", label: "Incidents", icon: TriangleAlert },
  { path: "notifications", label: "Notifications", icon: Bell },
  { path: "settings", label: "Settings", icon: Settings },
];

export function AppLayout() {
  const { logout } = useAuth();
  const navigate = useNavigate();

  function signOut() {
    navigate("/signin", { replace: true });
    void logout();
  }

  return (
    <div className="wrap">
      <header className="masthead"><Brand /></header>
      <div className="app-panel">
        <aside>
          <nav aria-label="Application">
            {navigation.map(({ path, label, icon: Icon }) => (
              <NavLink key={path} to={path} className="item">
                <Icon size={17} strokeWidth={1.7} aria-hidden />
                {label}
              </NavLink>
            ))}
            <button className="item" type="button" onClick={signOut}>
              <LogOut size={17} strokeWidth={1.7} aria-hidden />
              Log out
            </button>
          </nav>
        </aside>
        <main className="content"><Outlet /></main>
      </div>
    </div>
  );
}
