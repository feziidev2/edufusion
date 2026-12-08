"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  CircleSlash,
  Download,
  Globe,
  HardDriveDownload,
  Info,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  SquareArrowOutUpRight,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { PageSpec } from "@/lib/data";
import styles from "./install-software-as-an-app-view.module.css";
import base from "./exam-grades-particular-view.module.css";
import tabulation from "./exam-tabulation-view.module.css";

type BeforeInstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

type SepInstallNavigator = Navigator & {
  userAgentData?: { platform?: string };
  standalone?: boolean;
};

type BrowserKey = "chrome" | "edge" | "safari-ios" | "safari-mac" | "firefox";

const BROWSER_STEPS: Record<BrowserKey, { label: string; steps: string[] }> = {
  chrome: {
    label: "Chrome (desktop & Android)",
    steps: [
      "Open EduFusion Suite in Chrome and sign in once.",
      "Look for the install icon in the address bar — or open the ⋮ menu and pick “Install EduFusion Suite…” / “Add to Home screen”.",
      "Confirm the install prompt. The app icon is added to your desktop or home screen.",
      "Launch from the icon — it opens in its own window with the normal login flow.",
    ],
  },
  edge: {
    label: "Edge (desktop)",
    steps: [
      "Open EduFusion Suite in Edge and sign in once.",
      "Open the … menu and choose Apps → “Install EduFusion Suite”.",
      "Tick “Pin to taskbar / Start” if you want a shortcut, then confirm.",
      "Launch from the icon — it opens in its own app window.",
    ],
  },
  "safari-ios": {
    label: "Safari (iPhone & iPad)",
    steps: [
      "Open EduFusion Suite in Safari (installs are not available in Chrome on iOS).",
      "Tap the Share icon, then “Add to Home Screen”.",
      "Name it “EduFusion” and tap Add — the app icon appears on your Home Screen.",
      "Launch from the icon and sign in once with the normal login flow.",
    ],
  },
  "safari-mac": {
    label: "Safari (Mac)",
    steps: [
      "Open EduFusion Suite in Safari and sign in once.",
      "In the menu bar choose File → “Add to Dock…”.",
      "Confirm the name and icon — EduFusion is added to your Dock.",
      "Launch from the Dock icon; it opens like a native app window.",
    ],
  },
  firefox: {
    label: "Firefox (desktop)",
    steps: [
      "Open EduFusion Suite in Firefox and sign in once.",
      "Pin the tab: right-click the tab and choose “Pin Tab”, or drag the URL shortcut to your desktop.",
      "Firefox has no site-install prompt — the pinned tab or shortcut launches straight back into the app.",
      "Sign in again after a browser restart; the normal login flow applies.",
    ],
  },
};

