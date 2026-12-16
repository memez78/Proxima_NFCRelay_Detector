import { Component, createContext, useContext, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"

export type IconName =
  | "overview" | "shield" | "transactions" | "reader" | "models" | "customers" | "analytics" | "reports" | "policy"
  | "users" | "integration" | "audit" | "terminal" | "deployment" | "search" | "filter" | "chevron" | "bell" | "check"
  | "warning" | "close" | "more" | "site" | "clock" | "download" | "help" | "lock" | "copy" | "menu" | "sortUp" | "sortDown" | "sort" | "back" | "home" | "square" | "contactless" | "cart" | "refund" | "list"
  | "pulse" | "trend" | "target" | "flask" | "reset" | "mail" | "wifiOff"

// One icon per meaning. Pages never share an icon with a different destination.
const P: Record<IconName, React.ReactNode> = {
  overview: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  shield: <><path d="M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-5" /></>,
  transactions: <path d="M5 4h14v16l-2.5-1.5L14 20l-2-1.5L10 20l-2.5-1.5L5 20zM8 8h8M8 12h8" />,
  reader: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 7h8M8 17h8M9 11c2 2 2 2 0 4M13 10c3 3 3 4 0 6" /></>,
  models: <path d="M4 6c0-2 16-2 16 0s-16 2-16 0zM4 6v6c0 2 16 2 16 0V6M4 12v6c0 2 16 2 16 0v-6" />,
  customers: <><circle cx="9" cy="8" r="3" /><path d="M3 20c0-4 2-6 6-6s6 2 6 6M16 5c3 0 4 4 1 6M17 14c3 0 4 2 4 5" /></>,
  analytics: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  reports: <path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5" />,
  policy: <><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="17" cy="18" r="2" /></>,
  users: <><circle cx="9" cy="8" r="3" /><path d="M3 20c0-4 2-6 6-6s6 2 6 6M17 8v6M14 11h6" /></>,
  integration: <path d="M8 3v5H3M16 21v-5h5M5 8a8 8 0 0114-2M19 16a8 8 0 01-14 2" />,
  audit: <><path d="M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4" /><path d="M12 8v4l3 2" /></>,
  terminal: <><rect x="5" y="2" width="14" height="20" rx="3" /><path d="M9 6h6M10 18h4" /></>,
  deployment: <path d="M12 3v12M7 8l5-5 5 5M4 14v6h16v-6" />,
  search: <><circle cx="10" cy="10" r="6" /><path d="M15 15l6 6" /></>,
  filter: <path d="M3 5h18l-7 8v6l-4 2v-8z" />,
  chevron: <path d="M9 5l7 7-7 7" />,
  bell: <><path d="M6 9a6 6 0 0112 0v5l2 3H4l2-3z" /><path d="M10 20h4" /></>,
  check: <path d="M5 12l4 4L19 6" />,
  warning: <><path d="M12 3L2 21h20z" /><path d="M12 9v5M12 17h.01" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  site: <path d="M4 21V7l8-4 8 4v14M9 21v-5h6v5M8 9h1M15 9h1M8 13h1M15 13h1" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v6l4 2" /></>,
  download: <path d="M12 3v12M7 10l5 5 5-5M4 20h16" />,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.5 2.5 0 014.8 1c0 2-2.3 2-2.3 4M12 17h.01" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a1 1 0 00-1-1H5a1 1 0 00-1 1v10a1 1 0 001 1h3" /></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  sortUp: <path d="M7 14l5-5 5 5" />,
  sortDown: <path d="M7 10l5 5 5-5" />,
  sort: <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />,
  back: <path d="M16 4L7 12l9 8z" />,
  home: <circle cx="12" cy="12" r="7" />,
  square: <rect x="6" y="6" width="12" height="12" rx="2" />,
  contactless: <path d="M7 7c3 3 3 7 0 10M11 4c5 5 5 11 0 16M15 2c6 6 6 14 0 20" />,
  cart: <path d="M3 7h18v12H3zM3 11h18M7 15h4" />,
  refund: <path d="M4 12a8 8 0 1 0 3-6M4 4v5h5" />,
  list: <path d="M5 4h14v16l-2.5-1.5L14 20l-2-1.5L10 20l-2.5-1.5L5 20zM8 8h8M8 12h8" />,
  pulse: <path d="M3 12h4l3-7 4 14 3-7h4" />,
  trend: <path d="M3 17l6-6 4 4 8-8M15 7h6v6" />,
  target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3.5" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>,
  flask: <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3M7.5 15h9" />,
  reset: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4" />,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>,
  wifiOff: <path d="M3 3l18 18M8.5 16.5a5 5 0 017 0M5 12.5a10 10 0 0110-2.8M19 12.5a10 10 0 00-2.2-1.6M2 8.8a15 15 0 015.3-3.2M22 8.8a15 15 0 00-8.6-4.1M12 20h.01" />,
}
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">{P[name]}</svg>
}

