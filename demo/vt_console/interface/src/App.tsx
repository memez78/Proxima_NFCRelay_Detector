import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ALL, ANALYSTS, checksOf, GATE_NAME, sessionIso, SNAPSHOT, SNAPSHOT_LABEL, CLIENT_ORG, customerNames, downloadFile, fmtTime, inScope, initialIncidents, lastReport, lifecycleOf, reportingOf, PRIORITY_RULE, priorityOf, readers, roadmapItem, toCsv, type Incident, type Reader, type Role, type RoadmapItem } from "./data"
import { Badge, BuildTag, Button, PageErrorBoundary, Ctx, Drawer, EmptyState, Future, Icon, Modal, PageHeader, Pager, Callout, Metric, PlannedButton, PriorityLabel, SourceTag, SOURCE, StatusBadge, Th, useApp, usePopover, useTable, type AppCtx, type BuildKind, type IconName, type SourceKind, type ToastAction } from "./ui"
import { PaymentSim, type DetectorUpdate } from "./Terminal"
import { ReaderPanel } from "./ReaderPanel"
import { LiveEvidence } from "./LiveEvidence"
import { DemoLog } from "./Results"
import { ArchitectureDiagram } from "./about/ArchitectureDiagram"
import { TerminalMap } from "./maps/TerminalMap"
import { Count, Ring } from "./motion"
import { IntegrationsPage } from "./future/IntegrationsPage"
import { NotificationsPage } from "./future/NotificationsPage"
import { AccessPage } from "./future/AccessPage"
import { ReportsFlow } from "./future/ReportsFlow"
import "./future/future.css"
import { CONSOLE_URL, getJson, postJson, useReader, useReplay } from "./real"
import { isProviderRole, LoginPage, SettingsPage, type User } from "./Account"
import { Research } from "./Research"
import { Design, CheckLink } from "./Design"

type Page = "overview" | "incidents" | "readers" | "terminal" | "research" | "about"
  | "reports" | "integrations" | "settings" | "notifications" | "access"
// future: part of the full product vision (sample data, shown only when Hide future work is off). source: where the page's data comes from.
// clientLabel: the name a merchant sees. A merchant sees four items: Overview, My terminals, Alerts and Monthly summary.
type NavItem = { id: Page; label: string; icon: IconName; future?: boolean; source?: SourceKind; mspOnly?: boolean; clientLabel?: string }

// Five groups. Operations and Platform are the future product; Detection, Evidence and Project are the prototype.
const NAV: { id: string; label: string; icon: IconName; note?: string; items: NavItem[] }[] = [
  { id: "operations", label: "Operations", icon: "shield", items: [
    { id: "overview", label: "Dashboard", icon: "overview", future: true, source: "sample", clientLabel: "Overview" },
    { id: "incidents", label: "Incidents", icon: "shield", future: true, source: "sample", clientLabel: "Alerts" },
    { id: "readers", label: "Terminals", icon: "reader", future: true, source: "sample", clientLabel: "My terminals" },
    { id: "reports", label: "Reports", icon: "reports", future: true, source: "sample", clientLabel: "Monthly summary" },
  ] },
  { id: "detection", label: "Detection", icon: "terminal", items: [
    { id: "terminal", label: "Live demo", icon: "terminal", source: "live", mspOnly: true },
  ] },
  { id: "evidence", label: "Evidence", icon: "flask", items: [
    { id: "research", label: "Research results", icon: "flask", source: "research", mspOnly: true },
  ] },
  { id: "platform", label: "Platform", icon: "deployment", items: [
    { id: "integrations", label: "Integrations", icon: "integration", future: true, source: "sample", mspOnly: true },
    { id: "notifications", label: "Notifications", icon: "bell", future: true, source: "sample", mspOnly: true },
    { id: "access", label: "Users and access", icon: "users", future: true, source: "sample", mspOnly: true },
  ] },
  { id: "project", label: "Project", icon: "lock", items: [
    { id: "about", label: "About", icon: "help", mspOnly: true },
    { id: "settings", label: "Settings", icon: "lock" },
  ] },
]
const ALL_ITEMS = NAV.flatMap((g) => g.items)
const HIDE_KEY = "proxima-hide-future"
const NAV_FOLD_KEY = "proxima-nav-folded"
// the page a signed-in person lands on: the real prototype when future work is hidden, the dashboard otherwise
const landingPage = (hideFuture: boolean, role: Role): Page => (!hideFuture ? "overview" : role === "client" ? "settings" : "terminal")
const FUTURE_NOTICE = "That page is part of the full product vision. Turn off Hide future work to see it."
const CLASSIFICATIONS = [
  ["Relay indicators corroborated", "Other evidence supports a relay. Timing alone cannot confirm one. Tell the merchant."],
  ["Explained (benign)", "Timing explained by normal conditions. No action needed."],
  ["Terminal or reader fault", "The terminal or its reader caused the measurement."],
  ["Needs vendor review", "Cannot decide without terminal-vendor data."],
  ["False alarm", "Nothing was wrong. Note why, so the pattern can be checked."],
] as const

type Toast = { id: number; msg: string; action?: ToastAction; kind?: "error" }
type AuditEntry = { t: number; at: string; who: string; action: string }
type IncidentOps = { incidents: Incident[]; update: (id: string, patch: Partial<Incident>, logText?: string) => void }

const now = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
// the signed-in user's name, used for "Assign to me"; set from the sign-in each time the app draws
let ME = ""
const initials = (n: string) => n.split(" ").map((w) => w[0]).join("").slice(0, 2)
const stamp = () => `${new Date().getDate()} ${new Date().toLocaleString("en", { month: "short" })} ${now()}`

/* ------------------------------------------------------------------ routing & persistence */

