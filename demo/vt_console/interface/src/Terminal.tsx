import { useEffect, useRef, useState } from "react"
import { BuildTag, Icon, SourceTag, StatusBadge, useApp } from "./ui"
import { EvidenceDrawer } from "./Evidence"
import { CheckLink } from "./Design"
import { relayLabel, type Progress, type ServerVerdict, type TapResult, type TapSource } from "./real"

type Screen = "home" | "sale" | "check" | "result" | "tx" | "sec"
type Sale = { t: string; a: number; outcome: string }
export type Outcome = { cls: "ok" | "warn" | "bad" | "retry"; mark: "check" | "warning" | "close" | "refresh"; title: string; sub: string; verdict: string; action: string; why: string; next: string }
type Live = { result?: TapResult; error?: string }

// same amount entry as the old Merchant view: digits push in from the right, like a real terminal
const DEFAULT_FILS = 12500
const MAX_FILS = 900000
const NETWORK: Record<string, string> = { card_1: "Mastercard", card_2: "Mastercard", card_3: "Visa", card_4: "Visa", card_5: "Visa", card_6: "No timing profile", unknown: "Not enrolled" }
export type DetectorUpdate = { phase: "idle" | "measuring" | "result" | "invalid"; progress?: Progress; result?: TapResult; outcome?: Outcome }
// What the customer sees never mentions fraud or checks; that lives in the staff sheet only.
function outcomeFor(verdict: ServerVerdict, mode: string): Outcome {
  const base = { next: "New sale" }
  // wording and decisions are the ones of the Merchant view in the original demo (demo/proxima_pay)
  if (verdict === "GENUINE") return { ...base, cls: "ok", mark: "check", title: "Approved", sub: "Contactless payment accepted", verdict: "Genuine", action: "Allow contactless", why: "No check fired." }
  if (verdict === "NO_RELAY_SIGNS") return { ...base, cls: "ok", mark: "check", title: "Approved", sub: "Contactless payment accepted", verdict: "Genuine", action: "Allow contactless", why: "No check fired. This card has no enrolled history, so the per-card check could not run." }
  if (verdict === "UNCERTAIN") return { ...base, cls: "warn", mark: "warning", title: "Declined", sub: "Insert the card and enter the PIN", verdict: "Verify PIN", action: "Decline contactless; the customer inserts the card and enters the PIN", why: "The baseline of this tap was not stable and no check fired, so contactless is not approved. Whether inserting the card stops a relay has not been tested." }
  return { ...base, cls: "bad", mark: "close", title: "Declined", sub: "Insert the card and enter the PIN", verdict: "Suspected relay", action: "Decline contactless; the customer inserts the card and enters the PIN", why: "At least one check fired. The tap is declined and the customer must insert the card and enter the PIN, so a genuine customer can still pay. Whether this stops a relay has not been tested." }
}
const FAIL_OUTCOME: Outcome = { cls: "retry", mark: "refresh", title: "Tap again", sub: "Hold your card still on the reader", verdict: "No decision", action: "Retry", why: "The reading failed, so no decision was made. This is a retry, not an incident.", next: "Tap again" }

// The four voting checks as the live detector reports them. true = fired, false = within limit, null = not run.
export function checkRows(r: TapResult): [string, boolean | null][] {
  const gap = r.v2.gap_state === "relay" ? true : r.v2.gap_state === "genuine" ? false : null
  return [
    ["Pair-level random forest model", r.ensemble.fired.pair_rf_model],
    ["Window-level random forest model", r.ensemble.fired.window_rf_model],
    ["Standard-deviation rule", r.ensemble.fired.sd_rule],
    ["Per-card regression-residual", r.fast_mode ? null : gap],
  ]
}
const routeText = (r: TapResult) => r.relay_routed ? relayLabel(r.relay_mode, r.injected_delay_ms) : "direct, no relay"

