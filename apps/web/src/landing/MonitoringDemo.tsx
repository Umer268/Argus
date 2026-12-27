import { Activity, Plus, Search, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { useAuth } from "../auth/AuthProvider";
import { Badge, Button, Card, EmptyState, Input, StatusIndicator } from "../ui";
import { MonitorDialog } from "../features/monitors/MonitorDialog";
import { IncidentDetails } from "./IncidentDetails";
import { MonitorDetails } from "./MonitorDetails";
import { demoStatus, initialMonitors, type DemoMonitor, type DemoRange } from "./demo-data";

const tabs = [
  { id: "monitors", title: "Monitors", icon: Activity },
  { id: "incidents", title: "Incidents", icon: TriangleAlert },
] as const;

type Tab = (typeof tabs)[number]["id"];

export function MonitoringDemo() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [monitors, setMonitors] = useState(initialMonitors);
  const [selectedId, setSelectedId] = useState(initialMonitors[0].id);
  const [tab, setTab] = useState<Tab>("monitors");
  const [query, setQuery] = useState("");
  const [range, setRange] = useState<DemoRange>("24h");
  const [creating, setCreating] = useState(location.state?.createMonitor === true);
  const frame = useRef<HTMLElement>(null);
  const tabList = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (location.state?.createMonitor === true) {
      navigate("/#demo", { replace: true });
    }
  }, [location.state, navigate]);

  useEffect(() => {
    if (creating && auth.status === "unauthenticated") {
      setCreating(false);
      navigate("/signin", { state: { createMonitor: true } });
    }
  }, [auth.status, creating, navigate]);

  useEffect(() => {
    const section = frame.current;
    if (!section) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    function moveGlow(event: PointerEvent) {
      if (reducedMotion.matches || event.pointerType === "touch" || !section) return;
      const bounds = section.getBoundingClientRect();
      section.style.setProperty("--demo-glow-x", `${event.clientX - bounds.left}px`);
      section.style.setProperty("--demo-glow-y", `${event.clientY - bounds.top}px`);
    }

    window.addEventListener("pointermove", moveGlow, { passive: true });
    return () => window.removeEventListener("pointermove", moveGlow);
  }, []);

  const incidents = monitors.filter((monitor) => monitor.down);
  const results = (tab === "incidents" ? incidents : monitors).filter((monitor) =>
    monitor.name.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = results.find((monitor) => monitor.id === selectedId) ?? results[0];

  function selectTab(next: Tab, focus = false) {
    setTab(next);
    setQuery("");
    if (focus) tabList.current?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    let next: Tab;
    switch (event.key) {
      case "Home":
        next = "monitors";
        break;
      case "End":
        next = "incidents";
        break;
      case "ArrowLeft":
      case "ArrowRight":
        next = tab === "monitors" ? "incidents" : "monitors";
        break;
      default:
        return;
    }
    event.preventDefault();
    selectTab(next, true);
  }

  function openNewMonitor() {
    if (auth.status === "authenticated") {
      setCreating(true);
    } else if (auth.status === "unauthenticated") {
      navigate("/signin", { state: { createMonitor: true } });
    }
  }

  function togglePause(monitor: DemoMonitor) {
    setMonitors((current) => current.map((item) =>
      item.id === monitor.id ? { ...item, paused: !item.paused } : item));
  }

  return (
    <section id="demo" ref={frame} className="wrap demo" aria-label="Interactive monitoring demo with mock data" tabIndex={-1}>
      <Card className="demo-card">
        <div className="demo-toolbar">
          <div className="demo-tabs" role="tablist" aria-label="Demo views" ref={tabList}>
            {tabs.map(({ id, title, icon: Icon }) => (
              <button
                key={id}
                id={`demo-tab-${id}`}
                data-tab={id}
                type="button"
                role="tab"
                tabIndex={tab === id ? 0 : -1}
                aria-controls="demo-panel"
                aria-selected={tab === id}
                onClick={() => selectTab(id)}
                onKeyDown={handleTabKey}
              >
                <Icon aria-hidden size={17} strokeWidth={1.7} />
                {title}
                {id === "incidents" && <span className="demo-count" aria-label={`${incidents.length} incidents`}>{incidents.length}</span>}
              </button>
            ))}
          </div>
          <div className="demo-actions">
            <Badge>Demo data</Badge>
            <Button size="small" disabled={auth.status === "loading"} onClick={openNewMonitor}>
              <Plus aria-hidden size={17} strokeWidth={1.8} />
              New monitor
            </Button>
          </div>
        </div>
        <div id="demo-panel" className="demo-layout" role="tabpanel" aria-labelledby={`demo-tab-${tab}`}>
          <aside className="demo-sidebar" aria-label={`Demo ${tab} list`}>
            <div className="demo-search">
              <Search aria-hidden size={16} />
              <Input
                label={<span className="sr-only">Search {tab}</span>}
                type="search"
                placeholder={`Search ${tab}`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <ul className="demo-list">
              {results.map((monitor) => (
                <li key={monitor.id}>
                  <button
                    type="button"
                    className="item"
                    aria-pressed={selected?.id === monitor.id}
                    onClick={() => setSelectedId(monitor.id)}
                  >
                    <StatusIndicator compact status={demoStatus(monitor)} paused={monitor.paused} />
                    <span>{monitor.name}</span>
                    <span aria-hidden className="demo-list-detail demo-mono">
                      {monitor.paused ? "Paused" : monitor.down ? "503" : `${monitor.typicalLatency} ms`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </aside>
          <article className="demo-detail">
            {!selected ? <EmptyState title="No matches" description={`Try another ${tab === "incidents" ? "incident" : "monitor"} name.`} /> :
              tab === "incidents" ? (
                <IncidentDetails
                  key={selected.id}
                  monitor={selected}
                  onViewMonitor={() => {
                    setSelectedId(selected.id);
                    selectTab("monitors", true);
                  }}
                />
              ) : (
                <MonitorDetails
                  key={selected.id}
                  monitor={selected}
                  range={range}
                  onRange={setRange}
                  onTogglePause={() => togglePause(selected)}
                  onViewIncident={() => selectTab("incidents", true)}
                />
              )}
          </article>
        </div>
      </Card>
      {creating && auth.status === "authenticated" && (
        <MonitorDialog key={auth.user.id} userId={auth.user.id} onClose={() => setCreating(false)} />
      )}
    </section>
  );
}