// Route lives in the hash (#/msp/incidents?status=all&id=INC-1042) so Back, refresh and links work.
type Route = { role: Role; page: Page; filters: Record<string, string> }
const toHash = (r: Route) => { const q = new URLSearchParams(r.filters).toString(); return `#/${r.role}/${r.page}${q ? "?" + q : ""}` }
function parseHash(): Route | null {
  const m = window.location.hash.match(/^#\/(msp|client)\/([a-z]+)(?:\?(.*))?$/)
  if (!m) return null
  const item = ALL_ITEMS.find((i) => i.id === m[2])
  if (!item || (m[1] === "client" && item.mspOnly)) return null
  return { role: m[1] as Role, page: m[2] as Page, filters: Object.fromEntries(new URLSearchParams(m[3] || "")) }
}
// Demo state survives a refresh in this tab; "Reset demo data" in the user menu restores the sample.
const STORE = "proxima-demo-v7"
type Saved = { incidents: Incident[]; log: AuditEntry[]; scope: string; simCount: number }
function loadSaved(): Partial<Saved> {
  try {
    const saved: Partial<Saved> = JSON.parse(sessionStorage.getItem(STORE) || "{}")
    // incidents saved by an older version have no measured times; start again from the sample instead
    if (saved.incidents && !saved.incidents.every((i) => typeof i.baselineMs === "number" && typeof i.windowMs === "number")) return {}
    return saved
  } catch { return {} }
}

/* ------------------------------------------------------------------ shell */

export default function App() {
  const [boot] = useState(() => ({ route: parseHash(), saved: loadSaved() }))
  // Hide future work (on by default): only the working prototype is drawn. Off = the full product vision with labelled sample data.
  const [hideFuture, setHideFuture] = useState(() => { try { return localStorage.getItem(HIDE_KEY) !== "0" } catch { return true } })
  const future = !hideFuture
  const [role, setRole] = useState<Role>(boot.route?.role ?? "msp")
  const [scope, setScopeRaw] = useState(boot.route?.role === "client" ? CLIENT_ORG : boot.saved.scope ?? ALL)
  const [page, setPage] = useState<Page>(boot.route?.page ?? landingPage(hideFuture, boot.route?.role ?? "msp"))
  const [filters, setFilters] = useState<Record<string, string>>(boot.route?.filters ?? {})
  const [incidents, setIncidents] = useState<Incident[]>(boot.saved.incidents ?? initialIncidents)
  const [confirmReset, setConfirmReset] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const [plannedId, setPlannedId] = useState<string | null>(null)
  const [simCount, setSimCount] = useState(boot.saved.simCount ?? 0)
  const [log, setLog] = useState<AuditEntry[]>(boot.saved.log ?? [])
  const [navOpen, setNavOpen] = useState(false)
  const [help, setHelp] = useState(false)
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("proxima-sidebar-collapsed") === "1" } catch { return false } })
  useEffect(() => { try { localStorage.setItem("proxima-sidebar-collapsed", collapsed ? "1" : "0") } catch { /* storage blocked */ } }, [collapsed])
  // look: light or dark theme, and compact tables; remembered in this browser only (a per-viewer convenience)
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem("proxima-theme") || "dark" } catch { return "dark" } })
  const [compact, setCompact] = useState(() => { try { return localStorage.getItem("proxima-compact") === "1" } catch { return false } })
  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem("proxima-theme", theme) } catch { /* private window */ } }, [theme])
  useEffect(() => { document.body.classList.toggle("compact", compact); try { localStorage.setItem("proxima-compact", compact ? "1" : "0") } catch { /* private window */ } }, [compact])
  const [folded, setFolded] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(NAV_FOLD_KEY) || "[]") } catch { return [] } })
  const toggleGroup = (id: string) => setFolded((f) => { const next = f.includes(id) ? f.filter((x) => x !== id) : [...f, id]; try { localStorage.setItem(NAV_FOLD_KEY, JSON.stringify(next)) } catch { /* storage blocked */ } return next })
  useEffect(() => { try { localStorage.setItem(HIDE_KEY, hideFuture ? "1" : "0") } catch { /* storage blocked */ } }, [hideFuture])
  const visible = (i: NavItem) => (role === "msp" || !i.mspOnly) && (future || !i.future)
  const mainRef = useRef<HTMLElement>(null)
  // the signed-in user: undefined while checking, null when signed out. The server checks every role; the page follows it.
  const [user, setUser] = useState<User | null | undefined>(undefined)
  useEffect(() => { getJson<{ user: User | null }>(`${CONSOLE_URL}/api/auth/me`).then((d) => setUser(d.user)).catch(() => setUser(null)) }, [])
  useEffect(() => { const signedOut = () => setUser(null); window.addEventListener("proxima-signed-out", signedOut); return () => window.removeEventListener("proxima-signed-out", signedOut) }, [])
  const provider = !!user && isProviderRole(user.role)
  // a merchant user always sees the merchant portal of its own organization
  // (also when someone types an MSP address into the browser: the page goes back to the merchant overview)
  useEffect(() => {
    if (!user || provider) return
    if (role !== "client" || scope !== user.org) { setRole("client"); setScopeRaw(user.org) }
    if (ALL_ITEMS.find((i) => i.id === page)?.mspOnly) { setPage("overview"); setFilters({}) }
  }, [user, provider, role, scope, page])
  const clientOrg = user && !provider ? user.org : CLIENT_ORG
  ME = user?.name ?? ""
  const persona = { name: user?.name ?? "", initials: initials(user?.name || "?"), title: provider && role === "client" ? `${user?.role_label} · merchant preview` : user?.role_label ?? "" }
  const canEdit = user?.role !== "customer_viewer"
  const signOut = useCallback(() => { postJson(`${CONSOLE_URL}/api/auth/logout`, {}).catch(() => undefined).finally(() => setUser(null)) }, [])

  const audit = useCallback((action: string) => setLog((l) => [{ t: Date.now(), at: new Date().toLocaleTimeString(), who: ME, action }, ...l]), [])
  const toast = useCallback((msg: string, action?: ToastAction, kind?: "error") => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-2), { id, msg, action, kind }])
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 7000 : 4500)
  }, [])
  const open = useCallback((p: string, f: Record<string, string> = {}) => {
    // How detection works and the model files now live in About
    setPage((p === "design" || p === "models" ? "about" : p) as Page); setFilters(f); setNavOpen(false)
    window.scrollTo({ top: 0 })
    requestAnimationFrame(() => mainRef.current?.querySelector("h1")?.focus({ preventScroll: true }))
  }, [])
  const setScope = useCallback((s: string) => { setScopeRaw(s); setFilters((f) => { const n = { ...f }; delete n.customer; delete n.id; return n }); audit(`Changed merchant scope to "${s}"`); toast(`Showing ${s === ALL ? "all merchants" : s}`) }, [audit, toast])
  const setFilter = useCallback((k: string, v: string) => setFilters((f) => { const n = { ...f }; if (v) n[k] = v; else delete n[k]; return n }), [])
  const planned = useCallback((roadmapId: string) => setPlannedId(roadmapId), [])

  // a page of the full product vision is not reachable while Hide future work is on: go to Live detection and say why once
  useEffect(() => {
    const item = ALL_ITEMS.find((i) => i.id === page)
    if (hideFuture && item?.future) { setPage(role === "msp" ? "terminal" : "settings"); setFilters({}); toast(FUTURE_NOTICE) }
  }, [hideFuture, page, role, toast])

  const switchRole = (r: Role, org?: string) => {
    if (!provider || (r === role && !org)) return
    setRole(r); setScopeRaw(r === "client" ? org ?? clientOrg : ALL)
    const item = ALL_ITEMS.find((i) => i.id === page)
    if (r === "client" && item?.mspOnly) { setPage("overview"); setFilters({}) }
    setLog((l) => [{ t: Date.now(), at: new Date().toLocaleTimeString(), who: ME, action: `Switched to ${r === "msp" ? "MSP" : `merchant preview (${org ?? clientOrg})`} portal` }, ...l])
  }

  const update = useCallback((id: string, patch: Partial<Incident>, logText?: string) => {
    setIncidents((list) => list.map((i) => i.id === id ? { ...i, ...patch, notes: logText ? [{ at: stamp(), text: `${ME}: ${logText}` }, ...i.notes] : (patch.notes ?? i.notes) } : i))
  }, [role])

  useEffect(() => {
    const group = NAV.find((g) => g.items.some((i) => i.id === page))
    if (group) setFolded((f) => f.includes(group.id) ? f.filter((x) => x !== group.id) : f)
  }, [page])
  useEffect(() => { document.title = `${ALL_ITEMS.find((i) => i.id === page)?.label} · Proxima` }, [page])

  // Keep the URL in sync with the current page and filters.
  const lastRoute = useRef<Route | null>(null)
  useEffect(() => {
    const r: Route = { role, page, filters }
    const h = toHash(r)
    if (window.location.hash === h) { lastRoute.current = r; return }
    const prev = lastRoute.current
    // Opening a panel pushes; stepping between records inside the panel replaces, so Back closes it.
    const push = prev && (prev.page !== page || prev.role !== role || (!!filters.id && !prev.filters.id))
    if (push) window.history.pushState(null, "", h); else window.history.replaceState(null, "", h)
    lastRoute.current = r
  }, [role, page, filters])
  useEffect(() => {
    const onPop = () => {
      const r = parseHash(); if (!r) return
      setRole((cur) => { if (cur !== r.role) setScopeRaw(r.role === "client" ? clientOrg : ALL); return r.role })
      setPage(r.page); setFilters(r.filters); setNavOpen(false)
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])
  useEffect(() => { sessionStorage.setItem(STORE, JSON.stringify({ incidents, log, scope: role === "msp" ? scope : ALL, simCount } satisfies Saved)) }, [incidents, log, scope, role, simCount])

  // The terminal simulation can send a made-up incident into the sample incident list. It does not send any email.
  const reportSim = useCallback((r: { verdict: "Suspected relay" | "Verify PIN"; amount: number; action: string }) => {
    const n = simCount + 1
    const id = `SIM-${String(n).padStart(3, "0")}`
    const suspected = r.verdict === "Suspected relay"
    const incident: Incident = {
      id, ts: sessionIso(60 * (simCount + 1)), customer: CLIENT_ORG, site: "Main Store", terminal: "POS-001",
      type: suspected ? "Relay-like timing (simulated tap)" : "Unstable baseline (simulated tap)", verdict: r.verdict, status: "New",
      baselineMs: 46.9, windowMs: suspected ? 54.2 : 47.3, jumpZ: suspected ? undefined : 3.9,
      checks: checksOf(suspected ? ["Window-level random forest model", "Standard-deviation rule"] : []),
      notes: [{ at: stamp(), text: `Sent from the terminal simulation. Advice: ${r.action}. No payment data is sent to the console.` }],
    }
    setIncidents((list) => [incident, ...list]); setSimCount(n)
    audit(`Terminal simulation reported ${id}`)
    return id
  }, [simCount, audit])

  const resetDemo = () => {
    setIncidents(initialIncidents); setLog([]); setSimCount(0); setScopeRaw(role === "client" ? clientOrg : ALL); setFilters({}); setConfirmReset(false)
    toast("Demo data reset to the original sample")
  }

  const ctx: AppCtx = useMemo(() => ({ toast, planned, future, canEdit, audit, open, role, scope, setScope, filters, setFilter, reportSim }), [toast, planned, future, canEdit, audit, open, role, scope, setScope, filters, setFilter, reportSim])
  const ops: IncidentOps = { incidents, update }
  const openCount = incidents.filter((i) => inScope(i.customer, scope) && i.status !== "Resolved").length

  const body = (() => {
    switch (page) {
      case "overview": return <Overview {...ops} />
      case "incidents": return <Incidents {...ops} />
      case "readers": return <Terminals incidents={incidents} />
      case "terminal": return <TerminalDemo />
      case "research": return <Research />
      case "about": return <About />
      case "reports": return <ReportsFlow incidents={incidents} />
      case "settings": return <SettingsPage user={user as User} onSignOut={signOut} />
      case "integrations": return <IntegrationsPage />
      case "notifications": return <NotificationsPage />
      case "access": return <AccessPage />
    }
  })()

  if (user === undefined) return <main className="login-page"><p className="fine">Loading…</p></main>
  if (user === null) return <LoginPage onSignedIn={(signedIn) => { setUser(signedIn); setPage(landingPage(hideFuture, isProviderRole(signedIn.role) ? "msp" : "client")); setFilters({}) }} />
  return (
    <Ctx.Provider value={ctx}>
      <button type="button" className="skip-link" onClick={() => { const m = mainRef.current; m?.querySelector("h1")?.focus(); m?.scrollIntoView() }}>Skip to content</button>
      <div className={`shell ${collapsed ? "collapsed" : ""}`}>
        <aside className={`sidebar ${navOpen ? "open" : ""}`} aria-label="Primary">
          <div className="sidebar-top">
            <div className="brand"><img className="brand-icon" src="/favicon.svg" alt="" /><img className="logo" src="/proxima-wordmark-dark.svg" alt="Proxima" /></div>
            <button type="button" className="icon-button only-mobile" aria-label="Close menu" onClick={() => setNavOpen(false)}><Icon name="close" /></button>
            <button type="button" className="icon-button collapse-btn hide-mobile" aria-label={collapsed ? "Expand the sidebar" : "Collapse the sidebar"} aria-pressed={collapsed} title={collapsed ? "Expand the sidebar" : "Collapse the sidebar"} onClick={() => setCollapsed(!collapsed)}><Icon name="menu" /></button>
          </div>
          <nav aria-label="Sections">
            {NAV.map((g) => {
              const items = g.items.filter(visible)
              if (!items.length) return null
              return (
                <section className={`nav-tile ${!folded.includes(g.id) ? "open" : ""} ${items.some((i) => i.id === page) ? "has-current" : ""}`} key={g.id}>
                  <button type="button" className="nav-tile-head" aria-expanded={!folded.includes(g.id)} aria-controls={`nav-${g.id}`} onClick={() => toggleGroup(g.id)}>
                    <Icon name={g.icon} size={16} />
                    <span className="nav-tile-label">{g.label}</span>
                    {g.note && <small className="nav-note" title={SOURCE.sample[1]}>{g.note}</small>}
                    {folded.includes(g.id) && g.items.some((i) => i.id === "incidents") && openCount > 0 && <em className="count" aria-label={`${openCount} open incidents`}>{openCount}</em>}
                    <Icon name="sortDown" size={16} />
                  </button>
                  <div className="nav-tile-body" id={`nav-${g.id}`} inert={folded.includes(g.id)}>
                  <div className="nav-items">
                    {items.map((i) => (
                      <button key={i.id} type="button" className={page === i.id ? "active" : ""} aria-current={page === i.id ? "page" : undefined} onClick={() => open(i.id)}>
                        <Icon name={i.icon} />
                        <span>{role === "client" && i.clientLabel ? i.clientLabel : i.label}</span>
                        {i.id === "incidents" && openCount > 0 && <em className="count" aria-label={`${openCount} open`}>{openCount}</em>}
                      </button>
                    ))}
                  </div>
                  </div>
                </section>
              )
            })}
          </nav>
        </aside>
        {navOpen && <div className="scrim" onClick={() => setNavOpen(false)} />}

        <div className="main-col">
          <header className="topbar">
            <button type="button" className="icon-button only-mobile" aria-label="Open menu" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
            <Future><ScopeControl /></Future>
            <GlobalSearch incidents={incidents} />
            <div className="topbar-actions">
              <label className="hide-toggle" title={hideFuture ? "Showing the working prototype only. Turn off to see the full product vision, with sample data." : "Showing the full product vision. Everything marked Sample is made up and nothing is connected."}><input type="checkbox" role="switch" checked={hideFuture} onChange={(e) => setHideFuture(e.target.checked)} /><span className="hide-toggle-track" aria-hidden="true"><i /></span><span className="hide-toggle-text">Hide future work<small>{hideFuture ? "Prototype only" : "Full vision, sample data"}</small></span></label>
              <button type="button" className="icon-button" aria-label="Help and labels" title="Help and labels" onClick={() => setHelp(true)}><Icon name="help" /></button>
              <Future><Notifications incidents={incidents} /></Future>
              <UserMenu persona={persona} provider={provider} switchRole={switchRole} openHelp={() => setHelp(true)} onReset={() => setConfirmReset(true)} onSignOut={signOut}
                look={{ light: theme === "light", compact, toggleTheme: () => setTheme(theme === "light" ? "dark" : "light"), toggleCompact: () => setCompact(!compact) }} />
            </div>
          </header>
          {future && <div className="dev-banner" role="status"><b>Sample</b></div>}
          {provider && role === "client" && <div className="scope-banner" role="status"><span>Viewing as a merchant (preview): <select aria-label="Merchant to preview" value={scope} onChange={(e) => setScope(e.target.value)}>{customerNames.map((c) => <option key={c} value={c}>{c}</option>)}</select></span><button type="button" onClick={() => switchRole("msp")}>Back to MSP</button></div>}
          {future && role === "msp" && scope !== ALL && <div className="scope-banner" role="status"><span>Showing <b>{scope}</b> only. Every page, count and export is filtered.</span><button type="button" onClick={() => setScope(ALL)}>Show all merchants</button></div>}
          <main id="main" ref={mainRef} className="content" key={page + role}><PageErrorBoundary onReset={resetDemo}>{body}</PageErrorBoundary></main>
        </div>
      </div>

      <div className="toasts" aria-live="polite" role="status">
        {toasts.map((t) => (
          <div className={`toast ${t.kind ?? ""}`} key={t.id}>
            <Icon name={t.kind === "error" ? "warning" : "check"} size={16} /><span>{t.msg}</span>
            {t.action && <button type="button" onClick={() => { t.action!.run(); setToasts((x) => x.filter((y) => y.id !== t.id)) }}>{t.action.label}</button>}
            <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}><Icon name="close" size={14} /></button>
          </div>
        ))}
      </div>

      {plannedId && (
        <Modal title={roadmapItem(plannedId).name} onClose={() => setPlannedId(null)} actions={<Button primary onClick={() => setPlannedId(null)}>Close</Button>}>
          <p className="body">Designed, not built, so nothing was changed.</p>
          <RoadmapDetail item={roadmapItem(plannedId)} />
        </Modal>
      )}
      {help && <HelpModal onClose={() => setHelp(false)} />}
      {confirmReset && (
        <Modal title="Reset demo data?" onClose={() => setConfirmReset(false)} actions={<><Button onClick={() => setConfirmReset(false)}>Cancel</Button><Button danger primary onClick={resetDemo}>Reset demo data</Button></>}>
          <p className="body">This restores the original sample incidents and clears your notes, status changes, simulated reports and the session audit log. It can't be undone.</p>
        </Modal>
      )}
    </Ctx.Provider>
  )
}

