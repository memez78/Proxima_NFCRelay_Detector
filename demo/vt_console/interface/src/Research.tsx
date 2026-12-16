import { useEffect, useRef, useState } from "react"
import { CONSOLE_URL, getJson } from "./real"
import { EmptyState, Icon, Metric, PageHeader } from "./ui"

type Facet = { value: string; rows: number }
type CommandStat = { median: number; q25: number; q75: number; n: number } | null
type CardStat = { card: string; rows: number; sessions: number; genuine_rows: number; delayed_rows: number; data_sets: string[]; distances: { distance_mm: number; sessions: number; ppse: CommandStat; aid: CommandStat }[] }
type DatasetInfo = { rows: number; sessions: number; columns: string[]; facets: Record<string, Facet[]>; cards: CardStat[]; source: string; size_mb: number; saved: string; unit_note: string }
type RowsPage = { total: number; page: number; size: number; columns: string[]; rows: string[][] }
type Interval = { value: number; low: number; high: number }
type Step = {
  step: string; cell: number; title: string; text: string
  models?: { columns: string[]; rows: { name: string; values: number[] }[] }
  confusion?: { called_genuine_really_genuine: number; called_relay_really_genuine: number; called_genuine_really_relay: number; called_relay_really_relay: number; false_alarm_percent: number; detection_percent: number } | null
  situations?: { column_names: string[]; situations: { name: string; columns: Interval[] }[]; per_card: { card: string; false_alarm: number; one_ms: number; early_onset_hop: number }[] }
  tradeoff?: { columns: string[]; rows: number[][] }
}
type Notebook = { source: string; saved: string; steps: Step[] }

// the network of each card, from the project notes (CLAUDE.md); card_6 is the test-only card
const NETWORK: Record<string, string> = { card_1: "Mastercard", card_2: "Mastercard", card_3: "Visa", card_4: "Visa", card_5: "Visa", card_6: "Test-only card" }
const FILTER_LABELS: [string, string][] = [["data_set", "Data set"], ["distance_mm", "Distance (mm)"], ["label", "Label"], ["command", "Command"], ["build", "Build"], ["placement", "Placement"], ["mode", "Collection mode"]]

// The test card shown in the old Research view: it changes with the chosen profile.
function CardFace({ card }: { card: string }) {
  const network = NETWORK[card] ?? "Card"
  const theme = network === "Visa" ? "visa" : network === "Mastercard" ? "mastercard" : "silver"
  return (
    <div className={`card-face ${theme}`} key={card} aria-label={`${card}, ${network}`}>
      <div className="cf-top"><b>PROXIMA</b><small>TEST CARD</small><Icon name="contactless" size={20} /></div>
      <span className="cf-chip" />
      <div className="cf-bottom">
        <span>{card.replace("_", " ").toUpperCase()}</span>
        {network === "Mastercard" ? <span className="cf-mc" aria-hidden="true"><i /><i /></span> : network === "Visa" ? <b className="cf-visa">VISA</b> : <small>TEST ONLY</small>}
      </div>
    </div>
  )
}

const Source = ({ nb, step }: { nb: Notebook; step: Step }) => <p className="fine rs-source">Notebook step {step.step} · saved {nb.saved}</p>

