import { Menu } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { useAuth } from "../auth/AuthProvider";
import { Brand } from "../layouts";
import { Skeleton } from "../ui";
import { MonitoringDemo } from "./MonitoringDemo";
import { WaveBackground } from "./WaveBackground";

const github = "https://github.com/Umer268/Argus";

function SectionLinks({ onClick }: { onClick?: () => void }) {
  return (
    <>
      <a href="#demo" onClick={onClick}>Demo</a>
      <a href="#how" onClick={onClick}>How it works</a>
      <a href="#faq" onClick={onClick}>FAQ</a>
      <a href={github} target="_blank" rel="noopener" onClick={onClick}>GitHub</a>
    </>
  );
}

function LandingHeader() {
  const { status } = useAuth();
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);

  function closeMenu() {
    if (menu.current) menu.current.open = false;
  }

  return (
    <header className="masthead wrap landing-header">
      <Brand />
      <nav className="landing-nav" aria-label="Main navigation">
        <SectionLinks />
      </nav>
      <div className="landing-account">
        <details
          className="mobile-nav"
          ref={menu}
          onKeyDown={(event) => {
            if (event.key === "Escape" && menu.current?.open) {
              closeMenu();
              trigger.current?.focus();
            }
          }}
        >
          <summary ref={trigger} className="btn small secondary" aria-label="Menu">
            <Menu aria-hidden size={18} />
          </summary>
          <nav aria-label="Mobile navigation">
            <SectionLinks onClick={closeMenu} />
          </nav>
        </details>
        {status === "loading" ? (
          <Skeleton className="h-9 w-20" />
        ) : (
          <Link to={status === "authenticated" ? "/app/dashboard" : "/signin"} className="btn small secondary">
            {status === "authenticated" ? "Dashboard" : "Login"}
          </Link>
        )}
      </div>
    </header>
  );
}

function HowItWorks() {
  return (
    <section id="how" className="landing-section" aria-labelledby="how-title" tabIndex={-1}>
      <h2 id="how-title">How Argus works</h2>
      <div className="landing-steps">
        <div>
          <svg className="step-diagram" viewBox="0 0 260 96" aria-hidden>
            <path d="M15 49H97l8-10 10 19 14-39 13 59 12-29h97" />
            <path className="step-signal" d="M15 49H97l8-10 10 19 14-39 13 59 12-29h97" />
          </svg>
          <h3>Set up a check</h3>
          <p>Give Argus a URL and the status code you expect. Choose a check interval from 30 seconds to 24 hours. The default is 60 seconds.</p>
        </div>
        <div>
          <svg className="step-diagram" viewBox="0 0 260 96" aria-hidden>
            <path d="M10 48h240" strokeDasharray="2 5" />
            {[75, 130, 185].map((x) => (
              <g key={x} transform={`translate(${x} 48)`} stroke="var(--color-down)">
                <g className="step-check">
                  <circle r="14" fill="var(--color-panel)" />
                  <path d="m-4 -4 8 8m0 -8 -8 8" />
                </g>
              </g>
            ))}
          </svg>
          <h3>Catch repeated failures</h3>
          <p>A single timeout can be a fluke. Choose from 1 to 20 consecutive failures to open an incident. The default is 3.</p>
        </div>
        <div>
          <svg className="step-diagram" viewBox="0 0 260 96" aria-hidden>
            <path d="M16 48h84m60 0h84" strokeDasharray="2 5" />
            <rect x="102" y="36" width="56" height="36" rx="5" fill="#121212" />
            <g className="step-letter" fill="#1a1a19" stroke="#ddd">
              <rect x="110" y="25" width="40" height="33" rx="3" />
              <path d="M118 35h23m-23 7h13" />
            </g>
            <path d="M102 39l28 19 28-19v28q0 5-5 5h-46q-5 0-5-5Z" stroke="#ddd" fill="#171716" />
          </svg>
          <h3>Follow the recovery</h3>
          <p>Two consecutive successes close an incident by default. With email delivery enabled, Argus sends alerts when incidents open and recover.</p>
        </div>
      </div>
    </section>
  );
}

const questions = [
  {
    question: "Does this demo send real requests?",
    answer: "The sample checks and incidents are simulated. When you sign in and use New monitor, Argus saves the monitor to your account and schedules real checks.",
  },
  {
    question: "Which HTTP methods can I use?",
    answer: "Use GET to request a resource or HEAD to check its response headers without downloading the body.",
  },
  {
    question: "What does P95 mean?",
    answer: "P95 is the 95th percentile of response times from successful checks. Argus interpolates between measured times when needed. Exact P95 is unavailable for periods that include archived daily aggregates.",
  },
  {
    question: "Can I pause checks during maintenance?",
    answer: "Yes. Pausing stops scheduling new checks and keeps your history. Resume the monitor to start scheduling checks again.",
  },
];

function Faq() {
  return (
    <section id="faq" className="landing-section landing-faq" aria-labelledby="faq-title" tabIndex={-1}>
      <h2 id="faq-title">Questions</h2>
      <div>
        {questions.map(({ question, answer }) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function LandingPage() {
  const sections = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const items = sections.current?.querySelectorAll(".landing-steps > div, .landing-faq details");
    if (!items?.length || typeof IntersectionObserver === "undefined") return;

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        if (!motion.matches) target.setAttribute("data-revealed", "");
        observer.unobserve(target);
      }
    }, { threshold: .16 });

    items.forEach((item) => observer.observe(item));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing">
      <WaveBackground />
      <LandingHeader />
      <main>
        <section className="hero wrap" aria-labelledby="hero-title">
          <h1 id="hero-title">A hundred eyes on <em>your APIs.</em></h1>
          <p>Monitor uptime and response times. Get an email when an endpoint fails and another when it recovers.</p>
          <div className="hero-actions">
            <Link to="/app/dashboard" className="btn primary">Explore workspace</Link>
            <a href="#how" className="btn secondary">How it works</a>
          </div>
        </section>
        <MonitoringDemo />
        <div className="wrap" ref={sections}>
          <HowItWorks />
          <Faq />
        </div>
      </main>
      <footer className="wrap landing-footer">
        <Brand size={27} />
        <a href={github}>GitHub</a>
      </footer>
    </div>
  );
}