function ScopeControl() {
  const { role, scope, setScope } = useApp()
  if (role === "client") return <div className="scope"><span>Organization</span><strong>{scope}</strong></div>
  return (
    <label className="scope">
      <span>Merchant scope</span>
      <select value={scope} onChange={(e) => setScope(e.target.value)}>
        {[ALL, ...customerNames].map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  )
}

function GlobalSearch({ incidents }: { incidents: Incident[] }) {
  const { open, scope, role, future } = useApp()
  const [q, setQ] = useState("")
  const [show, setShow] = useState(false)
  const [idx, setIdx] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); input.current?.focus() }
      void t
    }
    const down = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setShow(false) }
    document.addEventListener("keydown", key); document.addEventListener("mousedown", down)
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", down) }
  }, [])

  const results = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return []
    const out: { icon: IconName; label: string; sub: string; go: () => void }[] = []
    if (future) incidents.filter((i) => inScope(i.customer, scope) && [i.id, i.terminal, i.site, i.customer, i.type].join(" ").toLowerCase().includes(s))
      .forEach((i) => out.push({ icon: "shield", label: i.id, sub: `${i.type} · ${i.terminal} · ${i.status}`, go: () => open("incidents", { status: "all", id: i.id }) }))
    if (future) readers.filter((r) => inScope(r.customer, scope) && [r.id, r.site, r.customer].join(" ").toLowerCase().includes(s))
      .forEach((r) => out.push({ icon: "reader", label: r.id, sub: `${r.site} · ${r.connectivity}`, go: () => open("readers", { id: r.id }) }))
    ALL_ITEMS.filter((p) => (role === "msp" || !p.mspOnly) && (future || !p.future) && p.label.toLowerCase().includes(s))
      .forEach((p) => out.push({ icon: p.icon, label: p.label, sub: "Go to page", go: () => open(p.id) }))
    return out.slice(0, 8)
  }, [q, incidents, scope, role, open, future])

  const pick = (k: number) => { results[k]?.go(); setQ(""); setShow(false); input.current?.blur() }
  return (
    <div className="global-search" ref={wrap}>
      <Icon name="search" size={16} />
      <input ref={input} value={q} placeholder={future ? "Search pages, incidents, terminals" : "Search pages"} aria-label="Search" role="combobox" aria-expanded={show && !!q} aria-controls="search-results" aria-activedescendant={results[idx] ? `sr-${idx}` : undefined}
        onFocus={() => setShow(true)} onChange={(e) => { setQ(e.target.value); setIdx(0); setShow(true) }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(i + 1, results.length - 1)) }
          if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)) }
          if (e.key === "Enter") pick(idx)
          if (e.key === "Escape") { setQ(""); setShow(false) }
        }} />
      <kbd aria-hidden="true">Ctrl K</kbd>
      {show && q && (
        <ul id="search-results" role="listbox" className="search-results">
          {results.length ? results.map((r, k) => (
            <li key={r.label + k} id={`sr-${k}`} role="option" aria-selected={k === idx} className={k === idx ? "on" : ""} onMouseEnter={() => setIdx(k)} onMouseDown={(e) => { e.preventDefault(); pick(k) }}>
              <Icon name={r.icon} size={16} /><span><b>{r.label}</b><small>{r.sub}</small></span>
            </li>
          )) : <li className="none">No matches for "{q}".</li>}
        </ul>
      )}
    </div>
  )
}

