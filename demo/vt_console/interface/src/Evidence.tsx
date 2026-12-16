import { useState } from "react"
import { Drawer, Icon, SourceTag, StatusBadge } from "./ui"
import { relayLabel, type TapResult } from "./real"
import { checkRows, type Outcome } from "./Terminal"
import { CheckLink, CheckSummaries, Glossary } from "./Design"

const fmt = (value?: number | null, digits = 1) => value == null ? "—" : value.toFixed(digits)
const KIND: Record<string, string> = { "Pair-level random forest model": "Trained model", "Window-level random forest model": "Trained model" }

// The timing of every pair of the tap: PPSE and AID answer time per pair, the baseline on the left and the decision window on the right.
export function TimingChart({ pairs }: { pairs: { ppse_ms: number; aid_ms: number }[] }) {
  const [hover, setHover] = useState<number | null>(null)
  const width = 760, height = 330
  const pad = { l: 46, r: 18, t: 18, b: 54 }
  const plotW = width - pad.l - pad.r, plotH = height - pad.t - pad.b
  const values = pairs.flatMap((pair) => [pair.ppse_ms, pair.aid_ms])
  const min = Math.max(0, Math.floor(Math.min(...values) - 8))
  const max = Math.ceil(Math.max(...values) + 8)
  const y = (value: number) => pad.t + plotH - ((value - min) / (max - min)) * plotH
  const x = (index: number) => pad.l + (index / (pairs.length - 1)) * plotW
  const baselineCount = pairs.length - 10   // 30, or 10 in fast mode
  const move = (event: React.MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const cursor = ((event.clientX - box.left) / box.width) * width
    setHover(Math.max(0, Math.min(pairs.length - 1, Math.round(((cursor - pad.l) / plotW) * (pairs.length - 1)))))
  }
  const tipX = hover == null ? 0 : Math.min(Math.max(x(hover) + 10, pad.l), width - 190)
  return (
    <svg className="ev-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="PPSE and AID answer time of every pair" onMouseMove={move} onMouseLeave={() => setHover(null)}>
      <rect className="zone" x={x(baselineCount - 0.5)} y={pad.t} width={x(pairs.length - 1) - x(baselineCount - 0.5)} height={plotH} />
      {[0, 0.25, 0.5, 0.75, 1].map((tick) => <g key={tick}><line className="grid" x1={pad.l} x2={width - pad.r} y1={pad.t + plotH * tick} y2={pad.t + plotH * tick} /><text x={pad.l - 10} y={pad.t + plotH * tick + 4} textAnchor="end">{Math.round(max - (max - min) * tick)}</text></g>)}
      {[0, 5, 10, 15, 20, 25, 30, 35, pairs.length - 1].filter((tick, k, all) => tick < pairs.length && all.indexOf(tick) === k).map((tick) => <text key={tick} x={x(tick)} y={pad.t + plotH + 18} textAnchor="middle">{tick + 1}</text>)}
      <text className="zone-label" x={pad.l + 4} y={pad.t - 6} textAnchor="start">ms</text>
      <line className="split" x1={x(baselineCount - 0.5)} x2={x(baselineCount - 0.5)} y1={pad.t} y2={pad.t + plotH} />
      <text className="zone-label" x={x((baselineCount - 1) / 2)} y={pad.t + plotH + 44} textAnchor="middle">Baseline · {baselineCount} pairs</text>
      <text className="zone-label" x={x(baselineCount + 4.5)} y={pad.t + plotH + 44} textAnchor="middle">Decision · 10 pairs</text>
      {pairs.map((pair, index) => (
        <g key={index}>
          <line className="link" x1={x(index)} x2={x(index)} y1={y(pair.ppse_ms)} y2={y(pair.aid_ms)} />
          <rect className="point ppse" x={x(index) - 3} y={y(pair.ppse_ms) - 3} width="6" height="6" />
          <circle className="point aid" cx={x(index)} cy={y(pair.aid_ms)} r="3.6" />
        </g>
      ))}
      {hover != null && (
        <g className="tooltip">
          <line className="hover-line" x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + plotH} />
          <rect x={tipX} y={pad.t + 8} width="172" height="68" rx="4" />
          <text x={tipX + 10} y={pad.t + 27}>Pair {hover + 1} · {hover < baselineCount ? "Baseline" : "Decision"}</text>
          <text x={tipX + 10} y={pad.t + 47}>PPSE</text><text x={tipX + 162} y={pad.t + 47} textAnchor="end">{fmt(pairs[hover].ppse_ms)} ms</text>
          <text x={tipX + 10} y={pad.t + 64}>AID</text><text x={tipX + 162} y={pad.t + 64} textAnchor="end">{fmt(pairs[hover].aid_ms)} ms</text>
        </g>
      )}
    </svg>
  )
}