export function Research() {
  const [info, setInfo] = useState<DatasetInfo | null>(null)
  const [notebook, setNotebook] = useState<Notebook | null>(null)
  const [failed, setFailed] = useState(false)
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const [table, setTable] = useState<RowsPage | null>(null)
  const requestNumber = useRef(0)

  useEffect(() => {
    Promise.all([getJson<DatasetInfo>(`${CONSOLE_URL}/api/research/dataset`, 60000), getJson<Notebook>(`${CONSOLE_URL}/api/research/notebook`, 20000)])
      .then(([d, n]) => { setInfo(d); setNotebook(n) }).catch(() => setFailed(true))
  }, [])

  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString()
  useEffect(() => {
    const mine = ++requestNumber.current
    getJson<RowsPage>(`${CONSOLE_URL}/api/research/rows?${query}&page=${page}&size=20`, 30000).then((data) => { if (mine === requestNumber.current) setTable(data) }).catch(() => setFailed(true))
  }, [query, page])

  const setFilter = (key: string, value: string) => { setFilters((f) => ({ ...f, [key]: value })); setPage(1) }
  const card = info?.cards.find((c) => c.card === filters.card_id)
  const steps = Object.fromEntries((notebook?.steps ?? []).map((s) => [s.step, s]))
  const pages = table ? Math.max(1, Math.ceil(table.total / table.size)) : 1

  return (
    <>
      <PageHeader title="Research results" source="research" description="The recorded measurements and what the analysis measured on them." />
      {failed && <section className="panel"><EmptyState icon="warning" title="The research files could not be read" text="The console server could not open the dataset or the notebook." /></section>}
      {!info && !failed && <section className="panel panel-pad" aria-busy="true"><h2>Reading the dataset</h2><p className="fine">204,222 rows are loaded once, this takes a few seconds.</p><div className="skeleton" aria-hidden="true"><i /><i /><i /><i /></div></section>}

      {info && <>
        <div className="metrics">
          <Metric hero icon="models" label="Rows in the dataset" value={info.rows.toLocaleString()} sub={`${info.columns.length} columns · ${info.size_mb} MB`} />
          <Metric icon="reader" tone="teal" label="Sessions" value={info.sessions} sub={`${info.cards.length} cards · ${info.facets.data_set.length} data sets`} />
          <Metric icon="clock" tone="amber" label="Distances" value={info.facets.distance_mm.map((f) => f.value).sort((a, b) => Number(a) - Number(b)).join(" · ") + " mm"} sub="Spacer positions of the card" />
          <Metric icon="download" tone="blue" label="Dataset saved" value={info.saved.slice(0, 10)} sub="Recorded research sessions" />
        </div>

        <section className="panel panel-pad">
          <div className="panel-head"><div><h2>Card profiles</h2><p>Pick a card to filter the whole dataset below. {info.unit_note}.</p></div></div>
          <div className="rs-profile">
            <div className="rs-cardbox">{card ? <CardFace card={card.card} /> : <div className="rs-cardhint"><Icon name="reader" size={26} /><b>All cards</b><span>Choose a profile to see its card</span></div>}</div>
            <div className="rs-profile-body">
              <div className="rs-chips" role="radiogroup" aria-label="Card profile">
                <button type="button" role="radio" aria-checked={!filters.card_id} className={!filters.card_id ? "on" : ""} onClick={() => setFilter("card_id", "")}>All cards<small>{info.rows.toLocaleString()} rows</small></button>
                {info.cards.map((c) => <button type="button" role="radio" aria-checked={filters.card_id === c.card} key={c.card} className={filters.card_id === c.card ? "on" : ""} onClick={() => setFilter("card_id", c.card)}>{c.card}<small>{NETWORK[c.card]} · {c.sessions} sessions</small></button>)}
              </div>
              <div className="table-wrap"><table className="table">
                <thead><tr><th>{card ? `${card.card} by distance` : "Card"}</th><th>{card ? "Sessions" : "Rows"}</th><th>{card ? "PPSE median [middle 50 %] ms" : "Sessions"}</th><th>{card ? "AID median [middle 50 %] ms" : "Genuine · delayed rows"}</th></tr></thead>
                <tbody>
                  {card ? card.distances.map((d) => (
                    <tr key={d.distance_mm}><td><b>{d.distance_mm} mm</b></td><td className="mono">{d.sessions}</td>
                      <td className="mono">{d.ppse ? `${d.ppse.median} [${d.ppse.q25} to ${d.ppse.q75}]` : "—"}</td><td className="mono">{d.aid ? `${d.aid.median} [${d.aid.q25} to ${d.aid.q75}]` : "—"}</td></tr>
                  )) : info.cards.map((c) => (
                    <tr key={c.card} className="clickable" onClick={() => setFilter("card_id", c.card)}><td><b>{c.card}</b><small>{NETWORK[c.card]}</small></td><td className="mono">{c.rows.toLocaleString()}</td><td className="mono">{c.sessions}</td><td className="mono">{c.genuine_rows.toLocaleString()} · {c.delayed_rows.toLocaleString()}</td></tr>
                  ))}
                </tbody>
              </table></div>
              <p className="fine">{card ? `A wide middle range means a noisy card at that distance. Data sets of ${card.card}: ${card.data_sets.join(", ")}.` : "Genuine rows have no added delay; delayed rows are the recorded relay simulations."} Computed from the CSV: clean genuine rows only (no warm-up, card answered ok).</p>
            </div>
          </div>
        </section>

        <section className="panel table-panel">
          <div className="panel-head">
            <div><h2>Recorded data</h2><p>Every row of the dataset. Filters combine with the card profile above.</p></div>
            <div className="rs-downloads">
              <a className="button" href={`${CONSOLE_URL}/api/research/filtered.csv?${query}`}><Icon name="download" size={16} />Filtered CSV</a>
              <a className="button" href={`${CONSOLE_URL}/api/research/full.csv`}><Icon name="download" size={16} />Full CSV ({info.size_mb} MB)</a>
            </div>
          </div>
          <div className="rs-filters">
            {FILTER_LABELS.map(([key, label]) => (
              <label key={key}>{label}
                <select value={filters[key] ?? ""} onChange={(e) => setFilter(key, e.target.value)}>
                  <option value="">All</option>
                  {info.facets[key].map((f) => <option key={f.value} value={f.value}>{f.value} ({f.rows.toLocaleString()})</option>)}
                </select>
              </label>
            ))}
            <label>Session id contains<input value={filters.session ?? ""} placeholder="e.g. 20261009" onChange={(e) => setFilter("session", e.target.value)} /></label>
          </div>
          <div className="table-wrap rs-table"><table className="table">
            <thead><tr>{table?.columns.map((c) => <th key={c} title={c}>{c}</th>)}</tr></thead>
            <tbody>
              {table?.rows.length ? table.rows.map((row, k) => <tr key={k}>{row.map((cell, j) => <td key={j} className="mono nowrap">{cell || "·"}</td>)}</tr>)
                : <tr><td colSpan={info.columns.length}><EmptyState icon="filter" title="No rows match these filters" text="Clear a filter to see rows again." /></td></tr>}
            </tbody>
          </table></div>
          <div className="pagination">
            <span>{table ? `${table.total.toLocaleString()} rows match · page ${page} of ${pages.toLocaleString()}` : "Reading rows"}</span>
            <div><button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span className="page-now">Page {page}</span><button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>
          </div>
          <p className="fine rs-foot">rtt_card_us and rtt_total_us are microseconds; hop_us is the real network hop; delay_ms is the added delay of a delayed row. · means empty. Dataset saved {info.saved}.</p>
        </section>
      </>}

      {notebook && <>
        <h2 className="section-h">Measured results</h2>
        <p className="body page-lead">All timings were measured on a laptop with an ESP32 + PN532 over USB, so they do not transfer to another reader without new measurements. These results use the development data: the same recordings the methods were chosen on, after many variants were tried, so they are optimistic. Each card is judged by models that never saw it. The one-time test results are reported in the thesis.</p>
        {steps["6.1"]?.confusion && <section className="panel panel-pad">
          <div className="panel-head"><div><h2>The combined checks (OR-ensemble), all windows</h2><p>{steps["6.1"].title.replace(/^Step [\d.]+[a-z]?: /, "")}</p></div></div>
          <div className="metrics">
            <Metric icon="warning" tone="amber" label="False alarm rate" value={`${steps["6.1"].confusion.false_alarm_percent} %`} sub={`${steps["6.1"].confusion.called_relay_really_genuine} of ${steps["6.1"].confusion.called_genuine_really_genuine + steps["6.1"].confusion.called_relay_really_genuine} genuine windows called RELAY`} />
            <Metric icon="shield" tone="teal" label="Detection (recall)" value={`${steps["6.1"].confusion.detection_percent} %`} sub={`${steps["6.1"].confusion.called_relay_really_relay} of ${steps["6.1"].confusion.called_genuine_really_relay + steps["6.1"].confusion.called_relay_really_relay} relay windows called RELAY`} />
            <Metric icon="close" tone="red" label="Missed relay windows" value={steps["6.1"].confusion.called_genuine_really_relay} sub="called genuine but really relay" />
            <Metric icon="check" label="Genuine windows kept" value={steps["6.1"].confusion.called_genuine_really_genuine} sub="called genuine and really genuine" />
          </div>
          <p className="body rs-caution">{steps["6.1"].text.split("\n\n").filter((p) => p.includes("relay windows are")).join(" ").replace(/\n/g, " ")}</p>
          <Source nb={notebook} step={steps["6.1"]} />
        </section>}

        {steps["6.2"]?.situations && <section className="panel panel-pad">
          <div className="panel-head"><div><h2>Detection by situation</h2><p>Percent of windows called RELAY, mean over cards, 95 % interval from resampled whole sessions. The pooled number hides the weak places, so every situation is shown.</p></div></div>
          <div className="table-wrap"><table className="table rs-situations">
            <thead><tr><th>Situation</th>{steps["6.2"].situations.column_names.map((c) => <th key={c}>{c}</th>)}<th>OR-ensemble</th></tr></thead>
            <tbody>
              {steps["6.2"].situations.situations.map((s, k, all) => {
                const falseAlarm = k < 2, unseen = k >= all.length - 2
                return (
                  <tr key={s.name}>
                    <td><b>{s.name}</b>{falseAlarm && <small>false alarm: lower is better</small>}{unseen && <small>relay that nothing sees</small>}</td>
                    {s.columns.map((c, j) => <td key={j} className="mono">{c.value.toFixed(1)} <small>[{c.low.toFixed(1)}–{c.high.toFixed(1)}]</small></td>)}
                    <td><span className={`rs-bar ${falseAlarm ? "alarm" : ""}`}><i style={{ width: `${Math.max(1, s.columns[2].value)}%` }} /></span></td>
                  </tr>
                )
              })}
            </tbody>
          </table></div>
          <h3>Per card (OR-ensemble)</h3>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Card</th><th>False alarm %</th><th>1 ms relay %</th><th>Early-onset real hop %</th></tr></thead>
            <tbody>{steps["6.2"].situations.per_card.map((c) => <tr key={c.card}><td><b>{c.card}</b></td><td className="mono">{c.false_alarm}</td><td className="mono">{c.one_ms}</td><td className="mono">{c.early_onset_hop}</td></tr>)}</tbody>
          </table></div>
          <p className="fine">The notebook shows the weak cards instead of averaging them away.</p>
          <Source nb={notebook} step={steps["6.2"]} />
        </section>}

        {steps["6.3"]?.tradeoff && <section className="panel panel-pad">
          <div className="panel-head"><div><h2>Trade-off between false alarms and detection</h2><p>The limit moves from 95 % to 99.9 % of genuine windows. No single point is the answer; the whole curve is the result.</p></div></div>
          <div className="table-wrap"><table className="table">
            <thead><tr>{steps["6.3"].tradeoff.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{steps["6.3"].tradeoff.rows.map((r) => <tr key={r[0]} className={r[0] === Number(steps["6.3"].text.match(/limit point ([\d.]+) is the one used/)?.[1]) ? "rs-used" : ""}>{r.map((v, k) => <td key={k} className="mono">{k === 0 ? v.toFixed(3) : v.toFixed(1)}</td>)}</tr>)}</tbody>
          </table></div>
          <p className="fine">{steps["6.3"].text.match(/No single operating point[^.]*\./)?.[0] ?? ""} The highlighted row is the limit point used in the models.</p>
          <Source nb={notebook} step={steps["6.3"]} />
        </section>}

        {steps["4.2"]?.models && <section className="panel panel-pad">
          <div className="panel-head"><div><h2>Model comparison</h2><p>Seven methods compared at the same false-alarm level.</p></div></div>
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Model</th>{steps["4.2"].models.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{steps["4.2"].models.rows.map((r) => <tr key={r.name}><td><b>{r.name}</b></td>{r.values.map((v, k) => <td key={k} className="mono">{v}</td>)}</tr>)}</tbody>
          </table></div>
          <p className="fine">{steps["4.2"].text.split("\n").filter((l) => l.startsWith("operating point")).join(" ")}</p>
          <Source nb={notebook} step={steps["4.2"]} />
        </section>}

        <section className="panel panel-pad">
          <div className="panel-head"><div><h2>Full notebook output</h2><p>The text exactly as the notebook saved it, including the data, cleaning, cross-validation, feature, overfitting and per-card steps.</p></div></div>
          {notebook.steps.map((s) => (
            <details key={s.step} className="rs-raw"><summary><b>Step {s.step}</b> {s.title.replace(/^Step [\d.]+[a-z]?: /, "")}</summary><pre>{s.text}</pre><Source nb={notebook} step={s} /></details>
          ))}
        </section>
      </>}
    </>
  )
}