function Notifications({ incidents }: { incidents: Incident[] }) {
  const { open, scope } = useApp()
  const pop = usePopover()
  const [read, setRead] = useState<string[]>([])
  const { role } = useApp()
  const items = [
    ...(role === "msp" ? incidents.filter((i) => inScope(i.customer, scope) && i.escalated && i.status !== "Resolved").map((i) => ({ id: i.id + "-esc", icon: "bell" as IconName, tone: "blue", title: `Merchant asked for review · ${i.id}`, sub: `${i.customer} · ${i.terminal}`, go: () => open("incidents", { status: "all", id: i.id }) })) : []),
    ...incidents.filter((i) => inScope(i.customer, scope) && i.status === "New").map((i) => ({ id: i.id, icon: (i.verdict === "Suspected relay" ? "warning" : "help") as IconName, tone: i.verdict === "Suspected relay" ? "red" : "amber", title: `${i.verdict} detection on ${i.terminal}`, sub: `${i.site} · ${fmtTime(i.ts)}`, go: () => open("incidents", { status: "all", id: i.id }) })),
    ...readers.filter((r) => inScope(r.customer, scope) && r.connectivity === "Offline").map((r) => ({ id: r.id, icon: "close" as IconName, tone: "red", title: `${r.id} disconnected`, sub: `${r.site} · last report ${lastReport(r)}`, go: () => open("readers", { id: r.id }) })),
  ]
  const unread = items.filter((i) => !read.includes(i.id)).length
  return (
    <div className="popover-wrap" ref={pop.ref}>
      <button type="button" className="icon-button" aria-label={`Notifications, ${unread} unread`} aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <Icon name="bell" />{unread > 0 && <em className="dot-count">{unread}</em>}
      </button>
      {pop.open && (
        <div className="popover notif" role="dialog" aria-label="Notifications">
          <header><b>Notifications</b><SourceTag kind="sample" /><button type="button" className="text-btn" disabled={!unread} onClick={() => setRead(items.map((i) => i.id))}>Mark all read</button></header>
          {items.length ? items.map((n) => (
            <button type="button" key={n.id} className={`notif-item ${read.includes(n.id) ? "read" : ""}`} onClick={() => { setRead((r) => [...r, n.id]); pop.setOpen(false); n.go() }}>
              <span className={`ico ${n.tone}`}><Icon name={n.icon} size={16} /></span>
              <span><b>{n.title}</b><small>{n.sub}</small></span>
              {!read.includes(n.id) && <i className="unread-dot" aria-label="Unread" />}
            </button>
          )) : <p className="popover-empty">You're up to date. New detections and disconnected terminals will appear here.</p>}
        </div>
      )}
    </div>
  )
}

function UserMenu({ persona, provider, switchRole, openHelp, onReset, onSignOut, look }: { persona: { name: string; initials: string; title: string }; provider: boolean; switchRole: (r: Role, org?: string) => void; openHelp: () => void; onReset: () => void; onSignOut: () => void; look: { light: boolean; compact: boolean; toggleTheme: () => void; toggleCompact: () => void } }) {
  const { role, open, future, scope } = useApp()
  const pop = usePopover()
  const item = (label: string, icon: IconName, fn: () => void) => <button type="button" role="menuitem" onClick={() => { pop.setOpen(false); fn() }}><Icon name={icon} size={16} />{label}</button>
  return (
    <div className="popover-wrap" ref={pop.ref}>
      <button type="button" className="user-btn" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <span className="avatar">{persona.initials}</span><span className="user-name">{persona.name}</span><Icon name="sortDown" size={14} />
      </button>
      {pop.open && (
        <div className="popover menu" role="menu">
          <div className="menu-head"><b>{persona.name}</b><small>{persona.title}</small></div>
          {provider && future && item(role === "msp" ? "View as merchant" : "Back to the MSP portal", "customers", () => role === "msp" ? switchRole("client", scope !== ALL ? scope : undefined) : switchRole("msp"))}
          {item("Settings", "lock", () => open("settings"))}
          {item(look.light ? "Dark theme" : "Light theme (for projectors)", "square", look.toggleTheme)}
          {item(look.compact ? "Comfortable tables" : "Compact tables", "list", look.toggleCompact)}
          {item("Help and keyboard shortcuts", "help", openHelp)}
          {future && item("Reset sample data", "refund", onReset)}
          <hr />
          {item("Sign out", "back", onSignOut)}
        </div>
      )}
    </div>
  )
}

function HelpModal({ onClose }: { onClose: () => void }) {
  const { future } = useApp()
  return (
    <Modal title="Help and labels" onClose={onClose} actions={<Button primary onClick={onClose}>Close</Button>}>
      <div className="help-grid">
        <p className="body">The labels, the verdicts and the checks are explained on the About page.</p>
        <h3>Hide future work</h3>
        <p className="body">On (the default): only the working prototype is shown: Live detection, the evidence pages, About and Settings. Off: the full intended product is shown as well, designed with made-up sample data. Nothing on those pages is connected to a terminal or a tool.</p>
        <h3>Keyboard</h3>
        <dl className="kv">
          <div><dt><kbd>Ctrl</kbd> + <kbd>K</kbd></dt><dd>Focus search</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>Close a panel, dialog or menu</dd></div>
          <div><dt><kbd>J</kbd> <kbd>K</kbd></dt><dd>Next / previous incident while a panel is open</dd></div>
          <div><dt><kbd>Ctrl</kbd> + <kbd>Enter</kbd></dt><dd>Add the note you're typing</dd></div>
        </dl>
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ shared bits */


function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  )
}

// "4 min ago" from the sample snapshot time (the sample data is one fixed moment)
// a short clock time of the sample (never "x min ago", which would look live)
function ago(ts: string) {
  return new Date(ts).toLocaleString("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
}
const ageMinutes = (ts: string) => Math.round((new Date(SNAPSHOT).getTime() - new Date(ts).getTime()) / 60000)
const silentFor = (seconds: number) => (seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${Math.round(seconds / 3600)} h`)

function TableEmpty({ cols, text, onClear }: { cols: number; text: string; onClear?: () => void }) {
  return <tr><td colSpan={cols}><div className="table-empty"><Icon name="search" size={20} /><b>{text}</b>{onClear && <button type="button" className="text-btn" onClick={onClear}>Clear filters</button>}</div></td></tr>
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return <label className="select"><span className="sr-only">{label}</span><select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
}

function SearchField({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="search-field">
      <Icon name="search" size={16} />
      <input value={value} placeholder={placeholder} aria-label={placeholder} onChange={(e) => onChange(e.target.value)} />
      {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")}><Icon name="close" size={14} /></button>}
    </label>
  )
}


// What one designed feature needs first (the old roadmap entry, shown as a short note).
function RoadmapDetail({ item }: { item: RoadmapItem }) {
  return (
    <dl className="kv roadmap-kv">
      <div><dt>What it does</dt><dd>{item.purpose}</dd></div>
      <div><dt>{item.status === "dropped" ? "Why not" : "Why it is needed"}</dt><dd>{item.why}</dd></div>
      <div><dt>To build</dt><dd>{item.todo}</dd></div>
      <div><dt>Depends on</dt><dd>{item.depends}</dd></div>
      {item.notes && <div><dt>Notes</dt><dd>{item.notes}</dd></div>}
    </dl>
  )
}

/* ------------------------------------------------------------------ dashboard */

function Overview({ incidents }: IncidentOps) {
  const { scope, setScope, open, role, toast, audit } = useApp()
  const rs = readers.filter((r) => inScope(r.customer, scope))
  const inc = incidents.filter((i) => inScope(i.customer, scope))
  const openInc = inc.filter((i) => i.status !== "Resolved")
  const openRelays = openInc.filter((i) => i.verdict === "Suspected relay")
  const offline = rs.filter((r) => r.connectivity === "Offline")
  const degraded = rs.filter((r) => r.agent === "Degraded")
  const recent = [...inc].sort((a, b) => b.ts.localeCompare(a.ts)).slice(0, 5)
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
  // one sentence that says how things stand, most serious first
  const status: [string, string] = openRelays.length ? ["red", `${plural(openRelays.length, "suspected relay")} waiting for review`]
    : offline.length ? ["amber", `${plural(offline.length, "terminal")} not reporting`]
    : openInc.length ? ["amber", `${plural(openInc.length, "open incident")}`] : ["green", "Nothing needs attention"]

  // two queues: the security queue (Suspected relay) and the terminal checks queue (Verify PIN and terminal health)
  const securityQueue = [
    ...(role === "msp" ? openInc.filter((i) => i.escalated).map((i) => ({ k: i.id + "r", icon: "bell" as IconName, tone: "blue", title: `Merchant asked for review · ${i.id}`, sub: `${i.customer} · ${i.terminal}`, go: () => open("incidents", { status: "all", id: i.id }) })) : []),
    ...openRelays.map((i) => ({ k: i.id, icon: "warning" as IconName, tone: "red", title: `Suspected relay on ${i.terminal}`, sub: `${i.site} · ${i.status} · ${ago(i.ts)}`, go: () => open("incidents", { status: "all", id: i.id }) })),
  ]
  const terminalQueue = [
    ...offline.map((r) => ({ k: r.id, icon: "close" as IconName, tone: "red", title: `${r.id} is not reporting`, sub: `${r.site} · silent for ${silentFor(r.lastSec)} · taps are not checked`, go: () => open("readers", { id: r.id }) })),
    ...degraded.map((r) => ({ k: r.id + "d", icon: "warning" as IconName, tone: "amber", title: `${r.id} is measuring poorly`, sub: `${r.site} · its verdicts may be less reliable`, go: () => open("readers", { id: r.id }) })),
    ...openInc.filter((i) => i.verdict === "Verify PIN").map((i) => ({ k: i.id, icon: "help" as IconName, tone: "amber", title: `Verify PIN on ${i.terminal}`, sub: `${i.site} · ${i.status} · ${ago(i.ts)}`, go: () => open("incidents", { status: "all", id: i.id }) })),
  ]
  // worst first: open relays, then open incidents, then terminals not reporting
  const perCustomer = customerNames.map((c) => {
    const cr = readers.filter((r) => r.customer === c)
    return { c, online: cr.filter((r) => r.connectivity === "Online").length, total: cr.length, open: incidents.filter((i) => i.customer === c && i.status !== "Resolved").length, relays: incidents.filter((i) => i.customer === c && i.status !== "Resolved" && i.verdict === "Suspected relay").length }
  }).sort((x, y) => y.relays - x.relays || y.open - x.open || (x.online / x.total) - (y.online / y.total))

  // flagged taps per day for the 7 days up to the sample snapshot, counted from the incident list
  const dayStart = (daysBack: number) => new Date(new Date(SNAPSHOT).getFullYear(), new Date(SNAPSHOT).getMonth(), new Date(SNAPSHOT).getDate() - daysBack).getTime()
  const flaggedPerDay = Array.from({ length: 7 }, (_, k) => {
    const from = dayStart(6 - k), to = from + 86400000
    const inDay = inc.filter((i) => { const t = new Date(i.ts).getTime(); return t >= from && t < to })
    return { label: new Date(from).toLocaleDateString("en", { day: "numeric", month: "short" }), relay: inDay.filter((i) => i.verdict === "Suspected relay").length, verify: inDay.filter((i) => i.verdict === "Verify PIN").length }
  })
  const busiestDay = Math.max(1, ...flaggedPerDay.map((d) => d.relay + d.verify))

  const securityRows = openRelays.slice().sort((x, y) => y.ts.localeCompare(x.ts))

  const exportView = () => {
    downloadFile("SAMPLE_proxima-dashboard.csv", toCsv([["SAMPLE DATA - Proxima dashboard", scope, SNAPSHOT_LABEL], [], ["Open incidents", openInc.length], ["Open suspected relays", openRelays.length], ["Terminals", rs.length], ["Terminals not reporting", offline.length]]))
    audit("Exported dashboard"); toast("Dashboard exported as CSV")
  }

  return (
    <>
      <PageHeader title={role === "client" ? "Overview" : "Dashboard"} source="sample" description={`${role === "msp" ? "What needs attention across your merchants." : `Security and terminal status for ${scope}`} · Sample snapshot of ${SNAPSHOT_LABEL}. No genuine-tap counts are shown: they would be invented numbers.`}
        actions={<Button icon="download" onClick={exportView}>Export CSV</Button>} />
      <p className={`status-line ${status[0]}`} role="status"><i aria-hidden="true" />{status[1]}</p>
      <div className="kpi-circles">
        <button type="button" className="kpi-circle red" onClick={() => open("incidents", { status: "open", verdict: "Suspected relay" })}>
          <Ring size={200} value={openRelays.length} total={openInc.length} tone="red" label={`${openRelays.length} of ${openInc.length} open incidents are suspected relays`}>
            <span className="kc-inner"><span className="kc-label"><Icon name="warning" size={14} />Suspected relays</span><b className="kc-value"><Count value={openRelays.length} /></b><small>of {openInc.length} open · Priority 1</small></span>
          </Ring>
        </button>
        <button type="button" className="kpi-circle " onClick={() => open("incidents", { status: "open" })}>
          <Ring size={200} value={openInc.length} total={inc.length} tone="violet" label={`${openInc.length} of ${inc.length} incidents are open`}>
            <span className="kc-inner"><span className="kc-label"><Icon name="shield" size={14} />Open incidents</span><b className="kc-value"><Count value={openInc.length} /></b><small>of {inc.length} incidents · {openInc.filter((i) => i.status === "New").length} new</small></span>
          </Ring>
        </button>
        <button type="button" className="kpi-circle " onClick={() => open("incidents", { status: "open", verdict: "Verify PIN" })}>
          <Ring size={200} value={openInc.filter((i) => i.verdict === "Verify PIN").length} total={openInc.length} tone="amber" label={`${openInc.filter((i) => i.verdict === "Verify PIN").length} of ${openInc.length} open incidents are Verify PIN`}>
            <span className="kc-inner"><span className="kc-label"><Icon name="help" size={14} />Verify PIN</span><b className="kc-value"><Count value={openInc.filter((i) => i.verdict === "Verify PIN").length} /></b><small>of {openInc.length} open · Priority 2</small></span>
          </Ring>
        </button>
        <button type="button" className="kpi-circle " onClick={() => open("readers", offline.length ? { connectivity: "Offline" } : {})}>
          <Ring size={200} value={rs.length - offline.length} total={rs.length} tone="teal" label={`${rs.length - offline.length} of ${rs.length} terminals are reporting`}>
            <span className="kc-inner"><span className="kc-label"><Icon name="reader" size={14} />Terminals reporting</span><b className="kc-value"><Count value={rs.length - offline.length} /></b><small>of {rs.length}{offline.length ? ` · ${offline.length} down` : ""}</small></span>
          </Ring>
        </button>
      </div>

      <div className="dash-main">
        <div className="dash-stack">
        <section className="panel dash-queue">
          <div className="panel-head"><div><h2>Security queue</h2><p>Suspected relays waiting for review, newest first.</p></div><Button small onClick={() => open("incidents", { status: "open" })}>All incidents</Button></div>
          {securityRows.length ? (
            <ul className="queue">
              {securityRows.slice(0, 6).map((i) => (
                <li key={i.id}>
                  <button type="button" onClick={() => open("incidents", { status: "all", id: i.id })}>
                    <PriorityLabel value={priorityOf(i)} />
                    <span className="q-main"><b>{i.type}</b><small className="mono">{i.id} · {i.terminal}</small></span>
                    <span className="q-meta">{role === "msp" ? i.customer : i.site}<small>{role === "msp" ? i.site : fmtTime(i.ts)}</small></span>
                    <span className="q-status"><StatusBadge value={i.status} />{i.assignee ? <span className="q-owner" title={`Owner: ${i.assignee}`}>{initials(i.assignee)}</span> : <Badge tone="amber">Unassigned</Badge>}{i.escalated && <Badge tone="blue"><Icon name="bell" size={12} />Review requested</Badge>}</span>
                    <span className={`q-time ${ageMinutes(i.ts) > 120 ? "aged" : ""}`} title={ageMinutes(i.ts) > 120 ? "Open for more than 2 hours" : undefined}>{ago(i.ts)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon="check" title="Nothing waiting" text="Suspected relays appear here." />}
        </section>
        <section className="panel panel-pad dash-chart">
          <div className="panel-head"><div><h2>Flagged taps, last 7 days</h2><p>Counted from the sample incident list. Genuine taps are not counted.</p></div></div>
          <div className="mini-chart" role="group" aria-label="Flagged taps per day, last 7 days">
            <div className="bars">
              {flaggedPerDay.map((d) => (
                <div className="bar-col" key={d.label} tabIndex={0} aria-label={`${d.label}: ${d.relay} Suspected relay, ${d.verify} Verify PIN`}>
                  <span className="bar-count">{d.relay + d.verify}</span>
                  <div className="bar" style={{ height: `${Math.max(4, ((d.relay + d.verify) / busiestDay) * 70)}%` }}>
                    <i className="relay" style={{ height: `${d.relay + d.verify ? (d.relay / (d.relay + d.verify)) * 100 : 0}%` }} />
                    <i className="verify" style={{ height: `${d.relay + d.verify ? (d.verify / (d.relay + d.verify)) * 100 : 0}%` }} />
                  </div>
                  <span className="bar-label">{d.label}</span>
                </div>
              ))}
            </div>
            <div className="legend"><span><i className="sw sus" />Suspected relay</span><span><i className="sw inc" />Verify PIN</span></div>
          </div>
        </section>
        </div>
        <section className="panel dash-side">
          <div className="panel-head"><div><h2>Terminal checks</h2><p>Connection and measuring problems, and Verify PIN results.</p></div></div>
          {terminalQueue.length ? (
            <div className="attention">
              {terminalQueue.slice(0, 6).map((a) => (
                <button type="button" key={a.k} onClick={a.go}>
                  <span className={`ico ${a.tone}`}><Icon name={a.icon} size={16} /></span>
                  <span><b>{a.title}</b><small>{a.sub}</small></span>
                  <Icon name="chevron" size={16} />
                </button>
              ))}
            </div>
          ) : <EmptyState icon="check" title="Nothing waiting" text="Terminal problems appear here." />}
        </section>
      </div>

      <div className={`dash-lower ${role === "msp" && scope === ALL ? "" : "solo"}`}>

      {role === "msp" && scope === ALL && <section className="panel table-panel">
        <div className="panel-head"><div><h2>Merchants</h2><p>Select a merchant to see only their sites and terminals.</p></div></div>
        <div className="table-wrap"><table className="table">
          <caption>Merchants, worst first</caption>
          <thead><tr><th>Merchant</th><th>Terminals reporting</th><th className="num">Open incidents</th><th>To review</th></tr></thead>
          <tbody>{perCustomer.map((r) => (
            <tr key={r.c} className="clickable" onClick={() => setScope(r.c)}>
              <td><button type="button" className="link" onClick={(e) => { e.stopPropagation(); setScope(r.c) }}>{r.c}</button></td>
              <td><span className="mono">{r.online} of {r.total}</span> <span className="bar"><i style={{ width: `${(r.online / r.total) * 100}%` }} /></span></td>
              <td className="mono num">{r.open}</td>
              <td>{r.relays ? <Badge tone="red"><Icon name="warning" size={12} />{r.relays}</Badge> : <span className="muted">None</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      </section>}
      <TerminalMap terminals={rs} selectedId="" onSelect={(id) => open("readers", { id })} />

      </div>
    </>
  )
}

/* ------------------------------------------------------------------ incidents */

// Saved views: a name plus the incident filters at the time. They are kept in this browser only (localStorage), so they are never sent anywhere.
type SavedView = { name: string; filters: Record<string, string> }
const VIEW_FILTER_KEYS = ["status", "q", "verdict", "customer", "assignee", "escalated"]
const SAVED_VIEWS_KEY = "proxima_saved_incident_views"

function readSavedViews(): SavedView[] {
  try {
    const stored = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY) || "[]")
    return Array.isArray(stored) ? stored.filter((view) => view && typeof view.name === "string" && view.filters) : []
  } catch {
    return []   // storage blocked or unreadable: start with no saved views
  }
}

function writeSavedViews(views: SavedView[]) {
  try { localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(views)) } catch { /* storage blocked: the views last until the page is closed */ }
}

function Incidents({ incidents, update }: IncidentOps) {
  const { role, scope, filters, setFilter, open, toast, audit } = useApp()
  const [savedViews, setSavedViews] = useState<SavedView[]>(readSavedViews)
  const [viewName, setViewName] = useState("")
  const [pickedView, setPickedView] = useState("")
  const status = filters.status || "open"
  const q = filters.q || ""
  const [resolving, setResolving] = useState<Incident | null>(null)
  const [bulkResolve, setBulkResolve] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const msp = role === "msp"
  const scoped = incidents.filter((i) => inScope(i.customer, scope))
  const count = (s: string) => scoped.filter((i) => s === "all" || (s === "open" ? i.status !== "Resolved" : i.status === s)).length
  const rows = scoped.filter((i) =>
    (status === "all" || (status === "open" ? i.status !== "Resolved" : i.status === status)) &&
    (!filters.verdict || i.verdict === filters.verdict) &&
    (!filters.customer || i.customer === filters.customer) &&
    (!filters.assignee || (filters.assignee === "me" ? i.assignee === ME : filters.assignee === "none" ? !i.assignee : i.assignee === filters.assignee)) &&
    (!filters.escalated || !!i.escalated) &&
    (!q || [i.id, i.terminal, i.site, i.customer, i.type].join(" ").toLowerCase().includes(q.toLowerCase())))
  const t = useTable(rows, { id: (r) => r.id, ts: (r) => r.ts, customer: (r) => r.customer, terminal: (r) => r.terminal, priority: (r) => priorityOf(r), verdict: (r) => r.verdict, status: (r) => r.status, assignee: (r) => r.assignee || "~" }, "ts", "desc", 8)
  // Selection only counts rows still visible under the current filters.
  const sel = picked.filter((id) => t.all.some((r) => r.id === id))
  const selRows = t.all.filter((r) => sel.includes(r.id))
  const pageIds = t.rows.map((r) => r.id)
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => sel.includes(id))
  const someOnPage = pageIds.some((id) => sel.includes(id))
  const togglePick = (id: string) => setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id])
  const togglePage = () => setPicked((p) => allOnPage ? p.filter((id) => !pageIds.includes(id)) : [...new Set([...p, ...pageIds])])
  const escalatedCount = scoped.filter((i) => i.escalated && i.status !== "Resolved").length
  const plural = (n: number) => `${n} incident${n === 1 ? "" : "s"}`
  const bulkAssign = () => {
    const prev = selRows.map((r) => [r.id, r.assignee] as const)
    selRows.forEach((r) => r.assignee !== ME && update(r.id, { assignee: ME }, "assigned the incident to themselves."))
    audit(`Assigned ${plural(selRows.length)} to ${ME}`)
    toast(`${plural(selRows.length)} assigned to you`, { label: "Undo", run: () => prev.forEach(([id, a]) => update(id, { assignee: a }, "undid the assignment.")) })
  }
  const bulkStart = () => {
    const ids = selRows.filter((r) => r.status === "New").map((r) => r.id)
    ids.forEach((id) => update(id, { status: "Investigating", assignee: incidents.find((x) => x.id === id)?.assignee ?? ME }, "started the investigation."))
    audit(`Started investigation on ${plural(ids.length)}`)
    toast(`${plural(ids.length)} moved to Investigating`, { label: "Undo", run: () => ids.forEach((id) => update(id, { status: "New" }, "undid start of investigation.")) })
  }
  const exportRows = (list: Incident[], name: string) => {
    downloadFile(name, toCsv([["SAMPLE DATA"], ["ID", "Time", "Merchant", "Site", "Terminal", "Type", "Priority", "Verdict", "Status", "Classification", "Assignee", "Merchant review requested", "Baseline PPSE ms", "Window PPSE ms", "Baseline jump score"], ...list.map((i) => [i.id, i.ts, i.customer, i.site, i.terminal, i.type, priorityOf(i), i.verdict, i.status, i.classification || "", i.assignee || "", i.escalated ? "Yes" : "No", i.baselineMs, i.windowMs, i.jumpZ ?? ""])]))
    audit(`Exported ${plural(list.length)}`); toast(`${plural(list.length)} exported as CSV`)
  }
  const selected = incidents.find((i) => i.id === filters.id)
  // Previous/next follow the current tab, filters and sort. If the open incident leaves the list
  // (e.g. resolved while on "Open"), "next" is whatever moved into its slot.
  const order = t.all.map((r) => r.id)
  const lastIdx = useRef(0)
  const curIdx = filters.id ? order.indexOf(filters.id) : -1
  if (curIdx >= 0) lastIdx.current = curIdx
  const prevId = curIdx >= 0 ? order[curIdx - 1] : order[Math.min(lastIdx.current, order.length) - 1]
  const nextId = curIdx >= 0 ? order[curIdx + 1] : order[lastIdx.current]
  const hasFilters = !!(filters.verdict || filters.customer || filters.assignee || filters.escalated || q)
  const clear = () => { ["verdict", "customer", "assignee", "escalated", "q"].forEach((k) => setFilter(k, "")) }
  const saveView = () => {
    const name = viewName.trim().slice(0, 40)
    if (!name) return
    const snapshot: Record<string, string> = { status }   // the open tab is part of the view, even when it is the default
    VIEW_FILTER_KEYS.forEach((key) => { if (key !== "status" && filters[key]) snapshot[key] = filters[key] })
    const updated = [...savedViews.filter((view) => view.name !== name), { name, filters: snapshot }]
    setSavedViews(updated); writeSavedViews(updated); setPickedView(name); setViewName("")
    audit(`Saved incident view "${name}"`); toast(`View "${name}" saved`)
  }
  const applyView = (name: string) => {
    const view = savedViews.find((saved) => saved.name === name)
    if (!view) return
    VIEW_FILTER_KEYS.forEach((key) => setFilter(key, view.filters[key] || ""))
  }
  const deleteView = () => {
    const updated = savedViews.filter((view) => view.name !== pickedView)
    setSavedViews(updated); writeSavedViews(updated)
    audit(`Deleted incident view "${pickedView}"`); toast(`View "${pickedView}" deleted`); setPickedView("")
  }
  const exportCsv = () => exportRows(rows, "proxima-incidents.csv")
  const start = (i: Incident) => { update(i.id, { status: "Investigating", assignee: i.assignee ?? ME }, "started the investigation."); audit(`Started investigation ${i.id}`); toast(`${i.id} moved to Investigating`, { label: "Undo", run: () => { update(i.id, { status: "New" }, "undid start of investigation."); audit(`Undid start of investigation ${i.id}`) } }) }
  const reopen = (i: Incident) => { update(i.id, { status: "Investigating", classification: undefined }, "reopened the incident."); audit(`Reopened ${i.id}`); toast(`${i.id} reopened`) }

  return (
    <>
      <PageHeader title="Incidents" source="sample" description={`Taps the detector flagged. Review the evidence, investigate, then resolve. ${PRIORITY_RULE}`}
        actions={<Button icon="download" onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>} />
      <div className="tabs" role="tablist" aria-label="Status">
        {([["open", "Open"], ["New", "New"], ["Investigating", "Investigating"], ["Resolved", "Resolved"], ["all", "All"]] as const).map(([v, l]) => (
          <button key={v} type="button" role="tab" aria-selected={status === v} className={status === v ? "on" : ""} onClick={() => setFilter("status", v)}>{l}<span>{count(v)}</span></button>
        ))}
      </div>
      <div className="filter-bar">
        <SearchField value={q} onChange={(v) => setFilter("q", v)} placeholder="Search incident, terminal or site" />
        {role === "msp" && scope === ALL && <Select label="Merchant" value={filters.customer || ""} onChange={(v) => setFilter("customer", v)} options={[["", "All merchants"], ...customerNames.map((c) => [c, c] as [string, string])]} />}
        <Select label="Verdict" value={filters.verdict || ""} onChange={(v) => setFilter("verdict", v)} options={[["", "All verdicts"], ["Suspected relay", "Suspected relay"], ["Verify PIN", "Verify PIN"], ["Genuine", "Genuine"]]} />
        {msp && <Select label="Assignee" value={filters.assignee || ""} onChange={(v) => setFilter("assignee", v)} options={[["", "Any assignee"], ["me", "Assigned to me"], ["none", "Unassigned"], ...ANALYSTS.filter((a) => a !== ME).map((a) => [a, a] as [string, string])]} />}
        {msp && (escalatedCount > 0 || filters.escalated) && <button type="button" className={`chip-toggle ${filters.escalated ? "on" : ""}`} aria-pressed={!!filters.escalated} onClick={() => setFilter("escalated", filters.escalated ? "" : "1")}><Icon name="bell" size={14} />Merchant review requested<b>{escalatedCount}</b></button>}
        {hasFilters && <button type="button" className="text-btn" onClick={clear}>Clear filters</button>}
        {savedViews.length > 0 && <Select label="Saved views" value={pickedView} onChange={(v) => { setPickedView(v); if (v) applyView(v) }} options={[["", "Saved views"], ...savedViews.map((view) => [view.name, view.name] as [string, string])]} />}
        {pickedView && <button type="button" className="text-btn" onClick={deleteView}>Delete view</button>}
        <label className="search-field saved-view-name">
          <input value={viewName} placeholder="Name this view" aria-label="Name for the saved view" maxLength={40} onChange={(e) => setViewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") saveView() }} />
        </label>
        <Button small onClick={saveView} disabled={!viewName.trim()}>Save view</Button>
      </div>
      {msp && sel.length > 0 && (
        <div className="bulk-bar" role="region" aria-label="Bulk actions">
          <b>{sel.length} selected</b>
          <Button small icon="users" onClick={bulkAssign} disabled={selRows.every((r) => r.assignee === ME)}>Assign to me</Button>
          <Button small icon="clock" onClick={bulkStart} disabled={!selRows.some((r) => r.status === "New")}>Start investigation{selRows.some((r) => r.status === "New") ? ` (${selRows.filter((r) => r.status === "New").length})` : ""}</Button>
          <Button small icon="check" onClick={() => setBulkResolve(true)} disabled={!selRows.some((r) => r.status !== "Resolved")}>Resolve…</Button>
          <Button small icon="download" onClick={() => exportRows(selRows, "proxima-incidents-selected.csv")}>Export selected</Button>
          <button type="button" className="text-btn" onClick={() => setPicked([])}>Clear selection</button>
        </div>
      )}
      <section className="panel table-panel">
        <div className="table-wrap tall">
          <table className="table">
            <thead><tr>
              {msp && <th scope="col" className="check-col"><input type="checkbox" aria-label="Select all incidents on this page" checked={allOnPage} ref={(el) => { if (el) el.indeterminate = someOnPage && !allOnPage }} onChange={togglePage} disabled={!pageIds.length} /></th>}
              <Th label="Incident" k="id" t={t} /><Th label="Time" k="ts" t={t} />{role === "msp" && <Th label="Merchant" k="customer" t={t} className="col-wide" />}
              <Th label="Terminal" k="terminal" t={t} /><Th label="Priority" k="priority" t={t} /><Th label="Verdict" k="verdict" t={t} /><Th label="Status" k="status" t={t} />{msp && <Th label="Owner" k="assignee" t={t} />}
            </tr></thead>
            <tbody>
              {t.rows.length ? t.rows.map((i) => (
                <tr key={i.id} className={`clickable ${filters.id === i.id ? "selected" : ""} ${sel.includes(i.id) ? "picked" : ""}`} onClick={() => setFilter("id", i.id)}>
                  {msp && <td className="check-col" onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${i.id}`} checked={sel.includes(i.id)} onChange={() => togglePick(i.id)} /></td>}
                  <td><button type="button" className="link mono" onClick={(e) => { e.stopPropagation(); setFilter("id", i.id) }}>{i.id}</button><small>{i.type}</small>{i.escalated && i.status !== "Resolved" && <span className="esc-tag"><Icon name="bell" size={12} />Merchant review</span>}</td>
                  <td className="t-time"><span className="mono">{fmtTime(i.ts).split(" · ")[0]}</span><span className="mono t-clock">{fmtTime(i.ts).split(" · ")[1]}</span></td>
                  {role === "msp" && <td className="col-wide">{i.customer}</td>}
                  <td><span className="mono">{i.terminal}</span><small>{i.site}</small>{role === "msp" && <small className="col-narrow">{i.customer}</small>}</td>
                  <td><PriorityLabel value={priorityOf(i)} /></td>
                  <td><StatusBadge value={i.verdict} /></td>
                  <td><StatusBadge value={i.status} />{i.classification && <small>{i.classification}</small>}</td>
                  {msp && <td>{i.assignee ? <span className="assignee" title={i.assignee}><span className="avatar xs" aria-hidden="true">{initials(i.assignee)}</span><span className="owner-name">{i.assignee === ME ? "You" : i.assignee}</span><span className="sr-only">{i.assignee}</span></span> : <span className="muted">None</span>}</td>}
                </tr>
              )) : <TableEmpty cols={9} text={hasFilters ? "No incidents match these filters." : status === "open" ? "No open incidents." : "No incidents in this view."} onClear={hasFilters ? clear : undefined} />}
            </tbody>
          </table>
        </div>
        <Pager t={t} noun="incidents" />
      </section>

      {selected && <IncidentDrawer i={selected} sameTerminal={incidents.filter((x) => x.terminal === selected.terminal && x.id !== selected.id)} onClose={() => setFilter("id", "")} onStart={() => start(selected)} onResolve={() => setResolving(selected)} onReopen={() => reopen(selected)} update={update} openTerminal={() => open("readers", { id: selected.terminal })}
        nav={{ prev: prevId ? () => setFilter("id", prevId) : undefined, next: nextId ? () => setFilter("id", nextId) : undefined, pos: curIdx >= 0 ? `${curIdx + 1} of ${order.length}` : `Not in this view` }} />}
      {bulkResolve && <ResolveModal title={`Resolve ${plural(selRows.filter((r) => r.status !== "Resolved").length)}`} onClose={() => setBulkResolve(false)} onConfirm={(cls, note) => {
        const targets = selRows.filter((r) => r.status !== "Resolved").map((r) => [r.id, r.status] as const)
        targets.forEach(([id]) => update(id, { status: "Resolved", classification: cls }, `resolved as "${cls}" (bulk).${note ? ` Note: ${note}` : ""}`))
        audit(`Resolved ${plural(targets.length)} as ${cls}`)
        toast(`${plural(targets.length)} resolved as ${cls}`, { label: "Undo", run: () => targets.forEach(([id, st]) => update(id, { status: st, classification: undefined }, "undid the resolution.")) })
        setBulkResolve(false); setPicked([])
      }} />}
      {resolving && <ResolveModal title={`Resolve ${resolving.id}`} onClose={() => setResolving(null)} onConfirm={(cls, note) => {
        const prev = resolving.status
        update(resolving.id, { status: "Resolved", classification: cls }, `resolved as "${cls}".${note ? ` Note: ${note}` : ""}`)
        audit(`Resolved ${resolving.id} as ${cls}`)
        toast(`${resolving.id} resolved as ${cls}`, { label: "Undo", run: () => { update(resolving.id, { status: prev, classification: undefined }, "undid the resolution."); audit(`Undid resolution of ${resolving.id}`) } })
        setResolving(null)
      }} />}
    </>
  )
}

