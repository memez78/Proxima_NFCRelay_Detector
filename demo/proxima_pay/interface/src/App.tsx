import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

// the page talks to the server that served it (server.py); during `npm run dev` that is the Flask server on port 5000
const API_BASE = import.meta.env.DEV ? 'http://127.0.0.1:5000' : window.location.origin

type Page = 'workspace' | 'history' | 'datasets' | 'profiles' | 'diagnostics' | 'evidence'
type Connection = 'checking' | 'offline' | 'disconnected' | 'connecting' | 'ready'
type Phase = 'idle' | 'measuring' | 'result' | 'invalid'
type Verdict = 'GENUINE' | 'RELAY' | 'UNCERTAIN' | 'NO_RELAY_SIGNS'
type Mode = 'live' | 'preview'
type Condition = 'direct' | 'software' | 'network'
type Role = 'operator' | 'research' | 'merchant'

type Port = { device: string; description: string }
type Progress = { baseline_done: number; baseline_total: number; window_done: number; window_total: number }
type Pair = { ppse_ms: number; aid_ms: number }
type V2 = {
  baseline_ppse_ms: number
  baseline_aid_ms: number
  window_ppse_ms: number
  window_aid_ms: number
  window_gap_ms: number
  gap_lo_ms?: number | null
  gap_hi_ms?: number | null
  z_same?: number | null
  same_session_threshold?: number | null
  z_gap?: number | null
  gap_threshold?: number | null
  gap_state?: string
  same_session_fired?: boolean
  gap_reason?: string
}
type Result = {
  verdict: Verdict
  card_id: string
  relay_routed?: boolean
  injected_delay_ms?: number | null
  changepoint_z?: number | string
  baseline_jump?: boolean
  v2: V2
  v1_comparison_only?: { decision?: string }
  ensemble?: { any_fired?: boolean; pair_rf_model_score?: number; window_rf_model_score?: number; sd_rule_ms?: number; fired?: { pair_rf_model?: boolean; window_rf_model?: boolean; sd_rule?: boolean }; limits?: { pair_rf_model?: number; window_rf_model?: number; sd_rule_ms?: number } }
  relay_mode?: string | null
  terminal_action?: string | null
  firmware?: string | null
  pairs?: Pair[]
  fast_mode?: boolean
}
type Run = Result & { id: string; date: string; time: string; source: 'LIVE' | 'PREVIEW'; condition: Condition; origin: 'workspace' | 'merchant'; amount?: string }
type Reader = { port: string; firmware: string; library: string }
type LogEvent = { id: number; time: string; level: 'INFO' | 'OK' | 'WARN' | 'ERROR'; text: string }

// software delay limits. The detector was only tested with 2-20 ms injected delays (Appendix AK)
const MIN_DELAY_MS = 1
const MAX_DELAY_MS = 200
const VALIDATED_DELAY_MS = 20

// The echo server must be on the owner's own network (CLAUDE.md), so only private IPv4 addresses are accepted
function hopIpError(ip: string) {
  if (!ip) return ''
  const parts = ip.split('.')
  if (parts.length !== 4 || parts.some((part) => part === '' || part.length > 3 || Number(part) > 255)) return 'Enter a full IPv4 address: four numbers from 0 to 255, e.g. 192.168.1.20'
  const [a, b] = parts.map(Number)
  const local = a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  return local ? '' : 'Use an address on your own network (10.x, 172.16–31.x, 192.168.x or 127.x).'
}

const emptyProgress: Progress = { baseline_done: 0, baseline_total: 30, window_done: 0, window_total: 10 }

const profiles = [
  { id: 'card_1', network: 'Mastercard', gap: 'Available', note: 'Per-card regression-residual, two RF models and the standard-deviation rule' },
  { id: 'card_2', network: 'Mastercard', gap: 'Available', note: 'Per-card regression-residual, two RF models and the standard-deviation rule' },
  { id: 'card_3', network: 'Visa', gap: 'Available', note: 'Per-card regression-residual, two RF models and the standard-deviation rule' },
  { id: 'card_4', network: 'Visa', gap: 'Available', note: 'Per-card regression-residual, two RF models and the standard-deviation rule' },
  { id: 'card_5', network: 'Visa', gap: 'Available', note: 'Per-card regression-residual, two RF models and the standard-deviation rule' },
  { id: 'card_6', network: 'Timing-unprotected', gap: 'Abstains', note: 'Per-card check always abstains; the two RF models and the rules still run (a clean tap gives GENUINE)' },
  { id: 'unknown', network: 'Cold-start', gap: 'Unavailable', note: 'No enrolled line; the two RF models and the rules still run (a clean tap gives GENUINE)' },
]
// shown before a card is chosen
const noCardProfile = { id: '', network: 'No card chosen', gap: '—', note: '' }


function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, ReactNode> = {
    workspace: <><rect x="4" y="3" width="16" height="18" rx="1" /><path d="M8 8a5 5 0 0 1 0 8" /><path d="M11 6a8 8 0 0 1 0 12" /></>,
    history: <><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /><path d="M12 7v5l3 2" /></>,
    data: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>,
    card: <><rect x="3" y="5" width="18" height="14" rx="1" /><path d="M3 10h18" /><path d="M7 15h4" /></>,
    diagnostics: <><path d="M3 12h4l2-6 4 12 2-6h6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    alert: <><path d="M12 3 2.5 20h19L12 3Z" /><path d="M12 9v5" /><path d="M12 17h.01" /></>,
    question: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9a2.6 2.6 0 0 1 5 1c0 2-2.5 2.2-2.5 4" /><path d="M12 17h.01" /></>,
    reader: <><rect x="5" y="3" width="14" height="18" rx="1" /><path d="M9 8a5 5 0 0 1 0 8" /><path d="M12 6a8 8 0 0 1 0 12" /></>,
    route: <><path d="M5 6h7a4 4 0 0 1 0 8H8a4 4 0 0 0 0 8h11" /><circle cx="5" cy="6" r="2" /><circle cx="19" cy="22" r="2" /></>,
    chevron: <path d="m9 6 6 6-6 6" />,
    down: <path d="m6 9 6 6 6-6" />,
    back: <path d="m15 6-6 6 6 6" />,
    arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
    up: <><path d="M12 19V5" /><path d="m6 11 6-6 6 6" /></>,
    downArrow: <><path d="M12 5v14" /><path d="m18 13-6 6-6-6" /></>,
    retry: <><path d="M20 7v5h-5" /><path d="M19 12a7 7 0 1 1-2-5" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    server: <><rect x="4" y="4" width="16" height="6" rx="1" /><rect x="4" y="14" width="16" height="6" rx="1" /><path d="M8 7h.01M8 17h.01" /></>,
    usb: <><path d="M12 2v14" /><path d="m9 5 3-3 3 3" /><path d="M7 9v3h5" /><path d="M17 11v3h-5" /><circle cx="12" cy="19" r="2" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6" /><path d="M12 7h.01" /></>,
    contactless: <><path d="M8 8.5a5 5 0 0 1 0 7" /><path d="M11.5 6a8.5 8.5 0 0 1 0 12" /><path d="M15 3.5a12 12 0 0 1 0 17" /></>,
    chip: <><rect x="4" y="6" width="16" height="12" rx="2" /><path d="M9 6v12M15 6v12M4 12h5M15 12h5" /></>,
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">{paths[name]}</svg>
}

function fmt(value?: number | null, digits = 1) {
  return value == null || Number.isNaN(value) ? '—' : value.toFixed(digits)
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Unexpected error'
}

