import {
  Activity,
  Bell,
  ChartNoAxesCombined,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useRef, type MouseEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import type { User } from "./api/client";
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
  { label: "Workspace", links: [
    { path: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { path: "monitors", label: "Monitors", icon: Activity },
    { path: "analytics", label: "Analytics", icon: ChartNoAxesCombined },
    { path: "incidents", label: "Incidents", icon: TriangleAlert },
  ] },
  { label: "Preferences", links: [
    { path: "notifications", label: "Notifications", icon: Bell },
    { path: "settings", label: "Settings", icon: Settings },
  ] },
];

function WorkspaceRail({ user, signOut, closeMenu }: {
  user: User;
  signOut: () => void;
  closeMenu?: () => void;
}) {
  const initials = user.name.trim().split(/\s+/).slice(0, 2).map(name => [...name][0]).join("").toUpperCase();

  function followLink(event: MouseEvent<HTMLAnchorElement>) {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) closeMenu?.();
  }

  return (
    <div className="workspace-rail">
      <div className="workspace-brand">
        <Brand size={29} />
        {closeMenu && (
          <button className="workspace-icon" type="button" aria-label="Close menu" onClick={closeMenu}>
            <X size={19} aria-hidden />
          </button>
        )}
      </div>
      <nav className="workspace-links" aria-label="Application">
        {navigation.map(group => (
          <div key={group.label}>
            <p className="workspace-group">{group.label}</p>
            {group.links.map(({ path, label, icon: Icon }) => (
              <NavLink key={path} to={path} className="item" onClick={followLink}>
                <Icon size={17} strokeWidth={1.7} aria-hidden />
                {label}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="workspace-account">
        <button className="item" type="button" onClick={signOut}>
          <LogOut size={17} strokeWidth={1.7} aria-hidden /> Log out
        </button>
        <Link className="workspace-profile" to="settings" onClick={followLink} title={user.email}>
          <span className="workspace-avatar" aria-hidden>{initials}</span>
          <span className="workspace-profile-text">
            <strong>{user.name}</strong>
            <span>{user.email}</span>
          </span>
        </Link>
      </div>
    </div>
  );
}

export function AppLayout({ user }: { user: User }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const menu = useRef<HTMLDialogElement>(null);
  const [, , section, detail] = pathname.split("/");
  const currentPage = navigation.flatMap(group => group.links).find(({ path }) => path === section);

  useEffect(() => {
    if (menu.current?.open) menu.current.close();
  }, [pathname]);

  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 1020px)");
    function closeOnDesktop(event: MediaQueryListEvent) {
      if (!event.matches && menu.current?.open) menu.current.close();
    }
    mobile.addEventListener?.("change", closeOnDesktop);
    return () => mobile.removeEventListener?.("change", closeOnDesktop);
  }, []);

  function signOut() {
    navigate("/signin", { replace: true });
    void logout();
  }

  return (
    <div className="workspace">
      <aside className="workspace-sidebar">
        <WorkspaceRail user={user} signOut={signOut} />
      </aside>
      <dialog
        ref={menu}
        id="workspace-menu"
        className="workspace-drawer"
        aria-label="Workspace menu"
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <WorkspaceRail user={user} signOut={signOut} closeMenu={() => menu.current?.close()} />
      </dialog>
      <div className="workspace-shell">
        <header className="workspace-bar">
          <div className="workspace-crumbs">
            <button
              className="workspace-icon workspace-menu"
              type="button"
              aria-label="Open menu"
              aria-haspopup="dialog"
              aria-controls="workspace-menu"
              onClick={() => menu.current?.showModal()}
            >
              <Menu size={20} aria-hidden />
            </button>
            <span className="workspace-crumb-root">Workspace <span aria-hidden>/</span></span>
            {currentPage && <Link to={currentPage.path}>{currentPage.label}</Link>}
            {currentPage && detail && <span className="workspace-crumb-detail"><span aria-hidden>/ </span>Details</span>}
          </div>
          <Link to="notifications" className="workspace-icon" aria-label="Open notifications">
            <Bell size={19} strokeWidth={1.7} aria-hidden />
          </Link>
        </header>
        <main className="workspace-screen"><Outlet context={user} /></main>
      </div>
    </div>
  );
}