type DrawerNav = { prev?: () => void; next?: () => void; pos: string }
function IncidentDrawer({ i, sameTerminal, onClose, onStart, onResolve, onReopen, update, openTerminal, nav }: { i: Incident; sameTerminal: Incident[]; onClose: () => void; onStart: () => void; onResolve: () => void; onReopen: () => void; update: IncidentOps["update"]; openTerminal: () => void; nav: DrawerNav }) {
  const { toast, audit, role, canEdit } = useApp()
  const navRef = useRef(nav); navRef.current = nav
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || document.querySelector(".modal") || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "j") navRef.current.next?.()
      if (e.key === "k") navRef.current.prev?.()
    }
    document.addEventListener("keydown", key)
    return () => document.removeEventListener("keydown", key)
  }, [])
  const asked = !!i.escalated
  const ask = () => { update(i.id, { escalated: true }, "asked the MSP to review this incident."); audit(`Asked MSP to review ${i.id}`); toast("Review requested. Your MSP has been asked to look at this incident.") }
  const sim = i.id.startsWith("SIM-")
  const [note, setNote] = useState("")
  const copy = () => { navigator.clipboard?.writeText(i.id).then(() => toast(`Copied ${i.id}`), () => toast("Copy is not available in this browser")) }
  const addNote = () => { update(i.id, {}, note.trim()); audit(`Added note to ${i.id}`); setNote(""); toast("Note added") }
  const verdictText = i.verdict === "Suspected relay" ? "At least one check fired" : "No check fired, but the measurement could not be trusted"
  const slower = i.windowMs - i.baselineMs

  return (
    <Drawer onClose={onClose} title={i.type}
      eyebrow={<><span className="mono">{i.id}</span><button type="button" className="mini-btn" aria-label={`Copy ${i.id}`} title="Copy ID" onClick={copy}><Icon name="copy" size={14} /></button><SourceTag kind="sample" /></>}
      headerActions={<div className="drawer-nav"><span>{nav.pos}</span><button type="button" className="icon-button" aria-label="Previous incident (K)" title="Previous (K)" disabled={!nav.prev} onClick={nav.prev}><Icon name="sortUp" /></button><button type="button" className="icon-button" aria-label="Next incident (J)" title="Next (J)" disabled={!nav.next} onClick={nav.next}><Icon name="sortDown" /></button></div>}
      footer={role === "client"
        ? <><Button primary icon="bell" disabled={asked || i.status === "Resolved" || !canEdit} reason={!canEdit ? "Viewers can read incidents but not ask for a review." : undefined} onClick={ask}>{asked ? "Review requested" : "Ask the MSP to review"}</Button>{nav.next && <Button onClick={nav.next}>Next incident</Button>}</>
        : i.status === "New" ? <><Button primary icon="clock" onClick={onStart}>Start investigation</Button><Button icon="check" onClick={onResolve}>Resolve…</Button></>
        : i.status === "Investigating" ? <><Button primary icon="check" onClick={onResolve}>Resolve…</Button>{nav.next && <Button onClick={nav.next}>Next incident</Button>}</>
        : <>{nav.next ? <Button primary icon="chevron" onClick={nav.next}>Next incident</Button> : <Button primary onClick={onClose}>Done</Button>}<Button icon="refund" onClick={onReopen}>Reopen</Button></>}>
      {role === "client" && <p className="role-note"><Icon name="lock" size={14} /> Your MSP investigates and resolves incidents. You can add notes or ask them to review.</p>}
      <div className={`verdict-block ${i.verdict === "Verify PIN" ? "inconclusive" : "suspicious"}`}>
        <span className="vb-icon"><Icon name={i.verdict === "Suspected relay" ? "warning" : i.verdict === "Verify PIN" ? "help" : "check"} size={24} /></span>
        <div><small>Verdict</small><h3>{i.verdict}</h3><p>{verdictText}</p></div>
        <div className="vb-badges"><PriorityLabel value={priorityOf(i)} /><StatusBadge value={i.status} /></div>
      </div>
      {i.classification && <p className="classified"><Icon name="check" size={14} /> Classified as <b>{i.classification}</b></p>}

      <section>
        <h3>Summary</h3>
        <dl className="kv">
          <div><dt>Assigned to</dt><dd>{role === "msp"
            ? <span className="assign-row"><Select label="Assigned analyst" value={i.assignee || ""} onChange={(v) => { update(i.id, { assignee: v || undefined }, v ? `assigned the incident to ${v}.` : "unassigned the incident."); audit(v ? `Assigned ${i.id} to ${v}` : `Unassigned ${i.id}`); toast(v ? `${i.id} assigned to ${v === ME ? "you" : v}` : `${i.id} unassigned`) }} options={[["", "Unassigned"], ...[...new Set([ME, ...ANALYSTS])].map((a) => [a, a === ME ? `${a} (you)` : a] as [string, string])]} />
                {i.assignee !== ME && <button type="button" className="text-btn" onClick={() => { update(i.id, { assignee: ME }, "assigned the incident to themselves."); audit(`Assigned ${i.id} to ${ME}`); toast(`${i.id} assigned to you`) }}>Assign to me</button>}</span>
            : i.assignee ? <span className="assignee"><span className="avatar xs">{initials(i.assignee)}</span>{i.assignee} <span className="muted">(your MSP)</span></span> : <span className="muted">Not yet assigned by your MSP</span>}</dd></div>
          {i.escalated && <div><dt>Merchant review</dt><dd><Badge tone="blue"><Icon name="bell" size={12} />Requested</Badge></dd></div>}
          <div><dt>Time</dt><dd className="mono">{fmtTime(i.ts)}</dd></div>
          {role === "msp" && <div><dt>Flagged</dt><dd>After the sale. The check takes about 5.4 s, so the payment had already finished.</dd></div>}
          <div><dt>Merchant</dt><dd>{i.customer}</dd></div>
          <div><dt>Site</dt><dd>{i.site}</dd></div>
          <div><dt>Terminal</dt><dd><button type="button" className="link mono" onClick={openTerminal}>{i.terminal}</button></dd></div>
        </dl>
      </section>

      {role === "msp" && <section>
        <h3>Next step</h3>
        <p className="body">{i.verdict === "Suspected relay" ? "Check the terminal's health and the repeats below. Contact the merchant: ask whether the card holder inserted the card (chip and PIN). Then classify the incident." : "Check the terminal's health first. A Verify PIN result is usually a measurement problem. Ask the merchant to check the reader, then classify the incident."}</p>
        <p className="fine">{sameTerminal.length ? `${sameTerminal.length} other incident${sameTerminal.length === 1 ? "" : "s"} on ${i.terminal}: ${sameTerminal.map((x) => `${x.id} (${x.verdict})`).join(", ")}.` : `No other incidents on ${i.terminal}.`}</p>
      </section>}

      {role === "client" ? <section>
        <h3>Why this was flagged</h3>
        <p className="body">The timing check on {i.terminal} flagged a tap, so the card holder should be asked to insert the card (chip and PIN). This is a timing signal, not proof that the card holder did anything wrong. Your MSP looks at the details and tells you if anything needs doing.</p>
        <p className="fine">To find the sale this alert belongs to, look up the same terminal and time in your acquirer's merchant portal. Proxima never receives payment details, and it did not stop or approve the payment.</p>
      </section> : <>
        <section>
          <h3>What was measured</h3>
          <dl className="kv">
            <div><dt>Baseline (first 30 pairs)</dt><dd className="mono">{i.baselineMs.toFixed(1)} ms</dd></div>
            <div><dt>Judged pairs (last 10)</dt><dd className="mono">{i.windowMs.toFixed(1)} ms <span className="muted">({slower >= 0 ? "+" : ""}{slower.toFixed(1)} ms)</span></dd></div>
            {i.jumpZ != null && <div><dt>Baseline jump score</dt><dd className="mono">{i.jumpZ.toFixed(1)} <span className="muted">(above 3.0 means the baseline is not trusted)</span></dd></div>}
          </dl>
          <p className="fine">Median time for the card to answer SELECT PPSE.</p>
        </section>
        <section>
          <h3>What the detector concluded</h3>
          <ul className="checks">
            {i.checks.map(([name, fired]) => (
              <li key={name} className={fired ? "fired" : ""}><Icon name={fired ? "warning" : "check"} size={16} /><span><CheckLink name={name} /></span><b>{name === GATE_NAME ? (fired ? "Jumped" : "Steady") : fired ? "Fired" : "Did not fire"}</b></li>
            ))}
          </ul>
          <p className="fine">Proxima only receives timing. It never sees card numbers, PINs or payment details.</p>
        </section>
      </>}

      <section>
        <h3>Notes and activity</h3>
        <label className="sr-only" htmlFor="note">Add a note</label>
        {canEdit && <><textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && note.trim()) addNote() }} placeholder="Add a note for your team (Ctrl + Enter to add)" />
        <div className="note-actions"><span className="fine">{note.trim() ? `${note.trim().length} characters` : "Type a note to enable Add note"}</span><Button small disabled={!note.trim()} onClick={addNote}>Add note</Button></div></>}
        <ol className="timeline">
          {i.notes.map((n, k) => <li key={k}><i /><div><b>{n.text}</b><span>{n.at}</span></div></li>)}
          <li className="alert"><i /><div><b>Detected: {i.type.toLowerCase()} on {i.terminal}</b><span>{fmtTime(i.ts)}</span></div></li>
        </ol>
      </section>
    </Drawer>
  )
}