/* ---------- status language
   Verdict = solid badge · Status = outlined pill · Priority = plain text with signal bars (a stated rule, not a made-up severity).
   Each always carries a word, never colour alone. */
const TONE: Record<string, [string, IconName]> = {
  Genuine: ["green", "check"], "Timing check passed": ["green", "check"], Online: ["green", "check"], Connected: ["green", "check"], Healthy: ["green", "check"], Available: ["green", "check"],
  "Suspected relay": ["red", "warning"], Offline: ["red", "close"],
  "Verify PIN": ["amber", "help"], Degraded: ["amber", "warning"], Attention: ["amber", "warning"],
  Unknown: ["neutral", "help"], Monitoring: ["blue", "clock"],
  Reporting: ["green", "check"], "Not reporting": ["red", "close"], "Reporting, measuring poorly": ["amber", "warning"], "Never reported": ["neutral", "help"], Active: ["neutral", "check"],
  New: ["blue", "bell"], Investigating: ["purple", "clock"], Resolved: ["green", "check"],
}
const STATUS_VALUES = ["New", "Investigating", "Resolved"]
export function StatusBadge({ value }: { value: string }) {
  const [tone, icon] = TONE[value] || ["neutral", "help"]
  return <span className={`badge ${tone} ${STATUS_VALUES.includes(value) ? "pill" : ""}`}><Icon name={icon} size={12} />{value}</span>
}
export function PriorityLabel({ value }: { value: 1 | 2 }) {
  return <span className={`sev ${value === 1 ? "sev-high" : "sev-medium"}`} title="Priority 1 is a Suspected relay and priority 2 is Verify PIN. The rule is stated in the page header."><span className="sev-bars" aria-hidden="true">{[1, 2].map((n) => <i key={n} className={n >= value ? "on" : ""} />)}</span>Priority {value}</span>
}
export function Badge({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "green" | "red" | "amber" | "blue" | "neutral" | "purple" }) {
  return <span className={`badge ${tone}`}>{children}</span>
}

/* ---------- two separate labels, never mixed:
   SourceTag = where the data on screen comes from. BuildTag = how far a feature is built (shown in the full product view only). */
export type SourceKind = "live" | "log" | "research" | "sample" | "replay"
export const SOURCE: Record<SourceKind, [string, string]> = {
  live: ["Live reader", "Measured now on the ESP32 + PN532 reader and checked by the real detector."],
  log: ["Demo log", "Taps made earlier on the real reader during demonstrations. Chosen by hand, so not an accuracy test."],
  research: ["Research data", "The recorded research sessions and the results of the analysis notebook."],
  sample: ["Sample data", "A fixed, made-up example of an MSP's merchants, terminals, reports and tools, assumed to show the idea. Not connected to any terminal or tool, and nothing is sent."],
  replay: ["Replay", "A recorded session played back through the detector. Nothing is measured now and no card is read. It shows the page working, not how accurate the detector is."],
}
export function SourceTag({ kind }: { kind: SourceKind }) {
  // a button, so keyboard and touch users can read what the label means (a hover title alone is mouse-only)
  const app = useContext(Ctx)
  return <button type="button" className={`src-tag ${kind}`} title={SOURCE[kind][1]} aria-label={`${SOURCE[kind][0]}: ${SOURCE[kind][1]}`} onClick={(e) => { e.stopPropagation(); app?.toast(`${SOURCE[kind][0]}: ${SOURCE[kind][1]}`) }}>{SOURCE[kind][0]}</button>
}
export type BuildKind = "built" | "progress" | "planned"
export const BUILD: Record<BuildKind, [string, string]> = {
  built: ["Built", "Implemented and usable."],
  progress: ["In progress", "Partly built. See the Depends on notes for what is left."],
  planned: ["Planned", "Not built yet. See the Depends on notes for what it needs."],
}
export function BuildTag({ kind }: { kind: BuildKind }) {
  const { future } = useApp()
  if (!future || kind === "built") return null
  return <span className={`build-tag ${kind}`} title={BUILD[kind][1]}>{BUILD[kind][0]}</span>
}
// Content that belongs to the future product. It is not drawn at all while "Hide future work" is on.
export function Future({ children }: { children: React.ReactNode }) {
  const { future } = useApp()
  return future ? <>{children}</> : null
}