async function readJson(response: Response) {
  const data = await response.json()
  if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`)
  return data
}

function conditionLabel(condition: Condition, delay?: number | null, relayMode?: string | null) {
  if (condition === 'direct') return 'Direct'
  if (condition === 'software') {
    if (relayMode === 'laptop_wifi') return 'Wi-Fi relay (recorded delays, in order)'
    if (relayMode === 'laptop_hotspot') return 'Hotspot relay (recorded delays, in order)'
    return `Custom median${delay != null ? ` ${delay} ms` : ''} (recorded shape, in order)`
  }
  return 'Network hop'
}

function makePairs(baseline: [number, number], window: [number, number], seed: number, baselineTotal = 30) {
  return Array.from({ length: baselineTotal + 10 }, (_, index) => {
    const wave = Math.sin((index + 1) * 1.71 + seed) * 0.55 + Math.cos((index + 1) * 0.93) * 0.35
    const target = index < baselineTotal ? baseline : window
    return { ppse_ms: target[0] + wave, aid_ms: target[1] + wave * 1.3 }
  })
}

function previewResult(verdict: Verdict, card: string, condition: Condition, delay: number, baselineTotal = 30): Result {
  const result = basePreviewResult(verdict, card, condition, delay, baselineTotal)
  // Small run-to-run variation so repeated previews do not produce identical numbers.
  const j = () => Math.round((Math.random() - 0.5) * 6) / 10
  const v = result.v2
  const dw = j()
  const gap = Math.max(0.3, Math.round((v.window_gap_ms + j()) * 10) / 10)
  return { ...result, pairs: result.pairs?.map((pair, index) => (index < baselineTotal ? pair : { ppse_ms: pair.ppse_ms + dw, aid_ms: pair.aid_ms + dw })), v2: { ...v, window_ppse_ms: Math.round((v.window_ppse_ms + dw) * 10) / 10, window_aid_ms: Math.round((v.window_aid_ms + dw) * 10) / 10, window_gap_ms: gap } }
}

function basePreviewResult(verdict: Verdict, card: string, condition: Condition, delay: number, baselineTotal = 30): Result {
  const base = {
    card_id: card,
    relay_routed: condition !== 'direct',
    injected_delay_ms: condition === 'software' ? delay : null,
    changepoint_z: '0.74',
    v1_comparison_only: { decision: verdict === 'RELAY' ? 'RELAY' : 'GENUINE' },
    baseline_jump: false,
    relay_mode: condition === 'software' ? 'laptop' : null,
    ensemble: { any_fired: verdict === 'RELAY', pair_rf_model_score: verdict === 'RELAY' ? 0.91 : 0.06, window_rf_model_score: verdict === 'RELAY' ? 0.97 : 0.01, sd_rule_ms: verdict === 'RELAY' ? 5.2 : 0.45,
      fired: { pair_rf_model: verdict === 'RELAY', window_rf_model: verdict === 'RELAY', sd_rule: verdict === 'RELAY' }, limits: { pair_rf_model: 0.457, window_rf_model: 0.827, sd_rule_ms: 3.31 } },
  }
  if (verdict === 'GENUINE') return { ...base, verdict, pairs: makePairs([51.2, 53.4], [51.5, 53.6], 1 + Math.random() * 6, baselineTotal), v2: { baseline_ppse_ms: 51.2, baseline_aid_ms: 53.4, window_ppse_ms: 51.5, window_aid_ms: 53.6, window_gap_ms: 2.1, gap_lo_ms: 1.4, gap_hi_ms: 2.9, z_same: 0.63, same_session_threshold: 3.5, z_gap: 0.48, gap_threshold: 3.2 } }
  if (verdict === 'RELAY') return { ...base, verdict, pairs: makePairs([51.2, 53.4], [61.1, 71.0], 2 + Math.random() * 6, baselineTotal), v2: { baseline_ppse_ms: 51.2, baseline_aid_ms: 53.4, window_ppse_ms: 61.1, window_aid_ms: 71.0, window_gap_ms: 9.9, gap_lo_ms: 1.4, gap_hi_ms: 2.9, z_same: 8.12, same_session_threshold: 3.5, z_gap: 6.84, gap_threshold: 3.2 } }
  return { ...base, verdict, pairs: makePairs([51.2, 53.4], [53.3, 56.1], 3 + Math.random() * 6, baselineTotal), v2: { baseline_ppse_ms: 51.2, baseline_aid_ms: 53.4, window_ppse_ms: 53.3, window_aid_ms: 56.1, window_gap_ms: 2.8, z_same: 2.14, same_session_threshold: 3.5, z_gap: null, gap_threshold: 3.2, gap_state: 'abstain', gap_reason: 'No enrolled per-card regression-residual' } }
}

// Visual identity for the illustrated card, keyed by profile network.
function cardTheme(network: string) {
  if (network === 'Visa') return 'visa'
  if (network === 'Mastercard') return 'mastercard'
  if (network === 'Timing-unprotected') return 'silver'
  return 'unknown'
}

// Stable, fake last four digits so each profile reads as a distinct card.
function cardLast4(id: string) {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 10000
  return String(hash).padStart(4, '0')
}

function NetworkMark({ network }: { network: string }) {
  if (network === 'Mastercard') return <span className="net-mark mc" aria-label="Mastercard"><i /><i /></span>
  if (network === 'Visa') return <span className="net-mark visa">VISA</span>
  if (network === 'Timing-unprotected') return <span className="net-mark text">NO TIMING</span>
  return <span className="net-mark text">UNPROFILED</span>
}

// Deltas are only meaningful between runs with the same card, data source and route.
function sameSetup(a: Run, b: Run) {
  return a.card_id === b.card_id && a.source === b.source && a.condition === b.condition && (a.injected_delay_ms ?? null) === (b.injected_delay_ms ?? null)
}

// one row of the detector panel: the name, whether it is a trained ML model or a rule, and its state
function CheckRow({ name, kind, value, ready }: { name: string; kind: 'ML MODEL' | 'RULE'; value: boolean | null | undefined; ready: boolean }) {
  return <div className="detector-row"><span>{name} <small className={`kind-tag ${kind === 'ML MODEL' ? 'model' : 'rule'}`}>{kind}</small></span><strong className={ready ? (value ? 'text-relay' : value == null ? 'text-faint' : 'text-genuine') : 'text-faint'}>{ready ? (value == null ? 'Unavailable' : value ? 'Triggered' : 'Within limit') : 'Pending'}</strong></div>
}

function CheckEntry({ name, kind, value, missing = 'Unavailable' }: { name: string; kind: 'ML MODEL' | 'RULE'; value: boolean | null | undefined; missing?: string }) {
  return <div><dt>{name} <small className={`kind-tag ${kind === 'ML MODEL' ? 'model' : 'rule'}`}>{kind}</small></dt><dd className={value ? 'text-relay' : value == null ? 'text-faint' : 'text-genuine'}>{value == null ? missing : value ? 'Triggered' : 'Within limit'}</dd></div>
}

function ruleStates(result: Result) {
  const v = result.v2
  // live results carry the server's own rule outcome; preview values fall back to comparing with the limit
  const same = v.same_session_fired ?? (v.z_same != null && v.same_session_threshold != null ? v.z_same > v.same_session_threshold : null)
  const gap = v.gap_state === 'relay' ? true : v.gap_state === 'genuine' ? false : v.gap_state === 'abstain' ? null : v.z_gap != null && v.gap_threshold != null ? v.z_gap > v.gap_threshold : null
  const ensemble = result.ensemble?.any_fired ?? null
  const pair = result.ensemble?.fired?.pair_rf_model ?? null
  const window = result.ensemble?.fired?.window_rf_model ?? null
  const spread = result.ensemble?.fired?.sd_rule ?? null
  return { same, gap, ensemble, pair, window, spread }
}

// same words as the OLED screens of firmware 06, so the page and the display agree
const verdictHeadline: Record<Verdict, string> = { GENUINE: 'GENUINE', RELAY: 'SUSPECTED RELAY', UNCERTAIN: 'VERIFY PIN', NO_RELAY_SIGNS: 'GENUINE' }
const oledScreen: Record<Verdict, string> = { GENUINE: 'GENUINE / timing ok', RELAY: 'SUSPECTED / relay timing', UNCERTAIN: 'VERIFY / PIN', NO_RELAY_SIGNS: 'GENUINE / timing ok' }

function Badge({ verdict }: { verdict: Verdict }) {
  return <span className={`verdict-badge ${verdict === 'NO_RELAY_SIGNS' ? 'genuine' : verdict.toLowerCase()}`}>{verdict === 'NO_RELAY_SIGNS' ? 'GENUINE' : verdict}</span>
}

function StatusDot({ state, children }: { state: 'ok' | 'bad' | 'warn' | 'idle'; children: ReactNode }) {
  return <span className={`status-dot ${state}`}><i />{children}</span>
}

type Choice = { value: string; label: string }

// Rounded dropdown used instead of <select>: the open list of a native select is drawn by Windows with sharp edges
function Dropdown({ value, choices, onChange, label, disabled = false, className = '', placeholder = 'Choose…' }: { value: string; choices: Choice[]; onChange: (value: string) => void; label: string; disabled?: boolean; className?: string; placeholder?: string }) {
  const [open, setOpen] = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const box = useRef<HTMLDivElement | null>(null)
  // nothing picked yet: show the placeholder instead of quietly picking the first choice
  const selected = choices.find((choice) => choice.value === value)

  // close the list when clicking anywhere else on the page
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: globalThis.MouseEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', closeOutside)
    return () => document.removeEventListener('mousedown', closeOutside)
  }, [open])

  const pick = (choice: Choice) => { onChange(choice.value); setOpen(false) }
  const openList = () => { setHighlighted(selected ? choices.indexOf(selected) : 0); setOpen(true) }

  const onKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') { setOpen(false); return }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) { openList(); return }
      const step = event.key === 'ArrowDown' ? 1 : -1
      setHighlighted((index) => (index + step + choices.length) % choices.length)
    }
    if ((event.key === 'Enter' || event.key === ' ') && open) { event.preventDefault(); pick(choices[highlighted]) }
  }

  return (
    <div className={`dropdown ${open ? 'open' : ''} ${className}`} ref={box}>
      <button type="button" className="dropdown-trigger" aria-label={label} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => (open ? setOpen(false) : openList())} onKeyDown={onKey}>
        <span className={selected ? '' : 'dropdown-placeholder'}>{selected ? selected.label : placeholder}</span><Icon name="down" size={14} />
      </button>
      {open && (
        <ul className="dropdown-menu" role="listbox" aria-label={label}>
          {choices.map((choice, index) => <li key={choice.value} role="option" aria-selected={choice.value === value} className={`${choice.value === value ? 'selected' : ''} ${index === highlighted ? 'highlighted' : ''}`} onMouseEnter={() => setHighlighted(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => pick(choice)}>{choice.label}{choice.value === value && <Icon name="check" size={14} />}</li>)}
        </ul>
      )}
    </div>
  )
}

type RouteProps = {
  relayType: string
  onRelayType: (relayType: string) => void
  fastMode: boolean
  onFastMode: (fastMode: boolean) => void
  fastModeAvailable: boolean
  condition: Condition
  onCondition: (condition: Condition) => void
  delayText: string
  onDelayText: (text: string) => void
  delay: number
  hopIp: string
  onHopIp: (ip: string) => void
  needsHopIp: boolean
  hopIpProblem: string
  disabled?: boolean
}

// relay route settings (direct, software delay in ms, or network hop IP), shared by the operator and merchant views
function RouteSettings({ relayType, onRelayType, fastMode, onFastMode, fastModeAvailable, condition, onCondition, delayText, onDelayText, delay, hopIp, onHopIp, needsHopIp, hopIpProblem, disabled = false }: RouteProps) {
  return (
    <>
      <label className="inline-input"><span>Fast mode (10 + 10 pairs)</span><input type="checkbox" disabled={disabled || !fastModeAvailable} checked={fastMode} onChange={(event) => onFastMode(event.target.checked)} /></label>
      {fastMode && <small className="field-note">20 pairs instead of 40. Only the two random forest models and the standard-deviation rule decide; the frozen per-card code needs 30 baseline pairs, so it does not run; a clean tap still reads GENUINE. Scored on existing data (notebook Step 8.7 and Section 13), not tested live.</small>}
      <div className="segmented full">{(['direct', 'software', 'network'] as Condition[]).map((item) => <button key={item} className={condition === item ? 'selected' : ''} disabled={disabled} onClick={() => onCondition(item)}>{item === 'software' ? 'Software' : item === 'network' ? 'Network' : 'Direct'}</button>)}</div>
      {condition === 'software' && relayType === 'custom' && <label className="inline-input"><span>Delay</span><input type="number" inputMode="numeric" min={MIN_DELAY_MS} max={MAX_DELAY_MS} step="1" disabled={disabled} value={delayText} onChange={(event) => onDelayText(event.target.value.slice(0, 3))} onBlur={() => onDelayText(String(delay))} /><small>ms · {MIN_DELAY_MS}–{MAX_DELAY_MS}</small></label>}
      {condition === 'software' && <label className="inline-input"><span>Relay type</span><select disabled={disabled} value={relayType} onChange={(event) => onRelayType(event.target.value)}><option value="wifi">Wi-Fi relay (recorded delays, in order)</option><option value="hotspot">Hotspot relay (recorded delays, in order)</option><option value="custom">Custom median (recorded shape)</option></select></label>}
      {condition === 'software' && <small className="field-note">Each command gets the next delay from a recorded real-hop tap on my own network, in the order it happened. Delays above 100 ms are cut to 100 ms. These recordings are part of the data the detector was trained on, so this shows the detector working, not how accurate it is. It is not a radio relay between two phones.</small>}
      {condition === 'software' && relayType === 'custom' && delay > VALIDATED_DELAY_MS && <small className="field-note">Above {VALIDATED_DELAY_MS} ms is outside the tested range (2–20 ms). Shown for demonstration only.</small>}
      {condition === 'network' && <input aria-label="Echo-server IP" aria-invalid={needsHopIp || !!hopIpProblem} className={needsHopIp || hopIpProblem ? 'needs-value' : ''} disabled={disabled} value={hopIp} maxLength={15} inputMode="decimal" onChange={(event) => onHopIp(event.target.value.replace(/[^0-9.]/g, ''))} placeholder="Echo-server IP, e.g. 192.168.1.20" />}
      {condition === 'network' && hopIpProblem && <small className="error-text">{hopIpProblem}</small>}
    </>
  )
}

function TimingChart({ result, compact = false }: { result: Result; compact?: boolean }) {
  const [hover, setHover] = useState<number | null>(null)
  const width = 760
  const height = compact ? 190 : 330
  const pad = { l: 46, r: 18, t: 18, b: 54 }
  const plotW = width - pad.l - pad.r
  const plotH = height - pad.t - pad.b
  const v = result.v2
  const values = result.pairs?.flatMap((pair) => [pair.ppse_ms, pair.aid_ms]) ?? [v.baseline_ppse_ms, v.baseline_aid_ms, v.window_ppse_ms, v.window_aid_ms]
  const min = Math.max(0, Math.floor(Math.min(...values) - 8))
  const max = Math.ceil(Math.max(...values) + 8)
  const y = (value: number) => pad.t + plotH - ((value - min) / (max - min)) * plotH

  if (!result.pairs?.length) {
    const bars = [
      ['Baseline PPSE', v.baseline_ppse_ms, 'ppse'],
      ['Baseline AID', v.baseline_aid_ms, 'aid'],
      ['Window PPSE', v.window_ppse_ms, 'ppse'],
      ['Window AID', v.window_aid_ms, 'aid'],
    ] as const
    return (
      <div className="chart-wrap">
        <svg className="timing-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Aggregate timing comparison">
          {[0, 0.25, 0.5, 0.75, 1].map((tick) => <g key={tick}><line className="grid-line" x1={pad.l} x2={width - pad.r} y1={pad.t + plotH * tick} y2={pad.t + plotH * tick} /><text x={pad.l - 10} y={pad.t + plotH * tick + 4} textAnchor="end">{Math.round(max - (max - min) * tick)}</text></g>)}
          {bars.map(([label, value, kind], index) => {
            const x = pad.l + 52 + index * 165
            return <g key={label} onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)}><rect className={`bar ${kind}`} x={x} y={y(value)} width="62" height={pad.t + plotH - y(value)} /><text x={x + 31} y={height - 12} textAnchor="middle">{label}</text>{hover === index && <g className="chart-tooltip"><rect x={x - 30} y={Math.max(4, y(value) - 42)} width="122" height="34" /><text x={x - 20} y={Math.max(4, y(value) - 21)}>{label}</text><text x={x + 82} y={Math.max(4, y(value) - 21)} textAnchor="end">{fmt(value)} ms</text></g>}</g>
          })}
        </svg>
        <div className="chart-note">Pair-level observations were not returned by the backend.</div>
      </div>
    )
  }

  const pairs = result.pairs
  const baselineCount = pairs.length - 10   // 30, or 10 in fast mode
  const x = (index: number) => pad.l + (index / (pairs.length - 1)) * plotW
  const move = (event: MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const cursor = ((event.clientX - box.left) / box.width) * width
    setHover(Math.max(0, Math.min(pairs.length - 1, Math.round(((cursor - pad.l) / plotW) * (pairs.length - 1)))))
  }
  const tipX = hover == null ? 0 : Math.min(Math.max(x(hover) + 10, pad.l), width - 170)
  return (
    <svg className="timing-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Pair-level PPSE and AID timing" onMouseMove={move} onMouseLeave={() => setHover(null)}>
      <rect className="decision-zone" x={x(baselineCount - 0.5)} y={pad.t} width={x(pairs.length - 1) - x(baselineCount - 0.5)} height={plotH} />
      {[0, 0.25, 0.5, 0.75, 1].map((tick) => <g key={tick}><line className="grid-line" x1={pad.l} x2={width - pad.r} y1={pad.t + plotH * tick} y2={pad.t + plotH * tick} /><text x={pad.l - 10} y={pad.t + plotH * tick + 4} textAnchor="end">{Math.round(max - (max - min) * tick)}</text></g>)}
      {Array.from(new Set([0, 5, 10, 15, 20, 25, 30, 35, pairs.length - 1].filter((tick) => tick < pairs.length))).map((tick) => <text key={tick} x={x(tick)} y={pad.t + plotH + 18} textAnchor="middle">{tick + 1}</text>)}
      <line className="split-line" x1={x(baselineCount - 0.5)} x2={x(baselineCount - 0.5)} y1={pad.t} y2={pad.t + plotH} />
      <text className="zone-label" x={x((baselineCount - 1) / 2)} y={pad.t + plotH + 44} textAnchor="middle">Baseline · {baselineCount} pairs</text>
      <text className="zone-label" x={x(baselineCount + 4.5)} y={pad.t + plotH + 44} textAnchor="middle">Decision · 10 pairs</text>
      {pairs.map((pair, index) => <g key={index}><line className="pair-link" x1={x(index)} x2={x(index)} y1={y(pair.ppse_ms)} y2={y(pair.aid_ms)} /><rect className="point ppse" x={x(index) - 3} y={y(pair.ppse_ms) - 3} width="6" height="6" /><rect className="point aid" x={x(index) - 3} y={y(pair.aid_ms) - 3} width="6" height="6" /></g>)}
      {hover != null && (
        <g className="chart-tooltip">
          <line className="hover-line" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + plotH} />
          <rect x={tipX} y={pad.t + 8} width="150" height="68" />
          <text x={tipX + 10} y={pad.t + 27}>Pair {hover + 1} · {hover < baselineCount ? 'Baseline' : 'Decision'}</text>
          <text x={tipX + 10} y={pad.t + 47}>PPSE</text><text x={tipX + 140} y={pad.t + 47} textAnchor="end">{fmt(pairs[hover].ppse_ms)} ms</text>
          <text x={tipX + 10} y={pad.t + 64}>AID</text><text x={tipX + 140} y={pad.t + 64} textAnchor="end">{fmt(pairs[hover].aid_ms)} ms</text>
        </g>
      )}
    </svg>
  )
}

export default function App() {
  const [page, setPage] = useState<Page>('workspace')
  const [returnPage, setReturnPage] = useState<Page>('workspace')
  const [role, setRole] = useState<Role>(() => {
    try {
      const saved = localStorage.getItem('proxima_role')
      return saved === 'research' || saved === 'merchant' ? saved : 'operator'
    } catch { return 'operator' }
  })
  const [mode, setMode] = useState<Mode>('live')
  const [connection, setConnection] = useState<Connection>('checking')
  const [ports, setPorts] = useState<Port[]>([])
  const [selectedPort, setSelectedPort] = useState('')
  const [manualPort, setManualPort] = useState('')
  const [reader, setReader] = useState<Reader | null>(null)
  const [card, setCard] = useState('')  // no default card: the operator must pick the card they will tap
  const [condition, setCondition] = useState<Condition>('direct')
  const [delayText, setDelayText] = useState('10')
  const [fastMode, setFastMode] = useState(false)
  const [fastModeAvailable, setFastModeAvailable] = useState(false)
  const baselineTotal = fastMode ? 10 : 30
  const [relayType, setRelayType] = useState('custom')
  const delay = Math.min(MAX_DELAY_MS, Math.max(MIN_DELAY_MS, Math.round(Number(delayText)) || MIN_DELAY_MS))
  const plannedRelayMode = relayType === 'custom' ? 'laptop' : `laptop_${relayType}`
  const [hopIp, setHopIp] = useState('')
  const [hopConnected, setHopConnected] = useState(false)
  const [previewVerdict, setPreviewVerdict] = useState<Verdict | 'AUTO'>('AUTO')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [progress, setProgress] = useState<Progress>(emptyProgress)
  const [runs, setRuns] = useState<Run[]>([])
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [events, setEvents] = useState<LogEvent[]>([])
  const [error, setError] = useState('')
  const [detailsOpen, setDetailsOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  const runAbort = useRef<AbortController | null>(null)
  const runCounter = useRef(0)
  const runMeta = useRef<{ origin: Run['origin']; amount?: string }>({ origin: 'workspace' })
  const [cooling, setCooling] = useState(false)
  const eventId = useRef(0)

  const profile = profiles.find((item) => item.id === card) ?? noCardProfile
  const offline = mode === 'live' && connection === 'offline'
  const ready = mode === 'preview' || connection === 'ready'
  const needsHopIp = mode === 'live' && condition === 'network' && !hopIp.trim()
  const hopIpProblem = condition === 'network' ? hopIpError(hopIp.trim()) : ''
  const badHopIp = mode === 'live' && !!hopIpProblem
  const canStart = ready && !!card && !needsHopIp && !badHopIp && !cooling
  const startHint = !ready ? '' : !card ? 'Choose the card you will tap first.' : cooling ? 'Reader is finishing the cancelled run…' : needsHopIp ? 'Enter the echo-server IP in Advanced setup to use a network hop.' : badHopIp ? 'Fix the echo-server IP in Advanced setup.' : ''
  // Preview defaults to the result implied by the configured route, avoiding "Direct" runs that end as RELAY.
  const resolvedPreviewVerdict: Verdict = previewVerdict === 'AUTO' ? (condition === 'direct' ? 'GENUINE' : 'RELAY') : previewVerdict
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? runs[0]
  const routeProps: RouteProps = { relayType, onRelayType: setRelayType, fastMode, onFastMode: (value: boolean) => { setFastMode(value); setProgress({ ...emptyProgress, baseline_total: value ? 10 : 30 }) }, fastModeAvailable, condition, onCondition: setCondition, delayText, onDelayText: setDelayText, delay, hopIp, onHopIp: setHopIp, needsHopIp, hopIpProblem, disabled: phase === 'measuring' }
  const nav = useMemo(() => {
    const all: [Page, string, string][] = [['workspace', 'Test Workspace', 'workspace'], ['history', 'Run History', 'history'], ['datasets', 'Recorded Datasets', 'data'], ['profiles', 'Card Profiles', 'card'], ['diagnostics', 'Diagnostics', 'diagnostics']]
    if (role === 'merchant') return all.filter(([id]) => id === 'workspace' || id === 'history')
    return role === 'operator' ? all.filter(([id]) => id === 'workspace' || id === 'history' || id === 'diagnostics') : all
  }, [role])

  const log = (text: string, level: LogEvent['level'] = 'INFO') => {
    eventId.current += 1
    const id = eventId.current
    setEvents((items) => [{ id, time: new Date().toLocaleTimeString([], { hour12: false }), level, text }, ...items].slice(0, 300))
  }

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current)
    timer.current = null
  }

  const checkService = async () => {
    setConnection('checking')
    setError('')
    try {
      const data = await readJson(await fetch(`${API_BASE}/ports`))
      setPorts(data.ports || [])
      try { setFastModeAvailable(!!(await readJson(await fetch(`${API_BASE}/health`))).fast_mode_available) } catch { setFastModeAvailable(false) }
      setSelectedPort(data.default || data.ports?.[0]?.device || '')
      setReader(null)
      setConnection('disconnected')
      log(`Backend online · ${data.ports?.length ?? 0} serial ports reported`, 'OK')
    } catch {
      setReader(null)
      setConnection('offline')
      log(`Backend unreachable at ${API_BASE}`, 'ERROR')
    }
  }

  useEffect(() => {
    checkService()
    return stopTimer
  }, [])

  const post = async (path: string, body: Record<string, unknown> = {}, signal?: AbortSignal) => readJson(await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  }))

  const chooseMode = (next: Mode) => {
    if (next === mode) return
    setMode(next)
    setPhase('idle')
    setError('')
    setProgress(emptyProgress)
    log(next === 'preview' ? 'Preview mode enabled' : 'Live mode enabled', next === 'preview' ? 'WARN' : 'INFO')
  }

  const chooseRole = (next: Role) => {
    setRole(next)
    if (phase === 'result' || phase === 'invalid') { setPhase('idle'); setProgress(emptyProgress) }
    if (next === 'operator' && (page === 'datasets' || page === 'profiles' || page === 'evidence')) setPage('workspace')
    if (next === 'merchant' && page !== 'workspace' && page !== 'history') setPage('workspace')
    try { localStorage.setItem('proxima_role', next) } catch { /* local preference only */ }
  }

  const connect = async () => {
    if (offline || mode === 'preview') return
    const port = manualPort.trim() || selectedPort
    setConnection('connecting')
    setError('')
    log(`Connecting reader · ${port || 'server default'}`)
    try {
      const data = await post('/connect', port ? { port } : {})
      const next = { port: port || 'Server default', firmware: data.firmware || 'Unknown', library: data.library || 'Unreported' }
      setReader(next)
      setConnection('ready')
      log(`Reader connected · ${next.port} · firmware ${next.firmware} · PN532 ${next.library}`, 'OK')
    } catch (err) {
      const serviceLost = err instanceof TypeError
      setReader(null)
      setConnection(serviceLost ? 'offline' : 'disconnected')
      setError(serviceLost ? 'Backend unreachable' : errorText(err))
      log(`Reader connection failed · ${serviceLost ? 'backend unreachable' : errorText(err)}`, 'ERROR')
    }
  }

  const configureRoute = async () => {
    if (condition === 'direct') {
      await post('/relay', { on: false })
      return
    }
    if (condition === 'software') {
      await post('/relay', { on: true, mode: 'laptop', delay_ms: delay, profile: relayType })
      return
    }
    if (!hopIp.trim()) throw new Error('Echo-server IP is required for a network hop')
    await post('/connect_hop', { ip: hopIp.trim() })
    setHopConnected(true)
    await post('/relay', { on: true, mode: 'real_hop' })
  }

  const save = (result: Result, source: Run['source']) => {
    const now = new Date()
    runCounter.current += 1
    const id = `${now.toISOString().slice(0, 10).replace(/-/g, '')}-${String(runCounter.current).padStart(3, '0')}`
    const run: Run = { ...result, id, source, condition, ...runMeta.current, date: now.toLocaleDateString([], { year: 'numeric', month: '2-digit', day: '2-digit' }), time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) }
    setRuns((items) => [run, ...items])
    setSelectedRunId(id)
  }

  const runPreview = () => {
    let baseline = 0
    let windowCount = 0
    log(`Preview run started · ${card} · ${conditionLabel(condition, delay, plannedRelayMode)}`, 'WARN')
    timer.current = setInterval(() => {
      if (baseline < baselineTotal) baseline += 1
      else if (windowCount < 10) windowCount += 1
      else {
        stopTimer()
        const result = previewResult(resolvedPreviewVerdict, card, condition, delay, baselineTotal)
        save(result, 'PREVIEW')
        setPhase('result')
        log(`Preview result · ${verdictHeadline[result.verdict]} · illustrative values`, 'WARN')
        return
      }
      setProgress({ baseline_done: baseline, baseline_total: baselineTotal, window_done: windowCount, window_total: 10 })
    }, 85)
  }

  const runLive = async () => {
    const controller = new AbortController()
    runAbort.current = controller
    try {
      await configureRoute()
      log(`Live run started · ${card} · ${conditionLabel(condition, delay, plannedRelayMode)}`)
      timer.current = setInterval(async () => {
        try { setProgress(await (await fetch(`${API_BASE}/progress`)).json()) } catch { /* /tap is authoritative */ }
      }, 400)
      const result = await post('/tap', { card_id: card, fast: fastMode }, controller.signal) as Result
      stopTimer()
      save(result, 'LIVE')
      setPhase('result')
      log(`Run completed · ${verdictHeadline[result.verdict]} · window gap ${fmt(result.v2.window_gap_ms)} ms`, result.verdict === 'RELAY' ? 'ERROR' : result.verdict === 'UNCERTAIN' ? 'WARN' : 'OK')
    } catch (err) {
      stopTimer()
      if (controller.signal.aborted) return
      if (err instanceof TypeError) {
        setConnection('offline')
        setReader(null)
      }
      setError(err instanceof TypeError ? 'Backend unreachable' : errorText(err))
      setPhase('invalid')
      log(`No detector result · ${errorText(err)}`, 'ERROR')
      // the server may have dropped the reader or the hop (USB pulled, echo server gone): show what it really has now
      if (!(err instanceof TypeError)) {
        try {
          const health = await (await fetch(`${API_BASE}/health`)).json()
          if (!health.hardware_connected) { setReader(null); setConnection('disconnected'); log('Reader marked disconnected by the server · connect again', 'WARN') }
          setHopConnected(!!health.hop_connected)
        } catch { /* the error above is already shown */ }
      }
    } finally {
      if (runAbort.current === controller) runAbort.current = null
    }
  }

  const start = (meta: { origin: Run['origin']; amount?: string } = { origin: 'workspace' }) => {
    if (!canStart) return
    runMeta.current = meta
    stopTimer()
    setError('')
    setDetailsOpen(false)
    setProgress(emptyProgress)
    setPhase('measuring')
    if (mode === 'preview') runPreview()
    else runLive()
  }

  const reset = () => {
    stopTimer()
    setPhase('idle')
    setError('')
    setDetailsOpen(false)
    setProgress(emptyProgress)
    setPage('workspace')
  }

  const cancelRun = () => {
    stopTimer()
    runAbort.current?.abort()
    runAbort.current = null
    setProgress(emptyProgress)
    setPhase('idle')
    if (mode === 'live') {
      setCooling(true)
      setTimeout(() => setCooling(false), 4000)
    }
    log('Run cancelled by operator · no result saved', 'WARN')
  }

  const chooseCard = async (next: string) => {
    setCard(next)
    if (phase !== 'measuring') setPhase('idle')
    if (mode === 'live' && connection === 'ready') {
      try {
        await post('/reset')
        log(`Reader state reset for ${next}`)
      } catch (err) {
        log(`Card reset failed · ${errorText(err)}`, 'ERROR')
      }
    }
  }

  const openEvidence = (run: Run, from: Page = page) => {
    setSelectedRunId(run.id)
    setReturnPage(from)
    setPage('evidence')
  }

  const deltaFor = (run: Run) => {
    const index = runs.findIndex((item) => item.id === run.id)
    const previous = runs.slice(index + 1).find((item) => sameSetup(item, run))
    return previous ? { value: run.v2.window_gap_ms - previous.v2.window_gap_ms, previous } : null
  }

  const backendState = offline ? 'Backend unreachable' : connection === 'checking' ? 'Checking backend' : mode === 'preview' ? 'Preview mode' : 'Backend connected'
  const pageTitle = page === 'workspace' ? (role === 'merchant' ? 'Merchant Terminal' : phase === 'measuring' ? 'Running Test' : 'Test Workspace') : page === 'history' ? 'Run History' : page === 'datasets' ? 'Recorded Datasets' : page === 'profiles' ? 'Card Profiles' : page === 'diagnostics' ? 'Diagnostics' : 'Evidence & Analysis'

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><img className="brand-icon" src="/favicon.svg" alt="" /><img className="logo" src="/proxima-wordmark-dark.svg" alt="Proxima" /></div>
        <nav aria-label="Primary">
          {nav.map(([id, label, icon]) => <button key={id} className={page === id || (page === 'evidence' && id === returnPage) ? 'active' : ''} onClick={() => setPage(id)}><Icon name={icon} />{label}{id === 'history' && runs.length > 0 && <em>{runs.length}</em>}</button>)}
        </nav>
        <div className="sidebar-footer">
          <StatusDot state={offline ? 'bad' : connection === 'checking' ? 'idle' : mode === 'preview' ? 'warn' : 'ok'}>{backendState}</StatusDot>
          <span>Hybrid detector · Research prototype</span>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div>
            {page === 'evidence' && <button className="back-link" onClick={() => setPage(returnPage)}><Icon name="back" size={15} />Back</button>}
            <div className="title-row"><h1>{pageTitle}</h1>{page === 'workspace' && phase === 'measuring' && <span className="live-chip">{mode === 'preview' ? 'Preview' : 'Live'}</span>}{page === 'evidence' && selectedRun && <Badge verdict={selectedRun.verdict} />}</div>
          </div>
          <div className="top-actions">
            <div className="segmented" aria-label="Role view">{(['operator', 'research', 'merchant'] as Role[]).map((item) => <button key={item} className={role === item ? 'selected' : ''} disabled={phase === 'measuring'} onClick={() => chooseRole(item)}>{item[0].toUpperCase() + item.slice(1)}</button>)}</div>
            <span className="prototype-tag">Research Prototype · Hybrid detector</span>
          </div>
        </header>

        <main className="content">
          {page === 'workspace' && role === 'merchant' && (
            <>
              {mode === 'preview' && <div className="preview-strip"><Icon name="info" />Interface preview · illustrative values · no hardware measurement</div>}
              <MerchantView
                phase={phase}
                progress={progress}
                run={phase === 'result' ? selectedRun : undefined}
                error={error}
                ready={ready}
                canCharge={canStart}
                chargeHint={startHint}
                offline={offline}
                checking={mode === 'live' && connection === 'checking'}
                mode={mode}
                card={card}
                condition={condition}
                delay={delay}
                onMode={chooseMode}
                onCard={chooseCard}
                onScenario={(relay) => { setCondition(relay ? 'software' : 'direct'); if (phase !== 'measuring') setPhase('idle') }}
                onCharge={(amount) => start({ origin: 'merchant', amount })}
                onNewSale={reset}
                onCancel={cancelRun}
                onRetry={checkService}
                onEvidence={() => selectedRun && openEvidence(selectedRun, 'workspace')}
                reader={reader}
                connecting={connection === 'connecting'}
                ports={ports}
                selectedPort={selectedPort}
                onPort={setSelectedPort}
                onConnect={connect}
                routeProps={routeProps}
              />
            </>
          )}

          {page === 'workspace' && role !== 'merchant' && (
            <>
              {mode === 'preview' && <div className="preview-strip"><Icon name="info" />Interface preview · illustrative values · no hardware measurement</div>}
              {phase === 'idle' && (
                <section className="workspace-panel">
                  <div className="workspace-primary">
                    {mode === 'live' && connection === 'checking' ? (
                      <div className="ready-banner skeleton"><span className="sk sk-icon" /><span className="sk sk-text" /></div>
                    ) : (
                      <div className={`ready-banner ${offline ? 'bad' : ready ? 'ok' : 'warn'}`}>
                        <span><Icon name={offline ? 'alert' : ready ? 'check' : 'info'} /></span>
                        <div><strong>{offline ? 'Backend Offline' : ready ? 'Ready to test' : 'Reader Not Connected'}</strong><small>{offline ? 'Reader controls are locked until the local service responds.' : ready ? (mode === 'preview' ? `Press Start to run a simulated ${baselineTotal + 10}-pair test.` : 'Press Start, then hold the card on the reader.') : 'Connect the reader before starting a live run.'}</small></div>
                        <span className="banner-actions">
                          {offline && <button className="button secondary" onClick={checkService}><Icon name="retry" size={15} />Retry</button>}
                          {!ready && <button className="button ghost" onClick={() => chooseMode('preview')}>Use Preview</button>}
                          {!offline && !ready && <button className="button secondary" onClick={() => setAdvancedOpen(true)}>Set up reader</button>}
                        </span>
                      </div>
                    )}

                    <div className="config-tiles">
                      <div className="config-tile">
                        <Icon name="reader" />
                        <span>Reader</span>
                        <strong className="mono">{mode === 'preview' ? 'Simulated' : reader?.port || 'Not connected'}</strong>
                        <small>{mode === 'preview' ? 'Simulated · no hardware needed' : reader ? `PN532 ${reader.library} · FW ${reader.firmware}` : offline ? 'Backend unavailable' : 'Serial device required'}</small>
                      </div>
                      <div className="config-tile">
                        <Icon name="card" />
                        <span>Card Profile</span>
                        <Dropdown className="tile-dropdown" label="Card profile" value={card} placeholder="Choose a card" onChange={chooseCard} choices={profiles.map((item) => ({ value: item.id, label: item.id }))} />
                        <small>{card ? `${profile.network} · per-card regression-residual ${profile.gap.toLowerCase()}` : 'Required before a test'}</small>
                      </div>
                      <div className="config-tile">
                        <Icon name="route" />
                        <span>Condition</span>
                        <strong>{conditionLabel(condition, condition === 'software' ? delay : null, plannedRelayMode)}</strong>
                        <small>{condition === 'direct' ? 'No configured relay route' : condition === 'software' ? 'Software simulation' : hopIp || (needsHopIp ? 'Echo-server IP required' : 'Echo server')}</small>
                      </div>
                    </div>

                    <div className="start-row">
                      <button className="button primary large" onClick={() => start()} disabled={!canStart}>{mode === 'preview' ? 'Start Preview' : 'Start Test'}<Icon name="arrow" size={17} /></button>
                      {startHint && <span className="start-hint" role="status">{startHint}</span>}
                      <button className="advanced-toggle" onClick={() => setAdvancedOpen(!advancedOpen)}>Advanced setup<Icon name={advancedOpen ? 'down' : 'chevron'} size={15} /></button>
                      <div className="segmented mode-switch" aria-label="Run mode"><button className={mode === 'live' ? 'selected' : ''} onClick={() => chooseMode('live')}>Live</button><button className={mode === 'preview' ? 'selected' : ''} onClick={() => chooseMode('preview')}>Preview</button></div>
                    </div>

                    {advancedOpen && (
                      <div className="advanced-grid">
                        {mode === 'live' ? <fieldset disabled={offline}>
                          <legend>Serial device</legend>
                          {ports.length ? <Dropdown label="Serial device" value={selectedPort} onChange={setSelectedPort} choices={[...ports.map((port) => ({ value: port.device, label: `${port.device} · ${port.description}` })), { value: '', label: 'Server default' }]} /> : <input value={manualPort} onChange={(event) => setManualPort(event.target.value)} placeholder="COM4 or /dev/ttyUSB0" />}
                          <button className="button secondary" onClick={connect}>{connection === 'connecting' ? 'Connecting' : connection === 'ready' ? 'Reconnect' : 'Connect reader'}</button>
                          {error && !offline && <small className="error-text">{error}</small>}
                          {offline && <small className="field-note">Available when the backend is online.</small>}
                        </fieldset> : <fieldset>
                          <legend>Simulated result</legend>
                          <Dropdown label="Simulated result" value={previewVerdict} onChange={(value) => setPreviewVerdict(value as Verdict | 'AUTO')} choices={[{ value: 'AUTO', label: `Match condition (${condition === 'direct' ? 'Genuine' : 'Relay'})` }, { value: 'GENUINE', label: 'Force Genuine' }, { value: 'RELAY', label: 'Force Relay' }, { value: 'UNCERTAIN', label: 'Force Uncertain' }, { value: 'NO_RELAY_SIGNS', label: 'Force Genuine (card not profiled)' }]} />
                          <small className="field-note">Preview uses illustrative timing, not the reader.</small>
                        </fieldset>}
                        <fieldset>
                          <legend>Condition</legend>
                          <RouteSettings {...routeProps} />
                        </fieldset>
                      </div>
                    )}
                  </div>
                  <div className="reader-visual">
                    <div className="tap-scene" aria-hidden="true">
                      <div className={`tap-card net-${cardTheme(profile.network)}`}>
                        <div className="tap-card-top"><span className="issuer">PROXIMA<small>TEST CARD</small></span><svg viewBox="0 0 24 24"><path d="M8 7a7 7 0 0 1 0 10" /><path d="M12 4.5a11 11 0 0 1 0 15" /><path d="M16 2a15 15 0 0 1 0 20" /></svg></div>
                        <span className="chip"><i /><i /><i /></span>
                        <div className="tap-card-number">•••• {cardLast4(card)}</div>
                        <div className="tap-card-bottom">
                          <span className="tap-card-id">{card ? card.replace('_', ' ').toUpperCase() : 'CHOOSE CARD'}</span>
                          <NetworkMark network={profile.network} />
                        </div>
                      </div>
                      <div className="card-shadow" />
                      <div className="signal-arcs"><i /><i /><i /></div>
                      <div className="reader-device">
                        <img src="/favicon.svg" alt="" />
                        <span className={ready ? 'ready' : offline ? 'offline' : 'pending'}><i />{ready ? 'READY' : offline ? 'OFFLINE' : 'NOT CONNECTED'}</span>
                      </div>
                    </div>
                    <strong>{offline ? 'Reader unavailable' : mode === 'preview' ? 'Simulated tap' : ready ? 'Present card to reader' : 'Connect the reader'}</strong>
                    <span>{offline ? 'Retry the backend or switch to Preview' : mode === 'preview' ? `${baselineTotal + 10} illustrative timing pairs · no card needed` : ready ? `Hold steady for ${baselineTotal + 10} timing pairs` : 'Open Advanced setup to choose a serial device'}</span>
                  </div>
                </section>
              )}

              {phase === 'measuring' && (
                <section className="running-screen">
                  <div className="stage-row">
                    <div className={`stage ${progress.baseline_done < progress.baseline_total ? 'active' : 'done'}`}><b>1</b><div><strong>Baseline</strong><span>{progress.baseline_done} / {progress.baseline_total} pairs</span><i><em style={{ width: `${progress.baseline_done / progress.baseline_total * 100}%` }} /></i></div></div>
                    <div className={`stage ${progress.baseline_done >= progress.baseline_total ? 'active' : ''}`}><b>2</b><div><strong>Decision Window</strong><span>{progress.window_done} / {progress.window_total} pairs</span><i><em style={{ width: `${progress.window_done / progress.window_total * 100}%` }} /></i></div></div>
                  </div>
                  <div className="run-grid">
                    <div className="hold-panel"><div className="mini-card"><Icon name="card" size={48} /></div><div><h2>Hold card steady</h2><p>Do not remove or swap the card.</p></div></div>
                    <dl className="stage-details" aria-live="polite">
                      <div><dt>Current stage</dt><dd className="mono">{progress.baseline_done < progress.baseline_total ? 'Baseline collection' : 'Decision window'}</dd></div>
                      <div><dt>Total collected</dt><dd className="mono">{progress.baseline_done + progress.window_done} / {progress.baseline_total + progress.window_total} pairs</dd></div>
                      <div><dt>Condition</dt><dd>{conditionLabel(condition, condition === 'software' ? delay : null, plannedRelayMode)}</dd></div>
                      <div><dt>Profile</dt><dd className="mono">{card}</dd></div>
                    </dl>
                  </div>
                  <div className="pair-strip">
                    <div className="legend"><span><i className="ppse" />Collected pair</span><span>{mode === 'preview' ? 'Simulated pairs · illustrative only' : 'Timing values appear when the run completes'}</span></div>
                    <div className="ticks">{Array.from({ length: progress.baseline_total + progress.window_total }, (_, index) => <i key={index} className={index < progress.baseline_done || (index >= progress.baseline_total && index - progress.baseline_total < progress.window_done) ? `on ${index >= progress.baseline_total ? 'window' : ''}` : ''} />)}</div>
                    <div className="tick-labels"><span>1</span><span>10</span><span>20</span><span>30</span><span>40</span></div>
                    <button className="button secondary" onClick={cancelRun}>Cancel run</button>
                  </div>
                </section>
              )}

              {phase === 'invalid' && (
                <section className="result-banner invalid">
                  <span className="result-icon"><Icon name="alert" size={28} /></span>
                  <div><h2>No Detector Result</h2><p>{error}</p><small>Measurement or hardware failure — not an UNCERTAIN classification.</small></div>
                  <div className="result-actions"><button className="button primary" onClick={() => start(runMeta.current)} disabled={!canStart}>Retry Test</button><button className="button secondary" onClick={reset}>Back to Setup</button><button className="button secondary" onClick={() => setPage('diagnostics')}>Open Diagnostics</button></div>
                </section>
              )}

              {phase === 'result' && selectedRun && <ResultSummary run={selectedRun} delta={deltaFor(selectedRun)} detailsOpen={detailsOpen} setDetailsOpen={setDetailsOpen} onRunAgain={() => start(runMeta.current)} canRunAgain={canStart} onReset={reset} onEvidence={() => openEvidence(selectedRun, 'workspace')} />}

              {phase === 'idle' && runs[0] && (
                <button className="last-run" onClick={() => openEvidence(runs[0], 'workspace')}>
                  <span>Last run</span><Badge verdict={runs[0].verdict} /><strong className="mono">{fmt(runs[0].v2.window_gap_ms)} ms gap</strong><small>{runs[0].card_id} · {runs[0].time} · {runs[0].source}</small><Icon name="chevron" />
                </button>
              )}
            </>
          )}

          {page === 'evidence' && (selectedRun ? <EvidencePage run={selectedRun} delta={deltaFor(selectedRun)} /> : <Empty title="No run selected" body="Run evidence appears after a test completes." action="Start Test" onAction={reset} />)}
          {page === 'history' && <HistoryPage runs={runs} onOpen={(run) => openEvidence(run, 'history')} onStart={reset} />}
          {page === 'datasets' && <DatasetsPage />}
          {page === 'profiles' && <ProfilesPage selected={card} onSelect={(id) => { chooseCard(id); setPage('workspace') }} />}
          {page === 'diagnostics' && <DiagnosticsPage connection={connection} mode={mode} delay={delay} reader={reader} ports={ports} events={events} condition={condition} hopIp={hopIp} hopConnected={hopConnected} onCheck={checkService} onConnect={connect} onConfigure={() => { setPage('workspace'); setPhase('idle'); setAdvancedOpen(true) }} />}
        </main>
      </div>
    </div>
  )
}

function ResultSummary({ run, delta, detailsOpen, setDetailsOpen, onRunAgain, canRunAgain, onReset, onEvidence }: { run: Run; delta: { value: number; previous: Run } | null; detailsOpen: boolean; setDetailsOpen: (open: boolean) => void; onRunAgain: () => void; canRunAgain: boolean; onReset: () => void; onEvidence: () => void }) {
  const rules = ruleStates(run)
  const copy = run.verdict === 'GENUINE' ? 'The observed timing satisfied the detector’s GENUINE criteria.' : run.verdict === 'RELAY' ? 'At least one relay check fired (see the checks below). This is a timing classification, not proof of a relay.' : run.baseline_jump && run.verdict === 'UNCERTAIN' ? 'The timing jumped partway through the 30 baseline pairs, so the baseline is not trusted. No model fired, but the timing cannot be trusted: ask for the card to be inserted (chip and PIN).' : run.verdict === 'NO_RELAY_SIGNS' ? 'All relay checks are clean, so nothing is flagged, but this card has no history, so it is not GENUINE. Coverage (development data): catches about 85 % of real-hop relays and 93.5 % of 1 ms relays that start mid-tap; it cannot see a relay already running from the first pair. Chip and PIN is advised for high-value payments.' : 'The detector could not judge this tap (for example the window gap lies outside the card’s enrolled range), so it is not approved: chip and PIN.'
  return (
    <section className="result-layout" role="status" aria-live="polite">
      <div className={`result-banner ${run.verdict === 'NO_RELAY_SIGNS' ? 'genuine' : run.verdict.toLowerCase()}`}>
        <span className="result-icon"><Icon name={run.verdict === 'GENUINE' || run.verdict === 'NO_RELAY_SIGNS' ? 'check' : run.verdict === 'RELAY' ? 'alert' : 'question'} size={28} /></span>
        <div><h2>{verdictHeadline[run.verdict]}</h2><p>{copy}</p><small>{conditionLabel(run.condition, run.injected_delay_ms, run.relay_mode)} · <span className="mono">{run.card_id}</span> · timing classification only, not proof of a physical RF relay.</small>{run.source === 'LIVE' && run.firmware === '06_oled' && <small className="oled-line">OLED should show: <b className="mono">{oledScreen[run.verdict]}</b></small>}</div>
        <div className="completed"><span>Run completed</span><strong className="mono">{run.date} {run.time}</strong>{run.source === 'PREVIEW' && <em>Preview</em>}</div>
      </div>
      <div className="summary-grid compact">
        <article className="summary-card hero-kpi">
          <span>Window gap</span>
          <strong className="mono">{fmt(run.v2.window_gap_ms)}<small>ms</small></strong>
          <em>{delta ? <><Icon name={delta.value >= 0 ? 'up' : 'downArrow'} size={13} />{delta.value >= 0 ? '+' : ''}{fmt(delta.value)} ms vs {delta.previous.id}</> : 'First run with this setup'}</em>
        </article>
        <article className="summary-card"><h3>Why This Result</h3><dl><CheckEntry name="Pair-level random forest model" kind="ML MODEL" value={rules.pair} /><CheckEntry name="Window-level random forest model" kind="ML MODEL" value={rules.window} /><CheckEntry name="Standard-deviation" kind="RULE" value={rules.spread} /><CheckEntry name="Per-card regression-residual" kind="RULE" value={rules.gap} missing={(run.v2.gap_reason || '').startsWith('fast mode') ? 'Not run in fast mode' : /no per-card line|timing-unprotected|no enrolled/i.test(run.v2.gap_reason || '') ? 'No card history' : 'Not judged'} /><div><dt>Baseline stability</dt><dd className={run.baseline_jump ? 'text-uncertain' : 'text-genuine'}>{run.baseline_jump ? 'Jumped' : 'Stable'}</dd></div></dl></article>
      </div>
      <div className="result-actions wide"><button className="button primary" onClick={onRunAgain} disabled={!canRunAgain}>Run Again</button><button className="button secondary" onClick={onReset}>Change Setup</button><button className="button secondary" onClick={onEvidence}>View Full Evidence</button></div>
      <div className="disclosure">
        <button onClick={() => setDetailsOpen(!detailsOpen)}><span>Detector Evidence</span><Icon name={detailsOpen ? 'down' : 'chevron'} /></button>
        {detailsOpen && <div className="disclosure-body"><TimingChart result={run} compact /><RuleTable run={run} /></div>}
      </div>
    </section>
  )
}

// Merchant-facing outcome. A suspected relay steps the sale up to chip & PIN instead of hard-blocking it.
const merchantOutcome: Record<Verdict, { tone: string; title: string; body: string; decision: string }> = {
  GENUINE: { tone: 'approved', title: 'Check complete', body: 'No relay signs', decision: 'Nothing to do' },
  RELAY: { tone: 'declined', title: 'Check complete', body: 'Ask for the card to be inserted (chip and PIN)', decision: 'Ask for the card to be inserted (chip and PIN)' },
  UNCERTAIN: { tone: 'declined', title: 'Check complete', body: 'Ask for the card to be inserted (chip and PIN)', decision: 'Ask for the card to be inserted (chip and PIN)' },
  NO_RELAY_SIGNS: { tone: 'approved', title: 'Check complete', body: 'No relay signs · card not profiled', decision: 'Nothing to do' },
}

// sale amount in fils (1 BHD = 1000 fils), typed digit by digit like a real terminal: 1, 2, 5 -> 0.125
const DEFAULT_AMOUNT_FILS = 12500
const MAX_AMOUNT_FILS = 900000  // BHD 900.000

function formatBhd(fils: number) {
  return (fils / 1000).toFixed(3)
}

type MerchantProps = {
  phase: Phase
  progress: Progress
  run?: Run
  error: string
  ready: boolean
  canCharge: boolean
  chargeHint: string
  offline: boolean
  checking: boolean
  mode: Mode
  card: string
  condition: Condition
  delay: number
  onMode: (mode: Mode) => void
  onCard: (card: string) => void
  onScenario: (relay: boolean) => void
  onCharge: (amount: string) => void
  onNewSale: () => void
  onCancel: () => void
  onRetry: () => void
  onEvidence: () => void
  reader: Reader | null
  connecting: boolean
  ports: Port[]
  selectedPort: string
  onPort: (port: string) => void
  onConnect: () => void
  routeProps: RouteProps
}

function MerchantView({ phase, progress, run, error, ready, canCharge, chargeHint, offline, checking, mode, card, condition, delay, onMode, onCard, onScenario, onCharge, onNewSale, onCancel, onRetry, onEvidence, reader, connecting, ports, selectedPort, onPort, onConnect, routeProps }: MerchantProps) {
  const [amountFils, setAmountFils] = useState(DEFAULT_AMOUNT_FILS)
  const [overMax, setOverMax] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const profile = profiles.find((item) => item.id === card) ?? noCardProfile
  const collected = progress.baseline_done + progress.window_done
  const total = progress.baseline_total + progress.window_total
  const pct = Math.round((collected / total) * 100)
  const outcome = run ? merchantOutcome[run.verdict] : null
  const rules = run ? ruleStates(run) : null
  const relayScenario = condition !== 'direct'
  const locked = phase === 'measuring'
  const stage = phase === 'measuring' ? (progress.baseline_done < progress.baseline_total ? 'Baseline collection' : 'Decision window') : phase === 'result' ? 'Complete' : phase === 'invalid' ? 'No result' : 'Waiting for tap'
  const amount = formatBhd(amountFils)
  const entering = !checking && ready && phase === 'idle'

  // one key of the on-screen keypad: a digit, 'clear' or 'back'
  const pressKey = (key: string) => {
    setOverMax(false)
    if (key === 'clear') { setAmountFils(0); return }
    if (key === 'back') { setAmountFils((fils) => Math.floor(fils / 10)); return }
    const next = amountFils * 10 + Number(key)
    if (next > MAX_AMOUNT_FILS) { setOverMax(true); return }  // never above BHD 900
    setAmountFils(next)
  }

  const charge = () => { if (canCharge && amountFils > 0) onCharge(amount) }

  // the laptop keyboard works too while the amount screen is showing
  useEffect(() => {
    if (!entering) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('input, textarea, [role="listbox"], .dropdown')) return
      if (/^[0-9]$/.test(event.key)) pressKey(event.key)
      else if (event.key === 'Backspace') pressKey('back')
      else if (event.key === 'Delete' || event.key === 'Escape') pressKey('clear')
      else if (event.key === 'Enter') charge()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  let screen: ReactNode
  if (checking) {
    screen = <div className="spos-body center"><span className="pos-spinner" /><strong>Starting terminal</strong><small>Checking detector service</small></div>
  } else if (phase === 'measuring') {
    screen = (
      <div className="spos-body center">
        <span className="spos-amount-line mono">BHD {amount}</span>
        <div className="pos-ring" style={{ ['--pct' as string]: `${pct}%` }}><span className="mono">{pct}%</span></div>
        <strong>Verifying card</strong>
        <small>Keep the card on the terminal</small>
        <button className="spos-button ghost" onClick={onCancel}>Cancel</button>
      </div>
    )
  } else if (phase === 'result' && run && outcome) {
    screen = (
      <div className={`spos-body center outcome ${outcome.tone}`}>
        <span className="pos-outcome-icon"><Icon name={run.verdict === 'GENUINE' || run.verdict === 'NO_RELAY_SIGNS' ? 'check' : run.verdict === 'RELAY' ? 'chip' : 'question'} size={30} /></span>
        <strong>{outcome.title}</strong>
        <small>{outcome.body}</small>
        <span className="spos-amount-line mono">BHD {amount}</span>
        {run.source === 'PREVIEW' && <em className="spos-preview">Preview · not a real measurement</em>}
        <div className="spos-actions">
          <button className="spos-button ghost" onClick={onEvidence}>Why?</button>
          <button className="spos-button" onClick={onNewSale}>New sale</button>
        </div>
      </div>
    )
  } else if (phase === 'invalid') {
    screen = (
      <div className="spos-body center outcome review">
        <span className="pos-outcome-icon"><Icon name="alert" size={28} /></span>
        <strong>Card read error</strong>
        <small>{error || 'Please try again'}</small>
        <div className="spos-actions"><button className="spos-button" onClick={onNewSale}>New sale</button></div>
      </div>
    )
  } else if (!ready) {
    screen = (
      <div className="spos-body center outcome idle">
        <span className="pos-outcome-icon"><Icon name="server" size={26} /></span>
        <strong>{offline ? 'Terminal offline' : connecting ? 'Connecting reader…' : 'Reader not connected'}</strong>
        <small>{offline ? 'Detector service unreachable' : error || 'Plug in the reader, then connect'}</small>
        <div className="spos-actions">
          {offline ? <button className="spos-button ghost" onClick={onRetry}>Retry</button> : <button className="spos-button" disabled={connecting} onClick={onConnect}>{connecting ? 'Connecting…' : 'Connect reader'}</button>}
          <button className="spos-button ghost" onClick={() => onMode('preview')}>Use Preview</button>
        </div>
      </div>
    )
  } else {
    screen = (
      <div className="spos-body">
        <span className="pos-label">Enter amount</span>
        <span className={`spos-amount mono ${amountFils === 0 ? 'zero' : ''}`}>BHD {amount}</span>
        <small className={`spos-limit ${overMax ? 'warn' : ''}`}>{overMax ? 'Maximum is BHD 900.000' : 'Max BHD 900.000'}</small>
        <div className="spos-keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'].map((key) => (
            <button key={key} className={key.length > 1 ? 'fn' : ''} aria-label={key === 'clear' ? 'Clear amount' : key === 'back' ? 'Delete last digit' : key} onClick={() => pressKey(key)}>
              {key === 'clear' ? 'C' : key === 'back' ? '⌫' : key}
            </button>
          ))}
        </div>
        <button className="spos-button charge" disabled={!canCharge || amountFils === 0} onClick={charge}><Icon name="contactless" size={18} />Charge BHD {amount}</button>
      </div>
    )
  }

  return (
    <section className="merchant-layout">
      <div className="pos-stage">
        <div className="spos-device">
          {run && phase === 'result' && outcome && (
            <div className="pos-receipt-wrap" aria-hidden="true">
              <div className="pos-receipt mono" key={run.id}>
                <b>PROXIMA SHOP</b>
                <span>Manama · Terminal 01</span>
                <hr />
                <span className="row"><em>SALE</em><em>BHD {amount}</em></span>
                <span className="row"><em>{profile.network.toUpperCase()}</em><em>•••• {cardLast4(card)}</em></span>
                <hr />
                <b className={`receipt-status ${outcome.tone}`}>{run.verdict === 'GENUINE' || run.verdict === 'NO_RELAY_SIGNS' ? 'CHECK COMPLETE: NO RELAY SIGNS' : 'CHECK COMPLETE: ASK FOR CHIP AND PIN'}</b>
                <span>{run.source === 'PREVIEW' ? 'PREVIEW · NOT A REAL TEST' : run.verdict === 'GENUINE' ? 'Thank you' : run.verdict === 'NO_RELAY_SIGNS' ? 'Timing check only · card not profiled' : 'Use chip · enter PIN'}</span>
                <span className="ref">REF {run.id}</span>
              </div>
            </div>
          )}
          <div className="pos-printer"><i /></div>
          <div className={`spos-top ${phase === 'measuring' ? 'reading' : entering && canCharge ? 'ready' : ''}`}><i className="spos-camera" /><span className="spos-nfc"><Icon name="contactless" size={22} /><small>Tap here</small></span></div>
          <div className="spos-screen" role="status" aria-live="polite">
            <div className="spos-statusbar"><span className="mono">{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}</span><span className={`pos-conn ${ready ? 'ok' : 'bad'}`}><i />{mode === 'preview' ? 'Preview' : ready ? 'Online' : 'Offline'}</span></div>
            <div className="spos-appbar"><img src="/favicon.svg" alt="" /><span>Proxima Shop</span><em>{card ? `${profile.network} · ${card}` : 'No card chosen'}</em></div>
            {screen}
          </div>
          <div className="spos-chin" />
        </div>
        {chargeHint && <p className="pos-hint" role="status">{chargeHint}</p>}
      </div>

      <aside className="detector-panel">
        <div className="detector-head"><span>Relay detector</span><em>Hybrid detector</em></div>

        <div className="detector-block">
          <div className="detector-row"><span>Stage</span><strong>{stage}</strong></div>
          <div className="detector-ticks">{Array.from({ length: total }, (_, index) => <i key={index} className={index < progress.baseline_done || (index >= progress.baseline_total && index - progress.baseline_total < progress.window_done) || phase === 'result' ? (index >= progress.baseline_total ? 'on window' : 'on') : ''} />)}</div>
          <div className="detector-row muted"><span>Baseline {progress.baseline_total} · Window {progress.window_total}</span><span className="mono">{phase === 'result' ? `${total} / ${total}` : `${collected} / ${total}`} pairs</span></div>
        </div>

        <div className="detector-block">
          <div className="detector-row"><span>Window gap</span><strong className="mono big">{run ? `${fmt(run.v2.window_gap_ms)} ms` : '—'}</strong></div>
          <div className="detector-row"><span>Per-card regression-residual <small className="kind-tag rule">RULE</small></span><strong className={rules ? (rules.gap ? 'text-relay' : rules.gap == null ? 'text-faint' : 'text-genuine') : 'text-faint'}>{rules ? (rules.gap == null ? 'No card history' : rules.gap ? 'Triggered' : 'Within limit') : 'Pending'}</strong></div>
          <CheckRow name="Pair-level random forest model" kind="ML MODEL" value={rules?.pair} ready={!!rules} />
          <CheckRow name="Window-level random forest model" kind="ML MODEL" value={rules?.window} ready={!!rules} />
          <CheckRow name="Standard-deviation" kind="RULE" value={rules?.spread} ready={!!rules} />
          <div className={`detector-decision ${outcome?.tone ?? ''}`}><span>Advice</span><strong>{outcome ? outcome.decision : 'Awaiting result'}</strong></div>
        </div>

        <div className="detector-block">
          <div className="detector-row"><span>Reader</span><StatusDot state={mode === 'preview' ? 'warn' : reader ? 'ok' : offline ? 'bad' : 'idle'}>{mode === 'preview' ? 'Preview · not used' : reader ? `${reader.port} · ${reader.firmware}` : offline ? 'Backend offline' : connecting ? 'Connecting…' : 'Not connected'}</StatusDot></div>
          {mode === 'live' && !offline && (
            <div className="reader-connect">
              {ports.length > 0 && <Dropdown label="Reader port" value={selectedPort} disabled={locked || connecting} onChange={onPort} choices={[...ports.map((port) => ({ value: port.device, label: `${port.device} · ${port.description}` })), { value: '', label: 'Server default' }]} />}
              <button className="button secondary" disabled={locked || connecting} onClick={onConnect}>{connecting ? 'Connecting' : reader ? 'Reconnect' : 'Connect'}</button>
            </div>
          )}
          {reader && <div className="detector-row muted"><span>PN532 library</span><span className="mono">{reader.library}</span></div>}
        </div>

        <div className="detector-block demo-controls">
          <span className="detector-label">Demo scenario</span>
          <div className="segmented full"><button className={!relayScenario ? 'selected' : ''} disabled={locked} onClick={() => onScenario(false)}>Normal tap</button><button className={relayScenario ? 'selected' : ''} disabled={locked} onClick={() => onScenario(true)}>Simulated relay</button></div>
          <small>{condition === 'network' ? `Network hop · ${routeProps.hopIp || 'echo server'} (not a radio relay)` : relayScenario ? `Software delay · ${delay} ms per exchange (not a radio relay)` : 'Direct path · no relay route'}</small>
          <button className="advanced-toggle" onClick={() => setAdvancedOpen(!advancedOpen)}>Advanced setup<Icon name={advancedOpen ? 'down' : 'chevron'} size={15} /></button>
          {advancedOpen && <div className="merchant-advanced"><RouteSettings {...routeProps} /></div>}
          <div className="demo-grid">
            <div><span className="detector-label">Card</span><Dropdown label="Card" value={card} placeholder="Choose a card" disabled={locked} onChange={onCard} choices={profiles.map((item) => ({ value: item.id, label: `${item.id} · ${item.network === 'Timing-unprotected' ? 'No timing' : item.network}` }))} /></div>
            <div><span className="detector-label">Source</span><div className="segmented full"><button className={mode === 'live' ? 'selected' : ''} disabled={locked} onClick={() => onMode('live')}>Live</button><button className={mode === 'preview' ? 'selected' : ''} disabled={locked} onClick={() => onMode('preview')}>Preview</button></div></div>
          </div>
        </div>

        <p className="detector-note">Timing classification only. A flagged tap asks for chip &amp; PIN; it is not proof of fraud.</p>
      </aside>
    </section>
  )
}

function RuleTable({ run }: { run: Run }) {
  const rules = ruleStates(run)
  const ensemble = run.ensemble
  const state = (value: boolean | null | undefined, missing = 'Unavailable') => value == null ? missing : value ? 'Triggered' : 'Within limit'
  const color = (value: boolean | null | undefined) => value ? 'text-relay' : value == null ? 'text-faint' : 'text-genuine'
  return (
    <div className="ledger rule-ledger">
      <div className="ledger-head"><span>Check</span><span className="num">Observed</span><span className="num">Limit</span><span>State</span></div>
      <div><span>Pair-level random forest model <small className="kind-tag model">ML MODEL</small></span><span className="num mono">{fmt(ensemble?.pair_rf_model_score, 3)}</span><span className="num mono">{fmt(ensemble?.limits?.pair_rf_model, 3)}</span><span className={color(rules.pair)}>{state(rules.pair)}</span></div>
      <div><span>Window-level random forest model <small className="kind-tag model">ML MODEL</small></span><span className="num mono">{fmt(ensemble?.window_rf_model_score, 3)}</span><span className="num mono">{fmt(ensemble?.limits?.window_rf_model, 3)}</span><span className={color(rules.window)}>{state(rules.window)}</span></div>
      <div><span>Standard-deviation rule (PPSE, ms) <small className="kind-tag rule">RULE</small></span><span className="num mono">{fmt(ensemble?.sd_rule_ms, 2)}</span><span className="num mono">{fmt(ensemble?.limits?.sd_rule_ms, 2)}</span><span className={color(rules.spread)}>{state(rules.spread)}</span></div>
      <div><span>Robust z-score deviation <small className="kind-tag rule">SHOWN, NOT VOTING</small></span><span className="num mono">{fmt(run.v2.z_same, 2)}</span><span className="num mono">{fmt(run.v2.same_session_threshold, 2)}</span><span className="text-faint">{rules.same == null ? 'Unavailable' : rules.same ? 'Above limit · not voting' : 'Within limit · not voting'}</span></div>
      <div><span>Per-card regression-residual <small className="kind-tag rule">RULE</small></span><span className="num mono">{fmt(run.v2.z_gap, 2)}</span><span className="num mono">{fmt(run.v2.gap_threshold, 2)}</span><span className={color(rules.gap)}>{state(rules.gap, run.v2.gap_reason || 'Not judged')}</span></div>
      <div><span>Baseline gate (changepoint)</span><span className="num mono">{run.changepoint_z ?? '—'}</span><span className="num mono">3.00</span><span className={run.baseline_jump ? 'text-uncertain' : 'text-genuine'}>{run.baseline_jump ? 'Baseline jumped' : 'Passed'}</span></div>
      <div><span>Earlier-variant comparison</span><span className="num mono">{run.v1_comparison_only?.decision || '—'}</span><span className="num">—</span><span>Non-deciding</span></div>
    </div>
  )
}

function EvidencePage({ run, delta }: { run: Run; delta: { value: number; previous: Run } | null }) {
  const [raw, setRaw] = useState(false)
  return (
    <section className="evidence-page">
      <div className="evidence-meta"><span className="mono">Run #{run.id}</span><span>{run.source === 'PREVIEW' ? 'Preview · illustrative values' : 'Live backend result'}</span></div>
      <article className="chart-panel">
        <header><h2>Timing Measurements</h2><div className="legend"><span><i className="ppse" />PPSE</span><span><i className="aid" />AID</span><span><i className="baseline-key" />Baseline ({(run.pairs?.length ?? 40) - 10})</span><span><i className="window-key" />Decision (10)</span></div></header>
        <TimingChart result={run} />
      </article>
      <div className="evidence-grid">
        <article className="summary-card"><h3>Key Metrics</h3><dl><div><dt>Baseline PPSE / AID</dt><dd className="mono">{fmt(run.v2.baseline_ppse_ms)} / {fmt(run.v2.baseline_aid_ms)}</dd></div><div><dt>Window PPSE / AID</dt><dd className="mono">{fmt(run.v2.window_ppse_ms)} / {fmt(run.v2.window_aid_ms)}</dd></div><div><dt>Window gap</dt><dd className="mono">{fmt(run.v2.window_gap_ms)} ms</dd></div><div><dt>Gap range</dt><dd className="mono">{run.v2.gap_lo_ms != null && run.v2.gap_hi_ms != null ? `${fmt(run.v2.gap_lo_ms)}–${fmt(run.v2.gap_hi_ms)}` : '—'}</dd></div><div><dt>Change</dt><dd className="mono">{delta ? `${delta.value >= 0 ? '+' : ''}${fmt(delta.value)} ms` : 'First run'}</dd></div></dl></article>
        <article className="summary-card span-2"><h3>Rule Evaluation</h3><RuleTable run={run} /></article>
        <article className="summary-card"><h3>Additional Details</h3><dl><div><dt>Detector</dt><dd>Hybrid detector (rules + ML models)</dd></div><div><dt>Profile</dt><dd className="mono">{run.card_id}</dd></div><div><dt>Condition</dt><dd>{conditionLabel(run.condition, run.injected_delay_ms, run.relay_mode)}</dd></div><div><dt>Relay route</dt><dd>{run.relay_routed ? 'Enabled' : 'Disabled'}</dd></div><div><dt>Outcome</dt><dd>{verdictHeadline[run.verdict]}</dd></div><div><dt>Terminal action</dt><dd>{merchantOutcome[run.verdict].decision}</dd></div><div><dt>Baseline</dt><dd className={run.baseline_jump ? 'text-uncertain' : 'text-genuine'}>{run.baseline_jump ? 'Jumped' : 'Stable'}</dd></div></dl></article>
      </div>
      <div className="disclosure"><button onClick={() => setRaw(!raw)}><span>Raw Observations</span><Icon name={raw ? 'down' : 'chevron'} /></button>{raw && <pre>{JSON.stringify(run, null, 2)}</pre>}</div>
    </section>
  )
}

function Empty({ title, body, action, onAction }: { title: string; body: string; action: string; onAction: () => void }) {
  return <div className="empty"><span><Icon name="info" size={28} /></span><h2>{title}</h2><p>{body}</p><button className="button primary" onClick={onAction}>{action}</button></div>
}

function HistoryPage({ runs, onOpen, onStart }: { runs: Run[]; onOpen: (run: Run) => void; onStart: () => void }) {
  const [profile, setProfile] = useState('all')
  const [condition, setCondition] = useState('all')
  const [result, setResult] = useState('all')
  const [query, setQuery] = useState('')
  const visible = runs.filter((run) => (profile === 'all' || run.card_id === profile) && (condition === 'all' || run.condition === condition) && (result === 'all' || run.verdict === result) && `${run.id} ${run.card_id}`.toLowerCase().includes(query.toLowerCase()))
  return (
    <section className="history-page">
      <>
          <div className="filters">
            <Dropdown label="Filter by profile" value={profile} onChange={setProfile} choices={[{ value: 'all', label: 'All profiles' }, ...profiles.map((item) => ({ value: item.id, label: item.id }))]} />
            <Dropdown label="Filter by condition" value={condition} onChange={setCondition} choices={[{ value: 'all', label: 'All conditions' }, { value: 'direct', label: 'Direct' }, { value: 'software', label: 'Software delay' }, { value: 'network', label: 'Network hop' }]} />
            <Dropdown label="Filter by result" value={result} onChange={setResult} choices={[{ value: 'all', label: 'All results' }, { value: 'GENUINE', label: 'GENUINE' }, { value: 'RELAY', label: 'RELAY' }, { value: 'UNCERTAIN', label: 'UNCERTAIN' }, { value: 'NO_RELAY_SIGNS', label: 'GENUINE (card not profiled)' }]} />
            <label className="search"><Icon name="search" size={16} /><input aria-label="Search runs" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search runs" /></label>
          </div>
          {runs.length ? (
            <div className="ledger history-ledger scroll-ledger">
              <div className="ledger-head"><span>Run</span><span>Profile</span><span>Condition</span><span className="num">Gap ms</span><span className="num">Δ ms</span><span>Result</span><span>Source</span><span /></div>
              {visible.map((run) => {
                const index = runs.findIndex((item) => item.id === run.id)
                const previous = runs.slice(index + 1).find((item) => sameSetup(item, run))
                return <div key={run.id}><span className="mono">{run.date} {run.time}<small>{run.id}</small></span><span className="mono">{run.card_id}</span><span>{conditionLabel(run.condition, run.injected_delay_ms, run.relay_mode)}</span><span className="num mono">{fmt(run.v2.window_gap_ms)}</span><span className="num mono">{previous ? `${run.v2.window_gap_ms - previous.v2.window_gap_ms >= 0 ? '+' : ''}${fmt(run.v2.window_gap_ms - previous.v2.window_gap_ms)}` : '—'}</span><span><Badge verdict={run.verdict} /></span><span>{run.source}{run.origin === 'merchant' && <small>Merchant · BHD {run.amount}</small>}</span><button className="table-action" onClick={() => onOpen(run)}>View</button></div>
              })}
              {!visible.length && <div className="no-match">No runs match these filters.</div>}
            </div>
          ) : <Empty title="No runs in this session" body="Completed live or preview runs will appear here with timing deltas and evidence links." action="Start Test" onAction={onStart} />}
      </>
    </section>
  )
}

// The design had example rows here; they were not real records, so the page points to where the real ones are
function DatasetsPage() {
  return (
    <section className="history-page">
      <div className="dataset-callout compact"><div><h2>Recorded research data</h2><p>The validation results are not loaded into this demo. The real records are in <span className="mono">research/card_regression/frozen/</span> (validation windows and scoring outputs) and in <span className="mono">docs/relay_detection.ipynb</span>. Demo taps are logged separately in <span className="mono">data/demo_runs/</span> and are not research data.</p></div></div>
    </section>
  )
}

function ProfilesPage({ selected, onSelect }: { selected: string; onSelect: (id: string) => void }) {
  return <section className="profiles-grid">{profiles.map((item) => <article key={item.id} className={`profile-card ${selected === item.id ? 'selected' : ''}`}><div><Icon name="card" size={24} /><span className="mono">{item.id}</span></div><h2>{item.network}</h2><dl><div><dt>Per-card regression-residual</dt><dd className={item.gap === 'Available' ? 'text-genuine' : 'text-uncertain'}>{item.gap}</dd></div><div><dt>Rules</dt><dd>{item.note}</dd></div></dl><button className={selected === item.id ? 'button primary' : 'button secondary'} onClick={() => onSelect(item.id)}>{selected === item.id ? 'Selected' : 'Use profile'}</button></article>)}</section>
}

function DiagnosticsPage({ connection, mode, reader, ports, events, condition, delay, hopIp, hopConnected, onCheck, onConnect, onConfigure }: { connection: Connection; mode: Mode; reader: Reader | null; ports: Port[]; events: LogEvent[]; condition: Condition; delay: number; hopIp: string; hopConnected: boolean; onCheck: () => void; onConnect: () => void; onConfigure: () => void }) {
  const offline = connection === 'offline'
  return (
    <section className="diagnostics-page">
      <div className="diag-cards">
        <article className="summary-card"><h3><Icon name="server" />Backend Server</h3><StatusDot state={offline ? 'bad' : connection === 'checking' ? 'idle' : 'ok'}>{offline ? 'Unreachable' : connection === 'checking' ? 'Checking' : 'Online'}</StatusDot><p className="mono">{API_BASE}</p><button className="button secondary" onClick={onCheck}>Test connection</button></article>
        <article className="summary-card"><h3><Icon name="usb" />Serial Device</h3><StatusDot state={reader ? 'ok' : offline ? 'bad' : 'idle'}>{reader ? 'Connected' : offline ? 'Locked' : 'Not connected'}</StatusDot><p className="mono">{reader ? `${reader.port} · FW ${reader.firmware}` : `${ports.length} reported ports`}</p><button className="button secondary" onClick={onConnect} disabled={offline || mode === 'preview'}>{reader ? 'Reconnect' : 'Connect'}</button></article>
        <article className="summary-card"><h3><Icon name="route" />Relay / Network Hop</h3><StatusDot state={condition === 'direct' ? 'idle' : condition === 'software' ? 'warn' : hopConnected ? 'ok' : 'warn'}>{condition === 'direct' ? 'Off · direct path' : condition === 'software' ? 'Software relay armed' : hopConnected ? 'Hop connected' : 'Hop not connected'}</StatusDot><p className="mono">{condition === 'network' ? hopIp || 'Echo IP required' : condition === 'software' ? `${delay} ms per exchange` : 'No relay route'}</p><button className="button secondary" onClick={onConfigure}>Configure</button></article>
      </div>
      <div className="diag-lower">
        <article className="summary-card"><h3>System Information</h3><dl><div><dt>PN532 library</dt><dd className="mono">{reader?.library || '—'}</dd></div><div><dt>ESP32 firmware</dt><dd className="mono">{reader?.firmware || '—'}</dd></div><div><dt>Detector</dt><dd>Hybrid detector (rules + ML models)</dd></div><div><dt>Mode</dt><dd>{mode === 'preview' ? 'Preview' : 'Live'}</dd></div></dl></article>
        <article className="summary-card"><h3>Recent Events</h3>{events.length ? <div className="timeline">{events.slice(0, 6).map((event) => <div key={event.id}><time className="mono">{event.time}</time><i className={event.level.toLowerCase()} /><span>{event.text}</span></div>)}</div> : <Empty title="No events" body="Connection and run events will appear here." action="Test Connection" onAction={onCheck} />}</article>
        <article className="summary-card raw-log"><h3>Raw Logs</h3><div>{events.length ? events.map((event) => <p key={event.id}><span>{event.time}</span><b className={event.level.toLowerCase()}>[{event.level}]</b>{event.text}</p>) : <p>$ waiting for events</p>}</div></article>
      </div>
    </section>
  )
}