function ResolveModal({ title, onClose, onConfirm }: { title: string; onClose: () => void; onConfirm: (cls: string, note: string) => void }) {
  const [cls, setCls] = useState("")
  const [note, setNote] = useState("")
  return (
    <Modal title={title} onClose={onClose} actions={<><Button onClick={onClose}>Cancel</Button><Button primary disabled={!cls} onClick={() => onConfirm(cls, note.trim())}>{cls ? "Resolve incident" : "Choose a classification"}</Button></>}>
      <p className="body">How should this incident be classified? You can reopen it later.</p>
      <div className="radio-list" role="radiogroup" aria-label="Classification">
        {CLASSIFICATIONS.map(([c, d]) => (
          <button key={c} type="button" role="radio" aria-checked={cls === c} className={cls === c ? "on" : ""} onClick={() => setCls(c)}><i /><span><b>{c}</b><small>{d}</small></span></button>
        ))}
      </div>
      <label className="field"><span>Note (optional)</span><textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you find?" /></label>
    </Modal>
  )
}

/* ------------------------------------------------------------------ terminals */

function Terminals({ incidents }: { incidents: Incident[] }) {
  const { role, scope, filters, setFilter, open, toast, audit } = useApp()
  const q = filters.q || ""
  const scoped = readers.filter((r) => inScope(r.customer, scope))
  const rows = scoped.filter((r) =>
    (!filters.connectivity || r.connectivity === filters.connectivity) &&
    (!filters.agent || r.agent === filters.agent) &&
    (!q || [r.id, r.site, r.customer].join(" ").toLowerCase().includes(q.toLowerCase())))
  const t = useTable(rows, { id: (r) => r.id, customer: (r) => r.customer, site: (r) => r.site, connectivity: (r) => r.connectivity, agent: (r) => r.agent, last: (r) => r.lastSec }, "id", "asc", 8)
  const sel = readers.find((r) => r.id === filters.id)
  const hasFilters = !!(filters.connectivity || filters.agent || q)
  const clear = () => ["connectivity", "agent", "q"].forEach((k) => setFilter(k, ""))
  const quick = (k: string, v: string) => { clear(); if (v) setFilter(k, v) }
  const active = filters.connectivity ? "c-" + filters.connectivity : filters.agent ? "a-" + filters.agent : "all"
  const exportCsv = () => { downloadFile("SAMPLE_proxima-terminals.csv", toCsv([["SAMPLE DATA"], ["Terminal", "Merchant", "Site", "Reporting", "Lifecycle", "Last report"], ...rows.map((r) => [r.id, r.customer, r.site, reportingOf(r), lifecycleOf(r), lastReport(r)])])); audit(`Exported ${rows.length} terminals`); toast("Terminals exported as CSV") }

  return (
    <>
      <PageHeader title={role === "client" ? "My terminals" : "Terminals"} source="sample" description="Whether each payment terminal is reporting and measuring properly. Reporting would come from the Proxima SDK heartbeat (designed, not built); a vendor terminal system would add inventory and versions only." actions={<Button icon="download" onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>} />
      <div className="quick-filters" role="group" aria-label="Quick filters">
        {([["all", "All terminals", scoped.length, "", "", "reader"], ["c-Online", "Reporting", scoped.filter((r) => r.connectivity === "Online").length, "connectivity", "Online", "check"], ["c-Offline", "Not reporting", scoped.filter((r) => r.connectivity === "Offline").length, "connectivity", "Offline", "close"], ["a-Degraded", "Measuring poorly", scoped.filter((r) => r.agent === "Degraded").length, "agent", "Degraded", "warning"]] as const).map(([id, l, n, k, v, ic]) => (
          <button key={id} type="button" aria-pressed={active === id} className={active === id ? "on" : ""} onClick={() => quick(k, v)}><Icon name={ic as IconName} size={16} /><span>{l}</span><b>{n}</b></button>
        ))}
      </div>
      <div className="filter-bar">
        <SearchField value={q} onChange={(v) => setFilter("q", v)} placeholder="Search terminal, site or merchant" />
        {hasFilters && <button type="button" className="text-btn" onClick={clear}>Clear filters</button>}
      </div>
      <div className="terminal-split">
      <TerminalMap terminals={rows} selectedId={filters.id || ""} onSelect={(id) => setFilter("id", id)} />
      <section className="panel table-panel">
        <div className="table-wrap tall">
          <table className="table">
            <thead><tr><Th label="Terminal" k="id" t={t} />{role === "msp" && <Th label="Merchant" k="customer" t={t} className="col-wide" />}<Th label="Site" k="site" t={t} /><Th label="Reporting" k="connectivity" t={t} /><th scope="col">Lifecycle</th><Th label="Last report" k="last" t={t} /></tr></thead>
            <tbody>
              {t.rows.length ? t.rows.map((r) => (
                <tr key={r.id} className={`clickable ${filters.id === r.id ? "selected" : ""}`} onClick={() => setFilter("id", r.id)}>
                  <td><button type="button" className="link mono" onClick={(e) => { e.stopPropagation(); setFilter("id", r.id) }}>{r.id}</button></td>
                  {role === "msp" && <td className="col-wide">{r.customer}</td>}
                  <td>{r.site}{role === "msp" && <small className="col-narrow">{r.customer}</small>}</td>
                  <td><StatusBadge value={reportingOf(r)} /></td>
                  <td><StatusBadge value={lifecycleOf(r)} /></td>
                  <td className="mono nowrap">{lastReport(r)}</td>
                </tr>
              )) : <TableEmpty cols={7} text="No terminals match these filters." onClear={clear} />}
            </tbody>
          </table>
        </div>
        <Pager t={t} noun="terminals" />
      </section>
      </div>
      {sel && <TerminalDrawer r={sel} incidents={incidents.filter((i) => i.terminal === sel.id)} onClose={() => setFilter("id", "")} openIncident={(id) => open("incidents", { status: "all", id })} />}
    </>
  )
}