// "Why this result": everything the detector saw and decided for one real tap.
export function EvidenceDrawer({ result, outcome, onClose }: { result: TapResult; outcome: Outcome; onClose: () => void }) {
  const [raw, setRaw] = useState(false)
  const v = result.v2
  const rows = checkRows(result)
  const observed: Record<string, [string, string]> = {
    "Pair-level random forest model": [fmt(result.ensemble.pair_rf_model_score, 3), fmt(result.ensemble.limits.pair_rf_model, 3)],
    "Window-level random forest model": [fmt(result.ensemble.window_rf_model_score, 3), fmt(result.ensemble.limits.window_rf_model, 3)],
    "Standard-deviation rule": [fmt(result.ensemble.sd_rule_ms, 2) + " ms", fmt(result.ensemble.limits.sd_rule_ms, 2) + " ms"],
    "Per-card regression-residual": [fmt(v.z_gap, 2), fmt(v.gap_threshold, 2)],
  }
  const route = result.relay_routed ? relayLabel(result.relay_mode, result.injected_delay_ms) : "Direct, no relay"
  return (
    <Drawer wide onClose={onClose} eyebrow={<><span className="mono">{result.card_id}</span><SourceTag kind="live" /></>} title="Why this result"
      footer={<span className="fine">One flagged tap is a timing signal, not proof of fraud. Proxima flags a tap; it does not stop or approve a payment.</span>}>
      <div className={`verdict-block ${outcome.verdict === "Verify PIN" ? "inconclusive" : outcome.verdict === "Suspected relay" ? "suspicious" : "genuine"}`}>
        <span className="vb-icon"><Icon name={outcome.verdict === "Suspected relay" ? "warning" : outcome.verdict === "Verify PIN" ? "help" : "check"} size={24} /></span>
        <div><small>Verdict</small><h3>{outcome.verdict}</h3><p>Advice: {outcome.action}</p></div>
      </div>

      <section>
        <h3>Timing measurements</h3>
        <div className="ev-legend"><span><i className="ppse" />PPSE</span><span><i className="aid" />AID</span><span><i className="zone-key" />Decision window</span></div>
        <TimingChart pairs={result.pairs} />
        <p className="fine">Each pair is one SELECT PPSE and one SELECT AID answered by the card, in milliseconds. Move the mouse over the chart to read a pair.</p>
      </section>

      <section>
        <h3>Key metrics</h3>
        <dl className="kv">
          <div><dt>Baseline PPSE / AID</dt><dd className="mono">{fmt(v.baseline_ppse_ms)} / {fmt(v.baseline_aid_ms)} ms</dd></div>
          <div><dt>Judged pairs PPSE / AID</dt><dd className="mono">{fmt(v.window_ppse_ms)} / {fmt(v.window_aid_ms)} ms</dd></div>
          <div><dt>Gap between AID and PPSE (judged pairs)</dt><dd className="mono">{fmt(v.window_gap_ms)} ms</dd></div>
          <div><dt>This card's usual gap range</dt><dd className="mono">{v.gap_lo_ms != null ? `${fmt(v.gap_lo_ms)} to ${fmt(v.gap_hi_ms)} ms` : v.gap_reason || "no enrolled line"}</dd></div>
        </dl>
      </section>

      <section>
        <h3>The five checks</h3>
        <table className="table ev-rules">
          <thead><tr><th>Check</th><th>Measured</th><th>Limit</th><th>Result</th></tr></thead>
          <tbody>
            {rows.map(([name, fired]) => (
              <tr key={name}>
                <td><CheckLink name={name} /> <small className={`kind-tag ${KIND[name] ? "model" : "rule"}`}>{KIND[name] ?? "Rule"}</small></td>
                <td className="mono">{fired === null ? "—" : observed[name][0]}</td><td className="mono">{fired === null ? "—" : observed[name][1]}</td>
                <td><b className={fired ? "fired" : fired === null ? "off" : "ok"}>{fired === null ? (name === "Per-card regression-residual" && v.gap_reason ? "Not judged" : "Not run") : fired ? "Fired" : "Within limit"}</b></td>
              </tr>
            ))}
            <tr><td>Baseline jump (safety step)</td><td className="mono">{fmt(result.changepoint_z, 2)}</td><td className="mono">3.00</td><td><b className={result.baseline_jump ? "fired" : "ok"}>{result.baseline_jump ? "Jumped" : "Steady"}</b></td></tr>
          </tbody>
        </table>
        {v.gap_reason && <p className="fine">Per-card check: {v.gap_reason}</p>}
      </section>

      <section>
        <h3>What actually happened</h3>
        <dl className="kv">
          <div><dt>Card</dt><dd className="mono">{result.card_id}</dd></div>
          <div><dt>How the tap was sent</dt><dd>{route}</dd></div>
          <div><dt>Pairs used</dt><dd className="mono">{result.pairs_used.baseline} baseline + {result.pairs_used.window} judged{result.fast_mode ? " (fast mode)" : ""}</dd></div>
          <div><dt>Verdict</dt><dd><StatusBadge value={outcome.verdict} /></dd></div>
        </dl>
        <p className="fine">The detector is not told how the tap was sent. It is shown here only so you can compare.</p>
      </section>

      <section>
        <button type="button" className="text-btn" onClick={() => setRaw(!raw)} aria-expanded={raw}>{raw ? "Hide" : "Show"} the full result</button>
        {raw && <pre className="ev-raw">{JSON.stringify(result, null, 2)}</pre>}
      </section>
      <section><h3>What the words mean</h3><Glossary /></section>
      <section><h3>What each check does</h3><CheckSummaries /></section>
    </Drawer>
  )
}
