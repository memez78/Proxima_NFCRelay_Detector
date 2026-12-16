import { useEffect, useState } from "react"
import { CONSOLE_URL, getJson, verdictLabel } from "./real"
import { EmptyState, SourceTag, StatusBadge } from "./ui"

type Summary = { taps: number; verdicts: Record<string, number>; per_card: Record<string, number>; route_verdict: { route: string; verdict: string; count: number }[]; last_tap: string | null }
type FlaggedTap = { time: string; card: string; verdict: string; route: string; fired: string[]; baseline_jump: string; changepoint_z: string; injected_delay_ms: string }

const routeLabel = (route: string) => route === "direct" ? "Direct, no relay" : `Relay (${route.replace(/_/g, " ")})`
const VERDICT_CODES = ["GENUINE", "UNCERTAIN", "RELAY"]   // Genuine also holds the taps of cards with no history

// The taps made earlier on the real reader, read from the reader demo's log. Shown on the Live demo page.
export function DemoLog() {
  const [summary, setSummary] = useState<Summary | null>(null)
  const [flagged, setFlagged] = useState<FlaggedTap[]>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    Promise.all([getJson<Summary>(`${CONSOLE_URL}/api/summary`), getJson<FlaggedTap[]>(`${CONSOLE_URL}/api/incidents`)])
      .then(([s, f]) => { setSummary(s); setFlagged(f) }).catch(() => setFailed(true))
  }, [])

  // direct taps against relayed taps, by what the detector said
  const direct: Record<string, number> = {}, relayed: Record<string, number> = {}
  summary?.route_verdict.forEach((r) => { const row = r.route === "direct" ? direct : relayed; const column = r.verdict === "NO_RELAY_SIGNS" ? "GENUINE" : r.verdict; row[column] = (row[column] || 0) + r.count })

  return (
    <section className="panel table-panel demo-log">
      <div className="panel-head">
        <div><h2>Taps on this reader <SourceTag kind="log" /></h2><p>Earlier demonstration taps and what the detector said. They were chosen by hand, so they show the detector working, not how accurate it is.</p></div>
        {summary && <span className="muted">{summary.taps} taps · {Object.keys(summary.per_card).length} cards{summary.last_tap ? ` · last ${summary.last_tap}` : ""}</span>}
      </div>
      {failed && <EmptyState icon="warning" title="The demo log could not be read" text="The console server could not open the log of earlier taps." />}
      {summary && <>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>How the tap was really sent</th>{VERDICT_CODES.map((c) => <th key={c}>{verdictLabel(c)}</th>)}</tr></thead>
          <tbody>
            {([["Direct, no relay", direct], ["Through a relay", relayed]] as const).map(([name, row]) => (
              <tr key={name}><td><b>{name}</b></td>{VERDICT_CODES.map((c) => <td key={c} className="mono">{row[c] || 0}</td>)}</tr>
            ))}
          </tbody>
        </table></div>
        <details className="demo-log-flagged">
          <summary>Flagged taps ({flagged.length})</summary>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Time</th><th>Card</th><th>Really sent</th><th>Verdict</th><th>Checks that fired</th><th>Baseline</th></tr></thead>
            <tbody>
              {flagged.length ? flagged.slice(0, 25).map((t, k) => (
                <tr key={t.time + k}>
                  <td className="mono nowrap">{t.time}</td><td className="mono">{t.card}</td>
                  <td>{routeLabel(t.route)}{t.injected_delay_ms && <small>{t.injected_delay_ms} ms added</small>}</td>
                  <td><StatusBadge value={verdictLabel(t.verdict)} /></td>
                  <td>{t.fired.length ? t.fired.join(", ") : <span className="muted">none (baseline jumped, or the per-card check could not judge)</span>}</td>
                  <td className="mono">{t.baseline_jump === "True" ? `jumped (score ${t.changepoint_z})` : "steady"}</td>
                </tr>
              )) : <tr><td colSpan={6}><EmptyState icon="check" title="No flagged taps yet" text="Taps with Suspected relay or Verify PIN will appear here." /></td></tr>}
            </tbody>
          </table></div>
        </details>
      </>}
    </section>
  )
}