function TerminalDrawer({ r, incidents, onClose, openIncident }: { r: Reader; incidents: Incident[]; onClose: () => void; openIncident: (id: string) => void }) {
  const down = r.connectivity === "Offline"
  const events = down
    ? [["Last report received", lastReport(r)]]
    : r.agent === "Degraded" ? [["Measurements less steady than usual", lastReport(r)]] : [["Report received", lastReport(r)]]
  return (
    <Drawer eyebrow={<>Terminal <SourceTag kind="sample" /></>} title={<span className="mono">{r.id}</span>} onClose={onClose}
      footer={<><PlannedButton icon="integration" item="agent">Request diagnostics</PlannedButton><PlannedButton icon="deployment" item="agent">Update the SDK</PlannedButton><Button primary onClick={onClose}>Close</Button></>}>
      <div className={`verdict-block ${down ? "suspicious" : r.agent === "Degraded" ? "inconclusive" : "genuine"}`}>
        <span className="vb-icon"><Icon name={down ? "close" : r.agent === "Degraded" ? "warning" : "check"} size={24} /></span>
        <div><small>Health</small><h3>{down ? "Not reporting" : r.agent === "Degraded" ? "Reporting, measuring poorly" : "Healthy"}</h3><p>{r.customer} · {r.site}</p></div>
      </div>
      {down && <Callout icon="warning" title="What to do next">Ask the site to check that the terminal is switched on and online. Taps on it are not checked while it is not reporting.</Callout>}
      {r.agent === "Degraded" && <Callout icon="warning" title="What to do next">Its timing is less steady than usual, so its verdicts are less reliable. Ask the site to check the reader and restart the terminal.</Callout>}
      <section><h3>Status</h3><dl className="kv">
        <div><dt>Reporting</dt><dd><StatusBadge value={reportingOf(r)} /> <small className="muted">source: Proxima SDK heartbeat (designed)</small></dd></div>
        <div><dt>Lifecycle</dt><dd><StatusBadge value={lifecycleOf(r)} /></dd></div>
        <div><dt>Validated on this model</dt><dd>No. Timing on this terminal model has not been measured.</dd></div>
        <div><dt>Last report</dt><dd className="mono">{lastReport(r)}</dd></div>
        <Future><div><dt>SDK version</dt><dd><BuildTag kind="planned" /></dd></div></Future>
      </dl></section>
      <section><h3>Incidents on this terminal</h3>
        {incidents.length ? <div className="attention compact">{incidents.map((i) => (
          <button type="button" key={i.id} onClick={() => openIncident(i.id)}><span className="mono">{i.id}</span><span><small>{i.type}</small></span><StatusBadge value={i.verdict} /><Icon name="chevron" size={16} /></button>
        ))}</div> : <p className="body muted">No incidents recorded for this terminal.</p>}
      </section>
      <section><h3>Latest report</h3><ol className="timeline">{events.map(([e, at], k) => <li key={k} className={down && k < 2 ? "alert" : ""}><i /><div><b>{e}</b><span>{at}</span></div></li>)}</ol></section>
    </Drawer>
  )
}