export default function InstallAppView({ page }: { page: PageSpec }) {
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState(false);
  const [online, setOnline] = useState(true);
  const [swReady, setSwReady] = useState<boolean | null>(null);
  const [swScope, setSwScope] = useState("");
  const [notificationState, setNotificationState] = useState<string>("default");
  const [browser, setBrowser] = useState<BrowserKey>("chrome");
  const [toast, setToast] = useState<string | null>(null);
  const [platform, setPlatform] = useState("");

  const toastNode = toast ? (
    <div className={styles.toast} role="status">
      <span style={{ display: "flex", alignItems: "center", gap: 8 }}><CheckCircle2 size={15} />{toast}</span>
      <button aria-label="Dismiss" className={styles.toastX} onClick={() => setToast(null)} type="button">×</button>
    </div>
  ) : null;

  const notify = (m: string) => { setToast(m); setTimeout(() => setToast(null), 10000); };

  useEffect(() => {
    const nav = navigator as SepInstallNavigator;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPlatform(nav.userAgentData?.platform || nav.platform || "");
    setOnline(navigator.onLine);
    setStandalone(window.matchMedia("(display-mode: standalone)").matches || Boolean(nav.standalone));
    if (typeof Notification !== "undefined") setNotificationState(Notification.permission);

    const onCapture = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onOnline = () => { setOnline(true); };
    const onOffline = () => { setOnline(false); };
    const onInstalled = () => { setInstallEvent(null); notify("EduFusion Suite installed — launch it from the app icon."); };

    window.addEventListener("beforeinstallprompt", onCapture);
    window.addEventListener("appinstalled", onInstalled);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.matchMedia("(display-mode: standalone)").addEventListener("change", (e) => setStandalone(e.matches));

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.getRegistration("/sw.js").then((reg) => {
        if (reg) { setSwReady(true); setSwScope(reg.scope); }
        else setSwReady(false);
      }).catch(() => setSwReady(false));
    } else {
      setSwReady(false);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onCapture);
      window.removeEventListener("appinstalled", onInstalled);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  // Register the shell worker on this page so installation support is detected.
  const registerServiceWorker = useCallback(async () => {
    if (!("serviceWorker" in navigator)) { notify("This browser does not support service workers."); return; }
    try {
      const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      setSwReady(true);
      setSwScope(reg.scope);
      notify("Offline shell registered — non-sensitive assets are cached for the app shell.");
    } catch {
      setSwReady(false);
      notify("The offline shell could not be registered in this browser context.");
    }
  }, []);

  const runInstall = async () => {
    if (!installEvent) { notify("No browser install prompt is available — follow the manual steps below."); return; }
    await installEvent.prompt();
    const choice = await installEvent.userChoice;
    if (choice.outcome === "accepted") notify("Installing EduFusion Suite…");
    else notify("Install dismissed — you can trigger it again from the browser menu.");
    setInstallEvent(null);
  };

  const requestNotifications = async () => {
    if (typeof Notification === "undefined") { notify("This browser has no notification support."); return; }
    const permission = await Notification.requestPermission();
    setNotificationState(permission);
    if (permission === "granted") {
      notify("Notifications enabled — the normal notification flow now reaches the app.");
      try { new Notification("EduFusion Suite", { body: "Notifications are on. You will receive school alerts here.", icon: "/icon.svg" }); } catch { /* headless or blocked */ }
    } else if (permission === "denied") {
      notify("Notifications are blocked — enable them from the browser site settings.");
    } else {
      notify("Notification permission dismissed — you can enable it later.");
    }
  };

  const browserKey = useMemo<BrowserKey>(() => {
    const ua = navigator.userAgent;
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (isIOS) return "safari-ios";
    if (/Edg\//.test(ua)) return "edge";
    if (/Firefox\//.test(ua)) return "firefox";
    if (/Macintosh/.test(ua)) return "safari-mac";
    return "chrome";
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBrowser(browserKey);
  }, [browserKey]);

  const metrics = [
    { label: "Install support", value: installEvent ? "Prompt ready" : standalone ? "Installed" : "Manual steps", icon: HardDriveDownload },
    { label: "App mode", value: standalone ? "Standalone app" : "In browser", icon: MonitorSmartphone },
    { label: "Notifications", value: notificationState === "granted" ? "Enabled" : notificationState === "denied" ? "Blocked" : "Not asked", icon: BellRing },
    { label: "Offline shell", value: swReady ? "Cached" : "Not cached", icon: Globe },
  ];

  return (
    <section className={`${styles.page} ${base.workspace} ${tabulation.workspace}`}>
      <header className={`${base.hero} ${tabulation.hero}`}>
        <div className={base.heroCopy}>
          <p className={base.eyebrow}><Smartphone size={17} /> {page.module}</p>
          <h1>Install Software As An App</h1>
          <p>
            Put EduFusion Suite on your desktop or home screen. The installer is detected automatically — where the
            browser supports it you get a one-tap prompt, otherwise exact per-browser steps. Login, notifications and
            offline behaviour all follow the standard flow.
          </p>
          <div className={base.heroActions}>
            <a className={`${tabulation.heroLink} ${styles.heroLinkFix}`} href="#in-steps">Install steps <ArrowRight size={15} /></a>
            <button className={base.secondary} onClick={() => void registerServiceWorker()} type="button">
              <RefreshCw size={15} />
              {swReady ? "Re-register shell" : "Register offline shell"}
            </button>
          </div>
        </div>
        <div className={tabulation.art} aria-hidden="true">
          <div><Smartphone size={44} /></div>
          <span><Download size={25} /></span>
        </div>
      </header>

      <div className={tabulation.metrics} aria-label="Install status">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label}>
            <span><Icon size={17} aria-hidden="true" /></span>
            <div><small>{label}</small><strong>{value}</strong></div>
          </div>
        ))}
      </div>

      {toastNode}

      <div className={styles.statusRow} style={{ borderRadius: 12 }}>
        {online ? <Wifi size={19} /> : <WifiOff size={19} />}
        <span className={styles.statusText}>
          <b>{online ? "Online." : "You are offline."}</b>{" "}
          {online
            ? "Everything syncs normally. The offline screen only ever shows a cached, non-sensitive shell."
            : "Navigation still works from cache where available — fee payment, marks and attendance are never silently posted offline."}
          {platform ? <> Detected platform: <b>{platform}</b>.</> : null}
        </span>
        <span className={`${styles.tag} ${online ? styles.tagGreen : styles.tagAmber}`}>{online ? "Online" : "Offline"}</span>
      </div>

      {/* ------------------------------------------------ detect & install */}
      <div className={styles.panel} id="in-detect">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Detect &amp; install</h2>
              <p>Live detection of this browser&apos;s install support — no guessing.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${installEvent ? styles.tagGreen : styles.tagSlate}`}>
              {installEvent ? "Install prompt available" : standalone ? "Running as installed app" : "No native prompt here"}
            </span>
          </div>
        </div>
        <div className={styles.installCard}>
          <span className={styles.appBadge}><MonitorSmartphone size={30} /></span>
          <div className={styles.installCopy}>
            <b>EduFusion Suite</b>
            <small>
              {standalone
                ? "You are already running the installed app — no further action needed."
                : installEvent
                  ? "This browser supports one-tap install. Click below and confirm the prompt."
                  : swReady
                    ? "No native prompt in this browser right now — use the exact steps in panel 02."
                    : "Register the offline shell first, then install from the browser menu."}
            </small>
          </div>
          <div className={styles.btnRow}>
            {standalone ? (
              <span className={`${styles.tag} ${styles.tagGreen}`}><CheckCircle2 size={12} /> Installed</span>
            ) : (
              <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={!installEvent} onClick={() => void runInstall()} type="button">
                <Download size={14} />
                {installEvent ? "Install app" : "Install (browser menu)"}
              </button>
            )}
            <a className={styles.btn} href="#in-steps">Manual steps <SquareArrowOutUpRight size={13} /></a>
          </div>
        </div>
        <div className={styles.stateGrid} style={{ marginTop: 12 }}>
          <div className={styles.stateCard}>
            <small><span className={`${styles.dot} ${installEvent ? styles.dotOk : styles.dotWarn}`} /> Install prompt</small>
            <b>{installEvent ? "Ready" : "Not offered here"}</b>
            <p>{installEvent ? "One-tap install is available in this session." : "Chromium browsers expose it after the shell is cached; use manual steps otherwise."}</p>
          </div>
          <div className={styles.stateCard}>
            <small><span className={`${styles.dot} ${swReady ? styles.dotOk : styles.dotWarn} ${swReady === null ? styles.pulse : ""}`} /> Offline shell (service worker)</small>
            <b>{swReady === null ? "Checking…" : swReady ? "Registered" : "Not registered"}</b>
            <p>{swReady ? `Caching non-sensitive shell assets only. Scope: ${swScope}` : "Click “Register offline shell” above to cache the non-sensitive shell."}</p>
          </div>
          <div className={styles.stateCard}>
            <small><span className={`${styles.dot} ${standalone ? styles.dotOk : styles.dotWarn}`} /> Display mode</small>
            <b>{standalone ? "Standalone (app window)" : "Browser tab"}</b>
            <p>{standalone ? "Launched from the app icon — the normal login flow applies on sign-in." : "Install to get a dedicated window without browser UI."}</p>
          </div>
          <div className={styles.stateCard}>
            <small><span className={`${styles.dot} ${notificationState === "granted" ? styles.dotOk : notificationState === "denied" ? styles.dotBad : styles.dotWarn}`} /> Notifications</small>
            <b>{notificationState === "granted" ? "Enabled" : notificationState === "denied" ? "Blocked" : "Not asked yet"}</b>
            <p>{notificationState === "granted" ? "School alerts reach the installed app normally." : "Enable via the normal permission flow below."}</p>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------- manual steps */}
      <div className={styles.panel} id="in-steps">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Browser-specific install steps</h2>
              <p>Detected browser is pre-selected — switch if you prefer another device.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${browserKey === browser ? styles.tagGreen : styles.tagSlate}`}>
              Detected: {BROWSER_STEPS[browserKey].label}
            </span>
          </div>
        </div>
        <div className={styles.browserTabs} role="tablist" aria-label="Browser install steps">
          {(Object.keys(BROWSER_STEPS) as BrowserKey[]).map((key) => (
            <button aria-selected={browser === key} key={key} onClick={() => setBrowser(key)} role="tab" type="button">
              {BROWSER_STEPS[key].label}
            </button>
          ))}
        </div>
        <div className={styles.steps}>
          {BROWSER_STEPS[browser].steps.map((step) => <div className={styles.stepRow} key={step}>{step}</div>)}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 13, fontSize: 11.5, color: "var(--muted)" }}>
          <Info size={13} />
          After installing, launch from the app icon and sign in once with the normal login flow — sessions behave exactly like the browser.
        </div>
      </div>

      {/* ------------------------------------- permissions & offline policy */}
      <div className={styles.panel} id="in-offline">
        <div className={styles.panelHead}>
          <div className={styles.panelTitle}>
            <span className={styles.step}>03</span>
            <div>
              <h2>Permissions &amp; offline behaviour</h2>
              <p>What the installed app may and may not do — by design.</p>
            </div>
          </div>
          <div className={styles.chipRow}>
            <span className={`${styles.tag} ${notificationState === "granted" ? styles.tagGreen : styles.tagAmber}`}>
              Notifications: {notificationState}
            </span>
            <span className={`${styles.tag} ${styles.tagPurple}`}>Silent offline posting: disabled</span>
          </div>
        </div>
        <div className={styles.facts}>
          <div className={styles.fact}>
            <ShieldCheck size={17} />
            <span><small>Login flow</small><b>Normal sign-in after launch</b></span>
          </div>
          <div className={styles.fact}>
            <BellRing size={17} />
            <span>
              <small>Notifications</small>
              <b>{notificationState === "granted" ? "Enabled through the app" : "Ask via the button"}</b>
            </span>
          </div>
          <div className={styles.fact}>
            {online ? <Wifi size={17} /> : <WifiOff size={17} />}
            <span><small>Connectivity</small><b>{online ? "Online — full sync" : "Offline — cached shell only"}</b></span>
          </div>
          <div className={styles.fact}>
            <CircleSlash size={17} />
            <span><small>Offline writes</small><b>Fee / marks / attendance never posted silently</b></span>
          </div>
        </div>
        <div className={styles.statusRow} style={{ marginTop: 12 }}>
          <Info size={17} />
          <span className={styles.statusText}>
            <b>Pending Sync policy.</b> Offline entry is only supported with an explicit “Pending Sync” state and a
            conflict review before any submission — silently posting fee payments, marks or attendance offline is
            forbidden. Until that queue ships with conflict review, the installed app requires a connection for all
            writes; the offline screen shows a cached, non-sensitive shell only.
          </span>
          <span className={`${styles.tag} ${styles.tagSlate}`}>Write offline: not allowed</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginTop: 13, paddingTop: 13, borderTop: "1px dashed #e4ece7" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 11.5, color: "var(--muted)" }}>
            <BellRing size={13} />
            The notification permission follows the normal browser flow — nothing is requested silently.
          </span>
          <div className={styles.btnRow}>
            <button className={`${styles.btn} ${styles.btnPrimary}`} disabled={notificationState === "granted"} onClick={() => void requestNotifications()} type="button">
              <BellRing size={14} />
              {notificationState === "granted" ? "Notifications enabled" : "Enable notifications"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