export function PaymentSim({ reader, onUpdate }: { reader: TapSource; onUpdate?: (update: DetectorUpdate) => void }) {
  const { toast, future } = useApp()
  const mode = "Step-up only"   // the one response the demo shows
  const [screen, setScreen] = useState<Screen>("home")
  const [reported, setReported] = useState<string | null>(null)
  const [fils, setFils] = useState(DEFAULT_FILS)
  const [overMax, setOverMax] = useState(false)
  const [reference, setReference] = useState("")
  const [probe, setProbe] = useState<"fast" | "full">("full")
  const [sheet, setSheet] = useState<null | "demo" | "staff">(null)
  const [sales, setSales] = useState<Sale[]>([])
  const [pct, setPct] = useState(0)
  const [shownPct, setShownPct] = useState(0)   // what the ring shows: it glides to the real progress
  const pctRef = useRef(0)
  pctRef.current = pct
  const [live, setLive] = useState<Live>({})
  const wrapRef = useRef<HTMLDivElement>(null)
  const [evidence, setEvidence] = useState(false)
  const [scale, setScale] = useState(1.1)
  useEffect(() => {
    // the terminal grows with the window height, but never wider than its column
    const fit = () => setScale(Math.max(0.85, Math.min(1.5, (window.innerHeight - 100) / 830, (wrapRef.current?.parentElement?.clientWidth ?? 400) / 372)))
    fit()
    window.addEventListener("resize", fit)
    const observer = new ResizeObserver(fit)
    if (wrapRef.current?.parentElement) observer.observe(wrapRef.current.parentElement)
    return () => { window.removeEventListener("resize", fit); observer.disconnect() }
  }, [])
  const amount = fils / 1000
  const secs = probe === "fast" ? 2.7 : 5.4
  const realReader = !!reader
  const readerReady = !!reader?.health?.hardware_connected
  const canCharge = !realReader || readerReady
  const res: Outcome = live.result ? outcomeFor(live.result.verdict, mode) : FAIL_OUTCOME

  // the ring moves a little every frame towards the real progress, so it looks smooth but never runs ahead of what was measured
  useEffect(() => {
    if (screen !== "check") return
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let frame = 0, last = performance.now()
    setShownPct(0)
    const tick = (now: number) => {
      const elapsed_ms = now - last
      last = now
      setShownPct((current) => {
        const next = calm ? pctRef.current : current + (pctRef.current - current) * (1 - Math.exp(-elapsed_ms / 90))
        return Math.abs(pctRef.current - next) < 0.05 ? pctRef.current : next
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [screen])

  useEffect(() => {
    if (screen !== "check") return
    let cancelled = false
    setPct(0); setLive({})
    onUpdate?.({ phase: "measuring", progress: { baseline_done: 0, baseline_total: 30, window_done: 0, window_total: 10 } })
    let wait = 0
    const finish = (outcome: Outcome, record: boolean) => {
      setPct(100)   // the ring glides to the end first, then the result shows
      wait = window.setTimeout(() => {
        setReference(`PX-${Math.random().toString(16).slice(2, 7).toUpperCase()}`)
        if (record) setSales((s) => [{ t: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), a: amount, outcome: outcome.title }, ...s])
        setScreen("result")
      }, 750)   // long enough to see the tick or the cross
    }
    if (reader) {
      reader.tap((p, detail) => { if (!cancelled) { setPct(p); onUpdate?.({ phase: "measuring", progress: detail }) } })
        .then((result) => { if (!cancelled) { const outcome = outcomeFor(result.verdict, mode); setLive({ result }); onUpdate?.({ phase: "result", result, outcome, progress: { baseline_done: result.pairs_used.baseline, baseline_total: result.pairs_used.baseline, window_done: result.pairs_used.window, window_total: result.pairs_used.window } }); finish(outcome, true) } })
        .catch((e: Error) => { if (!cancelled) { setLive({ error: e.message }); onUpdate?.({ phase: "invalid" }); finish(FAIL_OUTCOME, false) } })
      return () => { cancelled = true; window.clearTimeout(wait) }
    }
    return undefined
  }, [screen]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (s: Screen) => { setSheet(null); setScreen(s); if (s !== "result") setReported(null) }
  const back = () => {
    if (sheet) return setSheet(null)
    if (screen === "check" && realReader) return toast("The reader is measuring. It cannot be stopped halfway; wait for the result.")
    const m: Record<Screen, Screen | null> = { home: null, sale: "home", check: "sale", result: "home", tx: "home", sec: "home" }
    if (m[screen]) { if (screen === "check") toast("Check cancelled. No payment was taken."); go(m[screen]!) }
  }
  // Physical keyboard for desktop demos: digits, Backspace, Enter to charge, Escape to go back.
  const keyState = useRef({ screen, amount, sheet, canCharge, back: () => {} })
  keyState.current = { screen, amount, sheet, canCharge, back: () => back() }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".modal, .drawer")) return
      const st = keyState.current
      if (st.screen === "sale" && !st.sheet) {
        if (/^[0-9]$/.test(e.key)) { press(e.key); e.preventDefault() }
        else if (e.key === "Backspace") { press("⌫"); e.preventDefault() }
        else if (e.key === "Delete") { press("C"); e.preventDefault() }
        else if (e.key === "Enter" && st.amount && st.canCharge) { go("check"); e.preventDefault() }
      }
      if (e.key === "Escape" && (st.sheet || st.screen !== "home")) { st.back(); e.preventDefault() }
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const press = (k: string) => {
    setOverMax(false)
    if (k === "C") return setFils(0)
    if (k === "⌫") return setFils((f) => Math.floor(f / 10))
    setFils((f) => { const next = f * 10 + Number(k); if (next > MAX_FILS) { setOverMax(true); return f } return next })   // never above BHD 900
  }
  const approvedTotal = sales.filter((s) => s.outcome === "Approved").reduce((a, s) => a + s.a, 0)
  const approvedCount = sales.filter((s) => s.outcome === "Approved").length
  // Material-style ripple on every button press
  const onDown = (e: React.PointerEvent) => {
    const b = (e.target as HTMLElement).closest("button"); if (!b || b.disabled) return
    const r = b.getBoundingClientRect()
    const span = document.createElement("span"); span.className = "ripple"
    const d = Math.max(r.width, r.height) * 2
    span.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`
    b.appendChild(span); setTimeout(() => span.remove(), 550)
  }

  const Sheet = sheet && (
    <div className="p-sheet-backdrop" onClick={() => setSheet(null)}>
      <div className="p-sheet" role="dialog" aria-label={sheet === "demo" ? "Demo controls" : "Staff view"} onClick={(e) => e.stopPropagation()}>
        <i className="p-grab" />
        {sheet === "demo" ? <>
          <p className="p-eyebrow">Demo controls (not part of a real app)</p>
          <p className="p-muted">{reader.replay ? "A recorded session is replayed. Choose the session in the panel next to the phone; the detector decides the result." : "The real reader is in use. Choose the card and the route in the panel next to the phone; the detector decides the result."}</p>
          <button className="p-btn" onClick={() => setSheet(null)}>Done</button>
        </> : <>
          <p className="p-eyebrow">Staff only · {reader.replay ? "replay" : "real reader"}</p>
          <div className="p-staff-verdict"><StatusBadge value={res.verdict} /><span>action: {res.action}</span></div>
          <p className="p-body">{live.error ? `No decision. ${live.error}` : res.why}</p>
          {live.result && <>
            <ul className="p-checks">
              {checkRows(live.result).map(([name, fired]) => <li key={name}><span><CheckLink name={name} /></span><b className={fired ? "fired" : ""}>{fired === null ? "Not run" : fired ? "Fired" : "Within limit"}</b></li>)}
              <li><span>Baseline jump (safety step)</span><b className={live.result.baseline_jump ? "fired" : ""}>{live.result.baseline_jump ? "Jumped" : "Steady"}</b></li>
            </ul>
            <p className="p-muted">Card {live.result.card_id}. Really sent: {routeText(live.result)}. {live.result.pairs_used.baseline} + {live.result.pairs_used.window} pairs{live.result.fast_mode ? " (fast mode: 3 of 4 voting checks ran)" : " (all 4 voting checks ran)"}.</p>
          </>}
          <p className="p-muted">A flagged tap is a timing signal, not proof of fraud. Do not show this screen to the customer.</p>
          <button className="p-btn" onClick={() => setSheet(null)}>Back to customer screen</button>
        </>}
      </div>
    </div>
  )

  return (
    <div className="phone-wrap" ref={wrapRef}>
      {evidence && live.result && <EvidenceDrawer result={live.result} outcome={res} onClose={() => setEvidence(false)} />}
      <div className="t-device" style={{ zoom: scale } as React.CSSProperties}>
        {screen === "result" && res.verdict !== "No decision" && <div className="t-slip-wrap"><Receipt amount={amount} outcome={res} card={realReader ? reader!.card : null} reference={reference} real={realReader} /></div>}
        <div className="pos-printer"><i /></div>
        <div className={`spos-top ${screen === "check" ? "reading" : screen === "sale" && amount > 0 && canCharge ? "ready" : ""}`}><i className="spos-camera" /><span className="spos-nfc"><Icon name="contactless" size={22} /><small>Tap here</small></span></div>
        <div className="phone" onPointerDown={onDown}>
          <div className="p-status"><span>9:41</span><span aria-hidden="true">{realReader ? `NFC · ${readerReady ? "Online" : "Offline"}` : "NFC · LTE · 82%"}</span></div>
          <header className="p-appbar">
            <img src="/favicon.svg" alt="" />
            <div><b>Proxima Shop</b><span>{realReader ? `${reader!.card} · ${NETWORK[reader!.card] ?? "card"} · ${reader.replay ? "replay" : "real reader"}` : "Simulation · no card is read"}</span></div>
            <button className="p-demo" aria-label="Demo controls" onClick={() => setSheet("demo")}>DEMO</button>
          </header>
          <div className="p-content">
            <div className="p-screen" key={screen}>
              {screen === "home" && <>
                <div className="p-card"><p className="p-eyebrow">This session (simulated sales)</p><h2>BHD {approvedTotal.toFixed(3)}</h2><span className="p-muted">{approvedCount} approved sale{approvedCount === 1 ? "" : "s"}</span></div>
                <div className="p-tiles">
                  <button className="p-tile main" onClick={() => go("sale")}><Icon name="cart" size={26} /><span>New sale<small>Take a payment</small></span></button>
                  <button className="p-tile" onClick={() => go("tx")}><Icon name="list" size={26} /><span>Transactions<small>This session</small></span></button>
                  {future && <button className="p-tile muted" onClick={() => toast("Refunds are not part of this demo.")}><Icon name="refund" size={26} /><span>Refund<small>Not in this demo</small></span></button>}
                  <button className="p-tile" onClick={() => go("sec")}><Icon name="shield" size={26} /><span>Security<small>Proxima settings</small></span></button>
                </div>
                <span className="p-pill">Proxima check · asks for chip and PIN on a flag</span>
              </>}
              {screen === "sale" && <>
                <div className="p-amount"><span>Enter amount (BHD)</span><strong aria-live="polite" className={fils === 0 ? "zero" : ""}>{amount.toFixed(3)}</strong><small className={`p-limit ${overMax ? "warn" : ""}`}>{overMax ? "Maximum is BHD 900.000" : "Max BHD 900.000"}</small></div>
                <div className="p-pad">{["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"].map((k) => <button key={k} className={`p-key ${/\d/.test(k) ? "" : "fn"}`} aria-label={k === "C" ? "Clear amount" : k === "⌫" ? "Delete last digit" : k} onClick={() => press(k)}>{k}</button>)}</div>
                <div className="p-next static"><span>{reader.replay ? "Replay" : "Real reader"}</span><b>{reader.card} · {reader.routeLabel}{reader.fast ? " · fast mode" : ""}</b></div>
                <button className="p-btn" disabled={!amount || !canCharge} onClick={() => go("check")}><Icon name="contactless" size={18} />{!canCharge ? " Connect the reader first" : amount ? ` Charge BHD ${amount.toFixed(3)}` : " Enter an amount"}</button>
              </>}
              {screen === "check" && <>
                <div className="p-center" role="status" aria-live="polite">
                  <div className="p-waves" aria-hidden="true"><i /><i /><i /><Icon name="contactless" size={52} /></div>
                  <div className="p-dots" aria-hidden="true">
                    {[0, 1, 2, 3].map((dot) => <i key={dot} className={pct > 0 && shownPct >= dot * 25 ? "on" : ""} />)}
                  </div>
                  {shownPct >= 99.5 && (!realReader || live.result || live.error)
                    ? <div className={`p-result p-final ${res.cls}`}><Icon name={res.mark === "refresh" ? "refund" : res.mark} size={34} /></div>
                    : <div className={`p-spin ${pct > 0 ? "" : "waiting"}`} aria-hidden="true" />}   {/* the circle only shows once the card is on the reader (progress has started) */}
                  <h2 className="p-big">{pct <= 0 ? "Put your card on the reader" : shownPct < 8 ? "Hold your card still" : shownPct >= 99.5 ? "Done" : "Checking the tap"}</h2>
                  <h3>BHD {amount.toFixed(3)}</h3>
                  <p className="p-muted">{shownPct >= 99.5 ? "Check complete" : realReader ? (reader.replay ? `Replaying a recorded session · ${reader!.card}` : `Measuring on the real reader · ${reader!.card}`) : pct > 80 ? "Almost done" : "Keep the card on the reader"}{realReader || shownPct >= 99.5 ? "" : ` · about ${Math.max(0, Math.ceil(secs * (1 - pct / 100)))} s left`}</p>
                </div>
                <button className="p-btn outline" onClick={back}>{realReader ? "Wait for the result" : "Cancel"}</button>
              </>}
              {screen === "result" && <>
                <div className="p-center">
                  <div className={`p-result ${res.cls}`}><Icon name={res.mark === "refresh" ? "refund" : res.mark} size={46} /></div>
                  <h2 className="p-huge">{res.title}</h2>
                  <p className="p-sub">{res.sub}</p>
                  {live.error && <p className="p-error" role="alert">{live.error}</p>}
                  <p className="p-muted">{res.verdict === "No decision" ? "No sale was made." : "The receipt is printing above the screen."}</p>
                </div>
                <button className="p-btn" onClick={() => { if (res.verdict === "No decision") go("check"); else { setFils(DEFAULT_FILS); go("sale") } }}>{res.next}</button>
                <div className="p-row2"><button className="p-btn outline" onClick={() => (realReader && live.result ? setEvidence(true) : setSheet("staff"))}>Why?</button><button className="p-btn text" onClick={() => go("home")}>Home</button></div>
              </>}
              {screen === "tx" && <div className="p-card grow"><p className="p-eyebrow">Transactions (simulated, this session)</p>
                {sales.length ? sales.map((s, i) => <div className="p-line" key={i}><span>BHD {s.a.toFixed(3)}<small>{s.t}</small></span><span className="p-muted">{s.outcome}</span></div>) :
                  <div className="p-empty"><Icon name="list" size={32} /><b>No sales yet</b><span>Take a sale and it will appear here.</span><button className="p-btn" onClick={() => go("sale")}>New sale</button></div>}
              </div>}
              {screen === "sec" && <>
                <div className="p-card"><p className="p-eyebrow">Response to a suspected relay</p><div className="p-line"><span>Decline and insert the card<small>Contactless is declined and the customer inserts the card and enters the PIN</small></span></div></div>
                {!realReader && <div className="p-card"><p className="p-eyebrow">Probe length (simulation)</p>
                  <div className="p-row2">{([["full", "Full 30 + 10", "about 5.4 s · all 4 voting checks"], ["fast", "Fast 10 + 10", "about 2.7 s · 3 of 4 checks · not tested live"]] as const).map(([id, t, s]) => <button key={id} role="radio" aria-checked={probe === id} className={`p-radio ${probe === id ? "sel" : ""}`} onClick={() => setProbe(id)}><i /><span><b>{t}</b><small>{s}</small></span></button>)}</div></div>}
                {future && <div className="p-card"><div className="p-line"><span>Send results to the console<small>Needs the authenticated reporter</small></span><span className="p-chip ph">Planned</span></div></div>}
              </>}
            </div>
            {Sheet}
          </div>
          <nav className="p-nav" aria-label="Android navigation">
            <button aria-label="Back" onClick={back}><Icon name="back" size={18} /></button>
            <button aria-label="Home" onClick={() => go("home")}><Icon name="home" size={18} /></button>
            <button aria-label="Recent apps" onClick={() => toast("Recent apps is not available in this demo.")}><Icon name="square" size={18} /></button>
          </nav>
        </div>
        <div className="spos-chin" />
      </div>
    </div>
  )
}

// The printed receipt of the old Merchant view. The card is shown by its project id, never by digits.
function Receipt({ amount, outcome, card, reference, real }: { amount: number; outcome: Outcome; card: string | null; reference: string; real: boolean }) {
  const status = outcome.title.toUpperCase()
  // check the no-profile case first, otherwise "Thank you" catches every Genuine
  const note = outcome.verdict === "Genuine" && outcome.why.includes("no enrolled history") ? "Card not profiled" : outcome.verdict === "Genuine" ? "Thank you" : outcome.cls === "ok" ? "Logged for review" : "Insert the card · chip and PIN"
  return (
    <div className="t-slip" key={reference}>
      <b>PROXIMA SHOP</b><hr />
      <span className="row"><em>SALE</em><em>BHD {amount.toFixed(3)}</em></span>
      <span className="row"><em>{card ? (NETWORK[card] ?? "CARD").toUpperCase() : "SIMULATED CARD"}</em><em>{card ?? "—"}</em></span><hr />
      <b className={`paper-status ${outcome.cls}`}>{status}</b>
      <span>{note}</span>
      <span className="ref">REF {reference}{real ? "" : " · SIMULATION"}</span>
      <span className="ref">SIMULATED, NOT A REAL PAYMENT</span>
    </div>
  )
}