/* ------------------------------------------------------------------ detection */

function Models({ embedded = false }: { embedded?: boolean }) {
  const { toast, audit } = useApp()
  type ModelSet = { label: string; baseline_pairs: number; window_pairs: number; limit_point: number; limits: Record<string, number>; files: { name: string; sha256: string; size_mb: number | null; modified: string | null; hash_ok: boolean }[] }
  const [sets, setSets] = useState<ModelSet[] | null>(null)
  const [failed, setFailed] = useState(false)
  const check = useCallback(() => getJson<ModelSet[]>(`${CONSOLE_URL}/api/models`).then(setSets).catch(() => setFailed(true)), [])
  useEffect(() => { void check() }, [check])
  const checkAgain = () => { setSets(null); void check().then(() => { audit("Checked the model files again"); toast("Model files checked again") }) }
  const limitName: Record<string, string> = { pair_rf_model: "Pair-level random forest limit", window_rf_model: "Window-level random forest limit", sd_rule_ms: "Standard-deviation rule limit (ms)" }
  const exp = () => { downloadFile("proxima-model-details.json", JSON.stringify({ note: "Read from the model files of this project", models: sets }, null, 2), "application/json"); audit("Exported model details"); toast("Model details exported as JSON") }
  return (
    <>
      {embedded ? <div className="btn-row"><Button small icon="models" onClick={checkAgain}>Check files again</Button><Button small icon="download" disabled={!sets} reason="The model files could not be read." onClick={exp}>Export details</Button></div> : <PageHeader title="Detector models" source="research" description="The trained model files the detector uses, and their limits." actions={<><Button icon="models" onClick={checkAgain}>Check files again</Button><Button icon="download" disabled={!sets} reason="The model files could not be read." onClick={exp}>Export details</Button></>} />}
      {failed && <section className="panel"><EmptyState icon="warning" title="The model files could not be read" text="The console server could not open the model folder." /></section>}
      {!sets && !failed && <section className="panel"><EmptyState icon="clock" title="Reading the model files" text="This takes a moment." /></section>}
      <div className="grid-2 even">
        {sets?.map((m) => (
          <section className="panel panel-pad" key={m.label}>
            <div className="model-head"><span className="metric-icon blue"><Icon name="models" /></span><div><h2>{m.baseline_pairs === 10 ? "Fast mode" : "Standard"}</h2><p className="muted">{m.baseline_pairs} baseline + {m.window_pairs} judged pairs</p></div>
              <Badge tone={m.files.every((f) => f.hash_ok) ? "green" : "red"}>{m.files.every((f) => f.hash_ok) ? "Files match" : "A file has changed"}</Badge></div>
            <dl className="kv">
              {Object.entries(m.limits).map(([k, v]) => <div key={k}><dt>{limitName[k] ?? k}</dt><dd className="mono">{v.toFixed(k === "sd_rule_ms" ? 2 : 3)}</dd></div>)}
              <div><dt>Share of genuine windows under each limit</dt><dd className="mono">{m.limit_point}</dd></div>
              {m.files.map((f) => <div key={f.name}><dt>{f.name}</dt><dd className="mono">{f.sha256}… · {f.size_mb ?? "?"} MB · {f.modified ?? "missing"}</dd></div>)}
            </dl>
          </section>
        ))}
      </div>
    </>
  )
}

/* ------------------------------------------------------------------ live demo */

function TerminalDemo() {
  const reader = useReader()
  const replay = useReplay()
  const [mode, setMode] = useState<"real" | "replay">("real")
  const [detector, setDetector] = useState<DetectorUpdate>({ phase: "idle" })
  const layout = useRef<HTMLDivElement>(null)
  // bring the terminal to the top of the window once, so the whole terminal is on screen without scrolling
  useEffect(() => { const top = layout.current?.getBoundingClientRect().top; if (top !== undefined) window.scrollTo({ top: window.scrollY + top - 72 }) }, [])
  return (
    <>
      <PageHeader title="Live demo" source={mode === "real" ? "live" : "replay"} description="Take a payment on the reader and see what the detector decides."
        actions={<Segmented label="Demo source" value={mode} onChange={setMode} options={[["real", "Real reader"], ["replay", "Replay"]]} />} />
      <div className="terminal-layout" ref={layout}>
        <div className="tl-left">
        <div className="tl-controls">
          {mode === "real"
            ? <Callout tone="teal" icon="check" title="Real measurement, pretend sale">The reader measures the tap and the detector checks it. No money moves and no card number is read or stored.</Callout>
            : <Callout icon="lock" tone="blue" title="Replay of a recorded session">Nothing is measured now. A session recorded earlier on the reader is played back, and the detector judges the recorded timing exactly as it judges a live tap. This shows the page working, not how accurate the detector is.</Callout>}
          {mode === "real" ? <>
            <ReaderPanel reader={reader} />
            {!reader.health?.hardware_connected && <p className="no-reader">No reader yet? <Button small primary onClick={() => setMode("replay")}>Use Replay</Button></p>}
          </> : (
            <section className="panel panel-pad how">
              <h2>Recorded session</h2>
              {replay.failed
                ? <p className="body">The reader server is not running, and the replay needs it because the detector runs there. Start it, then reload this page.</p>
                : !replay.items ? <p className="body">Loading the recorded sessions…</p> : (
                  <>
                    <label className="rp-field"><span>Session to replay</span>
                      <select value={replay.selected} onChange={(e) => replay.setSelected(e.target.value)}>
                        {replay.items.map((item) => <option key={item.id} value={item.id}>{item.label} ({item.session_id})</option>)}
                      </select>
                    </label>
                    <ol>
                      <li><b>Take a sale.</b> New sale, an amount, then Charge.</li>
                      <li><b>Read the result.</b> The customer only sees the outcome; <span className="kbd-ish">Why?</span> shows the checks.</li>
                    </ol>
                  </>
                )}
            </section>
          )}
        </div>
        {(mode === "replay" || reader.health?.hardware_connected || detector.phase !== "idle") && <LiveEvidence update={detector} />}
        </div>
        <div className="tl-terminal">
          <figure><figcaption>Payment app: cashier and customer screens</figcaption><PaymentSim key={mode} reader={mode === "real" ? reader : replay.source} onUpdate={setDetector} /></figure>
        </div>
      </div>
      {mode === "real" && <DemoLog />}
    </>
  )
}

/* ------------------------------------------------------------------ project */

function About() {
  const { future } = useApp()
  const [dataset, setDataset] = useState<{ sessions: number; rows: number; cards: number } | null>(null)
  useEffect(() => { getJson<{ sessions: number; rows: number; cards: unknown[] }>(`${CONSOLE_URL}/api/research/dataset`).then((d) => setDataset({ sessions: d.sessions, rows: d.rows, cards: d.cards.length })).catch(() => setDataset(null)) }, [])
  const sources: [SourceKind, string][] = [
    ["live", "Live demo, with Real reader selected"],
    ["log", "Live demo, under Taps on this reader"],
    ["research", "Research results and the numbers in the detection explanation"],
    ["sample", `Dashboard, Incidents, Terminals, Reports, Integrations, Notifications and Users and access: a fixed example of three made-up merchants, 7 sites and 12 terminals at ${SNAPSHOT_LABEL}. Notes and status changes last for this browser tab only.`],
    ["replay", "Live demo, with Replay selected (recorded sessions)"],
  ]
  const delivered: [string, string, string][] = [
    ["A testbed and a labelled genuine-versus-relay timing dataset", "Delivered. An ESP32 + PN532 reader and a collector recorded genuine and relayed taps, with the card, the distance and the position of every session known.", dataset ? `${dataset.sessions} sessions, ${dataset.rows.toLocaleString()} rows, ${dataset.cards} cards (Research results, Data)` : "Research results, Data"],
    ["A classifier, trained and validated", "Delivered. Four voting checks, validated with each card held out in turn. The model files are hash-checked before use.", "Research results: models, cross-validation, trade-off"],
    ["A stress test that finds where detection breaks down", "Delivered. Detection is reported for every situation with intervals, and the weak places (an unseen chip, relays that are on from the first pair) are shown, not averaged away.", "Research results: detection by situation, per card"],
    ["Where the detector would sit in a payment system", "Studied. This page shows where Proxima plugs in. Nothing is integrated with AFS or any bank, and nothing is agreed with them.", "The diagram below"],
  ]
  return (
    <>
      <PageHeader title="About Proxima" />
      <section className="panel panel-pad about-lead">
        <p className="body"><b>The problem.</b> In a relay attack ("Ghost Tap"), a criminal's phone passes a victim's contactless card to a faraway terminal. The extra trip makes every answer from the card a little slower.</p>
        <p className="body"><b>What Proxima does.</b> It measures how long the card takes to answer two standard commands and decides whether the timing looks genuine or relayed. It flags a tap; it never stops or approves a payment.</p>
        <p className="body"><b>What this project built.</b> The reader, the detector, the dataset, the stress test and a working console with a live demo. The shop terminal itself is outside this project and needs a terminal vendor.</p>
      </section>

      <section className="about-section">
        <h2>What was promised and what was delivered</h2>
        <div className="panel table-panel"><div className="table-wrap"><table className="table about-sources">
          <thead><tr><th>Promised</th><th>Delivered</th><th>Evidence</th></tr></thead>
          <tbody>{delivered.map(([promised, done, evidence]) => <tr key={promised}><td>{promised}</td><td>{done}</td><td>{evidence}</td></tr>)}</tbody>
        </table></div></div>
        <p className="fine">Built beyond that list: the live demo with a real reader and a replay mode, the console with sign-in and roles, and alert email.</p>
      </section>

      <section className="about-section">
        <h2>Where the detector would sit</h2>
        <p>Choose a part to see how it connects. The labels say what is built and what needs a partner, so nothing here is claimed that is not.</p>
      </section>
      <ArchitectureDiagram renderExtra={(id) => id === "model" ? <div className="arch-extra"><h3>Model files, checked now</h3><Models embedded /></div> : null} />

      <section className="about-section" id="detection">
        <h2>How detection works, in detail</h2>
        <p>Starts with the words you need, then the steps, the four outcomes and each check, with the numbers from the recorded research.</p>
        <Design embedded />
      </section>

      <section className="about-section">
        <h2>Where the information comes from</h2>
        <p>Every page that shows data carries one of these labels.</p>
        <div className="panel table-panel"><div className="table-wrap"><table className="table about-sources">
          <thead><tr><th>Label</th><th>What it is</th><th>Where you see it</th></tr></thead>
          <tbody>{sources.filter(([k]) => future || k !== "sample").map(([k, where]) => <tr key={k}><td><SourceTag kind={k} /></td><td>{SOURCE[k][1]}</td><td>{where}</td></tr>)}</tbody>
        </table></div></div>
      </section>
    </>
  )
}
