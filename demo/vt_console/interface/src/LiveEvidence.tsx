import { useState } from "react"
import { Button, Drawer, Icon, SourceTag, StatusBadge } from "./ui"
import { EvidenceDrawer, TimingChart } from "./Evidence"
import { CheckLink, CheckSummaries, Glossary } from "./Design"
import { checkRows, type DetectorUpdate } from "./Terminal"

// Next to the terminal: the timing of every tap (pair) of the check, the decision window, and which checks flagged it.
// With the real reader this is the measured timing. In a replay it is recorded timing from an earlier session, and the panel says so.
// Pressing the chart or Expand opens it large.
export function LiveEvidence({ update }: { update: DetectorUpdate }) {
  const [expanded, setExpanded] = useState(false)
  const real = update.result
  const pairs = real?.pairs
  const outcome = update.outcome
  const tag = real ? <SourceTag kind={real.replay ? "replay" : "live"} /> : null

  // every check with its state: flagged, within limit, or not run
  const rows: [string, boolean | null][] = real ? checkRows(real) : []
  const flagged = rows.filter(([, fired]) => fired)
  const unprofiled = !!real && real.v2.gap_state !== "genuine" && real.v2.gap_state !== "relay"
  const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0 }
  const chartSummary = pairs ? `Timing chart of ${pairs.length} pairs. Baseline median PPSE ${median(pairs.slice(0, -10).map((p) => p.ppse_ms)).toFixed(1)} ms, decision window median PPSE ${median(pairs.slice(-10).map((p) => p.ppse_ms)).toFixed(1)} ms.` : ""

  // stage and pair count, shown above the chart (this used to be a separate Detector panel)
  const progress = update.progress
  const pairsTotal = progress ? progress.baseline_total + progress.window_total : pairs?.length ?? 40
  const pairsDone = progress ? progress.baseline_done + progress.window_done : outcome && pairs ? pairs.length : 0
  const stage = update.phase === "result" ? "Complete" : update.phase === "invalid" ? "No result" : update.phase === "measuring" ? "Measuring" : "Waiting for a tap"

  const verdictBlock = outcome && (
    <div className={`verdict-block ${outcome.verdict === "Verify PIN" ? "inconclusive" : outcome.verdict === "Suspected relay" ? "suspicious" : "genuine"}`}>
      <span className="vb-icon"><Icon name={outcome.verdict === "Suspected relay" ? "warning" : outcome.verdict === "Verify PIN" ? "help" : "check"} size={22} /></span>
      <div><small>Verdict</small><h3>{outcome.verdict}</h3><p>{flagged.length ? `${flagged.length} voting check${flagged.length === 1 ? "" : "s"} flagged this tap` : outcome.verdict === "Verify PIN" ? "No check fired, but the timing jumped" : unprofiled ? "Nothing flagged. This card has no history, so the per-card check did not run." : "Nothing flagged"}</p></div>
    </div>
  )
  const legend = <div className="ev-legend"><span><i className="ppse" />PPSE</span><span><i className="aid" />AID</span><span><i className="zone-key" />Decision window</span></div>
  const explainers = (
    <>
      <section><h3>What the words mean</h3><Glossary /></section>
      <section><h3>What each check does</h3><CheckSummaries /></section>
    </>
  )
  const checkList = (
    <ul className="det-checks">
      {rows.map(([name, fired]) => (
        <li key={name}><span><CheckLink name={name} /></span><b className={fired ? "fired" : fired === null ? "off" : "ok"}>{fired === null ? "Not run" : fired ? "Flagged" : "Within limit"}</b></li>
      ))}
      {real && <li><span>Baseline jump (safety step)</span><b className={real.baseline_jump ? "fired" : "ok"}>{real.baseline_jump ? "Jumped" : "Steady"}</b></li>}
    </ul>
  )

  return (
    <section className="panel panel-pad live-evidence" aria-label="Timing window and what was flagged">
      <div className="rp-head"><h2>Timing window</h2><span className="le-tools">{tag}{pairs && <Button small onClick={() => setExpanded(true)}>Expand</Button>}</span></div>
      <div className="le-progress">
        <span>Stage<b>{stage}</b></span>
        <span>Pairs<b className="mono">{pairsDone} / {pairsTotal}</b></span>
        <span>Mode<b>{real?.fast_mode ? "Fast" : "Standard"}</b></span>
      </div>
      {!pairs || !outcome ? (
        <p className="le-empty">{update.phase === "measuring" ? "Measuring the taps…" : "Take a sale to see the timing of every tap, the decision window and what was flagged."}</p>
      ) : (
        <>
          {verdictBlock}
          <div className="le-body">
            <div className="le-col">
              {legend}
              <button type="button" className="le-chart" aria-label="Expand the timing window to see it larger" onClick={() => setExpanded(true)}><TimingChart pairs={pairs} /></button>
              <p className="sr-only">{chartSummary}</p>
              {real?.replay && <p className="fine">Replay of {real.replay.label} (session {real.replay.session_id}). Nothing was measured now.</p>}
            </div>
            <div className="le-col">
              <h3 className="le-h">What was flagged</h3>
              {checkList}
              {outcome.action && <p className="le-action"><small>What the terminal does</small><b>{outcome.action}</b></p>}
              <p className="le-rule">Any one voting check flagged gives Suspected relay. A baseline jump with nothing flagged gives Verify PIN.</p>
              <p className="fine">A flag is a timing signal, not proof of fraud. <StatusBadge value={outcome.verdict} /></p>
            </div>
          </div>
        </>
      )}
      {expanded && pairs && outcome && (real
        ? <EvidenceDrawer result={real} outcome={outcome} onClose={() => setExpanded(false)} />
        : (
          <Drawer wide onClose={() => setExpanded(false)} title="Timing window" eyebrow={tag}>
            {verdictBlock}
            <section><h3>Timing of every tap</h3>{legend}<TimingChart pairs={pairs} /><p className="fine">Recorded timing, replayed. Nothing was measured now.</p></section>
            <section><h3>What was flagged</h3>{checkList}</section>
            {explainers}
          </Drawer>
        ))}
    </section>
  )
}