export type ToastAction = { label: string; run: () => void }
export interface AppCtx {
  toast: (msg: string, action?: ToastAction, kind?: "error") => void
  planned: (roadmapId: string) => void
  future: boolean    // true when "Hide future work" is off (the full product vision is shown)
  canEdit: boolean   // false for a customer viewer (read-only)
  audit: (action: string) => void
  open: (page: string, filters?: Record<string, string>) => void
  role: "msp" | "client"
  scope: string
  setScope: (s: string) => void
  filters: Record<string, string>
  setFilter: (k: string, v: string) => void
  reportSim: (r: { verdict: "Suspected relay" | "Verify PIN"; amount: number; action: string }) => string
}
export const Ctx = createContext<AppCtx>(null as unknown as AppCtx)
export const useApp = () => useContext(Ctx)

// When disabled with a `reason`, the button stays focusable and explains itself on hover or click.
export function Button({ children, icon, primary, danger, disabled, reason, onClick, title, small }: { children?: React.ReactNode; icon?: IconName; primary?: boolean; danger?: boolean; disabled?: boolean; reason?: string; onClick?: () => void; title?: string; small?: boolean }) {
  const app = useContext(Ctx)
  const cls = `button ${primary ? "primary" : ""} ${danger ? "danger" : ""} ${small ? "small" : ""}`
  if (disabled && reason) return <button type="button" className={`${cls} is-disabled`} aria-disabled="true" title={reason} onClick={() => app?.toast(reason, undefined, "error")}>{icon && <Icon name={icon} size={16} />}{children}</button>
  return <button type="button" title={title} className={cls} disabled={disabled} onClick={onClick}>{icon && <Icon name={icon} size={16} />}{children}</button>
}
// A planned (not built) action. Only drawn in the full product view; it opens a short "depends on" note.
export function PlannedButton({ children, icon, item }: { children: React.ReactNode; icon?: IconName; item: string }) {
  const { planned, future } = useApp()
  if (!future) return null
  return <button type="button" className="button planned" title="Designed, not built" onClick={() => planned(item)}>{icon && <Icon name={icon} size={16} />}{children}<BuildTag kind="planned" /></button>
}

export function usePopover() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false) }
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key)
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key) }
  }, [open])
  return { open, setOpen, ref }
}

function useLatest<T>(v: T) { const r = useRef(v); r.current = v; return r }

// Overlays render at body level and make everything behind them inert (except toasts),
// so Tab and screen readers stay inside the dialog.
function useIsolation(root: React.RefObject<HTMLElement | null>, focusEl: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    const el = root.current
    const others = [...document.body.children].filter((c) => c !== el && !c.classList.contains("toasts") && c.tagName !== "SCRIPT" && !c.hasAttribute("inert"))
    others.forEach((c) => c.setAttribute("inert", ""))
    focusEl.current?.focus()
    return () => { others.forEach((c) => c.removeAttribute("inert")); prev?.focus?.() }
  }, [root, focusEl])
}

export function Modal({ title, children, actions, onClose }: { title: string; children: React.ReactNode; actions?: React.ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const close = useLatest(onClose)
  useIsolation(root, ref)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); close.current() } }
    document.addEventListener("keydown", key, true)
    return () => document.removeEventListener("keydown", key, true)
  }, [close])
  return createPortal(
    <div className="modal-backdrop" ref={root} onMouseDown={() => close.current()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabIndex={-1} ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <header><h2 id="modal-title">{title}</h2><button type="button" className="icon-button" aria-label="Close dialog" onClick={() => close.current()}><Icon name="close" /></button></header>
        <div className="modal-body">{children}</div>
        {actions && <footer>{actions}</footer>}
      </div>
    </div>, document.body)
}

export function Drawer({ eyebrow, title, onClose, children, footer, headerActions, wide }: { wide?: boolean; eyebrow?: React.ReactNode; title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; headerActions?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const close = useLatest(onClose)
  useIsolation(root, ref)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".modal")) close.current() }
    document.addEventListener("keydown", key)
    document.body.classList.add("no-scroll")
    return () => { document.removeEventListener("keydown", key); document.body.classList.remove("no-scroll") }
  }, [close])
  return createPortal(
    <div className="drawer-backdrop" ref={root} onMouseDown={() => close.current()}>
      <aside className={wide ? "drawer wide" : "drawer"} role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabIndex={-1} ref={ref} onMouseDown={(e) => e.stopPropagation()}>
        <header><div>{eyebrow && <span className="drawer-eyebrow">{eyebrow}</span>}<h2 id="drawer-title">{title}</h2></div><div className="drawer-actions">{headerActions}<button type="button" className="icon-button" aria-label="Close panel (Esc)" title="Close (Esc)" onClick={() => close.current()}><Icon name="close" /></button></div></header>
        <div className="drawer-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </aside>
    </div>, document.body)
}

export function useTable<T>(rows: T[], getters: Record<string, (r: T) => string | number>, defKey: string, defDir: "asc" | "desc", pageSize: number) {
  const [sort, setSortState] = useState({ key: defKey, dir: defDir })
  const [page, setPage] = useState(1)
  const sorted = useMemo(() => {
    const g = getters[sort.key]
    const out = [...rows].sort((a, b) => (g(a) < g(b) ? -1 : g(a) > g(b) ? 1 : 0))
    return sort.dir === "asc" ? out : out.reverse()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort])
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const cur = Math.min(page, pages)
  return {
    all: sorted, rows: sorted.slice((cur - 1) * pageSize, cur * pageSize), total: sorted.length, page: cur, pages, setPage, sort,
    toggle: (key: string) => { setSortState((s) => ({ key, dir: s.key === key && s.dir === "asc" ? "desc" : "asc" })); setPage(1) },
    from: sorted.length ? (cur - 1) * pageSize + 1 : 0, to: Math.min(cur * pageSize, sorted.length),
  }
}
export function Th({ label, k, t, className }: { label: string; k: string; t: ReturnType<typeof useTable<any>>; className?: string }) {
  const active = t.sort.key === k
  return (
    <th scope="col" className={className} aria-sort={active ? (t.sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="th-btn" onClick={() => t.toggle(k)}>{label}<Icon name={active ? (t.sort.dir === "asc" ? "sortUp" : "sortDown") : "sort"} size={13} /></button>
    </th>
  )
}
export function Pager({ t, noun }: { t: ReturnType<typeof useTable<any>>; noun: string }) {
  return (
    <div className="pagination">
      <span>{t.total ? `Showing ${t.from}–${t.to} of ${t.total} ${noun}` : `0 ${noun}`}</span>
      {t.pages > 1 && <div>
        <button type="button" disabled={t.page <= 1} onClick={() => t.setPage(t.page - 1)}>Previous</button>
        <span className="page-now">Page {t.page} of {t.pages}</span>
        <button type="button" disabled={t.page >= t.pages} onClick={() => t.setPage(t.page + 1)}>Next</button>
      </div>}
    </div>
  )
}
export function PageHeader({ title, description, source, build, actions }: { title: string; description?: string; source?: SourceKind; build?: BuildKind; actions?: React.ReactNode }) {
  return <header className="page-header"><div><div className="title-line"><h1 tabIndex={-1}>{title}</h1>{source && <SourceTag kind={source} />}{build && <BuildTag kind={build} />}</div></div>{actions && <div className="page-actions">{actions}</div>}</header>
}
export function EmptyState({ icon = "shield", title, text, action }: { icon?: IconName; title: string; text: string; action?: React.ReactNode }) {
  return <div className="empty-state"><span><Icon name={icon} size={24} /></span><h3>{title}</h3><p>{text}</p>{action}</div>
}

export function Metric({ icon, tone = "blue", label, value, sub, onClick, hero }: { icon: IconName; tone?: string; label: string; value: React.ReactNode; sub: string; onClick?: () => void; hero?: boolean }) {
  // a card is a button only when it opens something; the number carries the colour, and a zero is dimmed
  const cls = `metric t-${tone} ${hero ? "hero" : ""} ${value === 0 ? "zero" : ""}`
  const inside = <>
    <span className="metric-top"><span className="metric-label" title={label}>{label}</span><span className={`metric-icon ${tone}`}><Icon name={icon} size={16} /></span></span>
    <strong>{value}</strong>
    <small>{sub}</small>
  </>
  return onClick ? <button type="button" className={cls} onClick={onClick}>{inside}</button> : <div className={cls}>{inside}</div>
}

export function Callout({ icon = "help", tone = "amber", title, children }: { icon?: IconName; tone?: "amber" | "blue" | "teal"; title: string; children: React.ReactNode }) {
  return <div className={`callout ${tone}`} role="note"><Icon name={icon} size={18} /><div><b>{title}</b><p>{children}</p></div></div>
}

// If something on a page breaks, show a message instead of a blank screen.
// React only catches errors in a class component (there is no hook for this), so this is the one class in the app.
export class PageErrorBoundary extends Component<{ children: React.ReactNode; onReset: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <section className="panel">
        <EmptyState icon="warning" title="This page hit a problem" text="Something on this page could not be shown. Resetting the demo data usually fixes it; nothing outside this browser tab is affected."
          action={<div className="btn-row"><button type="button" className="button primary" onClick={() => { this.props.onReset(); this.setState({ failed: false }) }}>Reset demo data</button><button type="button" className="button" onClick={() => window.location.reload()}>Reload the page</button></div>} />
      </section>
    )
  }
}
