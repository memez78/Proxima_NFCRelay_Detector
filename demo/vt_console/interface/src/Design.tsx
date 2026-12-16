import { useEffect, useState } from "react"
import { CONSOLE_URL, getJson } from "./real"
import { CHECKS, checkIdOf, type CheckInfo } from "./checks"
import { Icon, Modal, PageHeader, useApp, Button, StatusBadge } from "./ui"

type ModelSet = { label: string; limits: Record<string, number>; limit_point: number; baseline_pairs: number; window_pairs: number }
type Interval = { value: number }
type Step = { step: string; text: string; models?: { columns: string[]; rows: { name: string; values: number[] }[] }; situations?: { column_names: string[]; situations: { name: string; columns: Interval[] }[] } }
type Live = { models: ModelSet[]; steps: Record<string, Step> }

// the limits and the measured numbers are read once from the model files and the saved notebook
let liveRequest: Promise<Live> | null = null
const loadLive = () => liveRequest ??= Promise.all([getJson<ModelSet[]>(`${CONSOLE_URL}/api/models`), getJson<{ steps: Step[] }>(`${CONSOLE_URL}/api/research/notebook`, 20000)])
  .then(([models, notebook]) => ({ models, steps: Object.fromEntries(notebook.steps.map((s) => [s.step, s])) }))
function useLive() {
  const [live, setLive] = useState<Live | null>(null)
  useEffect(() => { loadLive().then(setLive).catch(() => setLive(null)) }, [])
  return live
}
// one model's row of notebook Step 4.2: [ROC-AUC, PR-AUC, false alarm %, detection %, ...]
const aloneRow = (live: Live | null, name?: string) => name ? live?.steps["4.2"]?.models?.rows.find((r) => r.name.startsWith(name)) : undefined
// one situation of notebook Step 6.2, columns: [0] a single rule alone (not used), [1] OR-ensemble without the standard-deviation rule, [2] OR-ensemble
const situation = (live: Live | null, name: string) => live?.steps["6.2"]?.situations?.situations.find((s) => s.name === name)?.columns.map((c) => c.value)
const pct = (value?: number) => value == null ? "…" : `${Number(value.toFixed(1))} %`

// one check: plain words first, the exact method folded underneath
export function CheckDetail({ id }: { id: string }) {
  const check = CHECKS.find((c) => c.id === id) as CheckInfo
  const live = useLive()
  const row = aloneRow(live, check.notebookRow)
  const limit = check.limitKey && live?.models[0]?.limits[check.limitKey]
  return (
    <div className="dg-detail">
      <div className="dg-detail-head"><h3>{check.name}</h3><span className={`kind-tag ${check.kind === "ML MODEL" ? "model" : "rule"}`}>{check.kind === "ML MODEL" ? "Trained model" : "Rule"}</span></div>
      <p className="body"><b>{check.short}</b></p>
      <ol>{check.how.map((line) => <li key={line}>{line}</li>)}</ol>
      <h4>What it cannot see</h4>
      <p className="body">{check.weak}</p>
      {check.needs && <p className="body"><b>Needs:</b> {check.needs}</p>}
      <details className="dg-tech">
        <summary>Technical description</summary>
        <ul>{check.tech.map((line) => <li key={line}>{line}</li>)}</ul>
        {limit != null && <p className="body">Limit in use (30 + 10 pairs): <b className="mono">{check.limitKey === "sd_rule_ms" ? `${limit.toFixed(2)} ms` : limit.toFixed(3)}</b></p>}
        {row && <p className="body">On its own, in the notebook's comparison (Step 4.2, each card judged by models that never saw it): caught <b className="mono">{pct(row.values[3])}</b> of relayed windows, false alarms on <b className="mono">{pct(row.values[2])}</b> of genuine windows.</p>}
      </details>
    </div>
  )
}

// A check name that can be clicked anywhere in the console: opens its explanation, with a way to the full page.
export function CheckLink({ name }: { name: string }) {
  const { open } = useApp()
  const [shown, setShown] = useState(false)
  const id = checkIdOf(name)
  if (!id) return <>{name}</>
  return (
    <>
      <button type="button" className="check-link" title="What is this check?" onClick={() => setShown(true)}>{name}</button>
      {shown && <Modal title={name} onClose={() => setShown(false)} actions={<><Button onClick={() => setShown(false)}>Close</Button><Button primary onClick={() => { setShown(false); open("design", { check: id }) }}>How it works</Button></>}><CheckDetail id={id} /></Modal>}
    </>
  )
}

const STEPS: [string, string][] = [
  ["Read", "The reader sends the card two standard commands, SELECT PPSE and SELECT AID, again and again. No card number is read."],
  ["Time", "It times every answer in milliseconds. One PPSE answer and one AID answer make a pair; a tap collects 40 pairs."],
  ["Compare", "The last 10 pairs are compared with the first 30 pairs of the same tap and, for a known card, with its history."],
  ["Check", "Four checks vote, each looking for a different sign of a relay: uneven answers, a sudden slow-down, or answers off the card's usual pattern."],
  ["Decide", "If any check fires, the tap is flagged. Proxima flags a tap; it does not stop or approve a payment. The advice is to ask for the card to be inserted (chip and PIN)."],
]
// the order of these rows is the order the live detector decides in (demo/proxima_pay/server.py, run_tap)
const VERDICTS: [string, string, string][] = [
  ["Suspected relay", "At least one check fired.", "Ask for the card to be inserted (chip and PIN). A signal, not proof."],
  ["Verify PIN", "No check fired, but the measurement cannot be trusted: the card's timing jumped during the first 30 pairs, or a known card answered outside the range its history covers.", "Ask for the card to be inserted (chip and PIN). A measurement problem, not an accusation."],
  ["Genuine", "No check fired and the timing stayed steady. This includes a card with no history, or fast mode: the per-card check simply did not run.", "Nothing to do."],
]

// The words of a contactless tap, in plain language. One list, shown on the About page and in the detection panels.
const WORDS: [string, string][] = [
  ["Contactless tap", "A card or phone held to the reader. The two exchange short messages by radio. Proxima never reads the card number and never sends a PIN command."],
  ["Command and answer", "The reader sends a command and the chip sends an answer. Proxima only measures how long each answer takes, in milliseconds."],
  ["SELECT PPSE", "The reader's first question: which payment applications do you have? PPSE is the card's directory of payment apps. The card answers with a list, for example Visa or Mastercard."],
  ["SELECT AID", "The second question: open this application. An AID is the number that names one payment app, such as one for Visa debit. The card answers that it is ready."],
  ["Pair", "One PPSE answer and the AID answer that follows it. A full check measures 40 pairs (20 in fast mode)."],
  ["Relay attack (Ghost Tap)", "A criminal's phone passes the card's messages on to another phone far away, which pays at a terminal. The extra trip adds a small delay to every answer."],
  ["Baseline", "The first 30 pairs of a tap (10 in fast mode). They show how this card answers right now."],
  ["Decision window", "The last 10 pairs. The checks look at these and ask whether they are slower or more uneven than the baseline."],
  ["Limit", "Every check has a limit. If the tap goes past it, the check flags the tap. The limits are chosen on recorded data and then frozen."],
]

export function Glossary() {
  return <dl className="kv hw-words">{WORDS.map(([word, meaning]) => <div key={word}><dt>{word}</dt><dd>{meaning}</dd></div>)}</dl>
}

// One line for each of the four checks, read from the same list as the detailed explanations (checks.ts), so nothing is written twice.
export function CheckSummaries() {
  return (
    <dl className="kv hw-words">
      {CHECKS.map((c) => <div key={c.id}><dt>{c.name}<small className="muted"> · {c.kind === "ML MODEL" ? "trained model" : "rule"}</small></dt><dd>{c.short} {c.how[0]}</dd></div>)}
    </dl>
  )
}

export function Design({ embedded = false }: { embedded?: boolean }) {
  const { filters, open } = useApp()
  const live = useLive()
  const opened = filters.check && CHECKS.some((c) => c.id === filters.check) ? filters.check : ""
  const pairRf = aloneRow(live, "Pair-level RF model"), windowRf = aloneRow(live, "Window-level RF model")
  const genuine = situation(live, "genuine"), earlyHop = situation(live, "early-onset real hop")
  const full = live?.models.find((m) => m.baseline_pairs === 30) ?? live?.models[0]
  const fast = live?.models.find((m) => m.baseline_pairs === 10)
  useEffect(() => { if (opened) document.getElementById(`check-${opened}`)?.scrollIntoView({ block: "start" }) }, [opened])
  return (
    <>
      {!embedded && <PageHeader title="How detection works" description="How one tap on the reader becomes a verdict." />}

      <section className="panel panel-pad">
        <h2>Words you need first</h2>
        <p className="body">Nothing here needs any knowledge of card payments.</p>
        <Glossary />
      </section>

      <section className="panel panel-pad">
        <ol className="hw-flow">
          {STEPS.map(([title, text], k) => <li key={title}><span>{k + 1}</span><b>{title}</b><p>{text}</p></li>)}
        </ol>
        <p className="body hw-why"><b>Why timing works.</b> A relay passes the card's answers through other devices, often over a network. Each answer then takes a little longer, usually a few milliseconds, and the extra time changes from one answer to the next. Cards answer at different speeds, so Proxima compares a card with itself rather than with one fixed number.</p>
      </section>

      <section className="panel table-panel">
        <div className="panel-head"><div><h2>The four outcomes</h2><p>What each one means and the advice that goes with it.</p></div></div>
        <div className="table-wrap"><table className="table hw-verdicts">
          <thead><tr><th>Verdict</th><th>When</th><th>Advice</th></tr></thead>
          <tbody>
            {VERDICTS.map(([name, when, action]) => <tr key={name}><td><StatusBadge value={name} /></td><td>{when}</td><td>{action}</td></tr>)}
            <tr><td><span className="badge neutral">No verdict</span></td><td>The card stopped answering during the tap (three failed pairs in a row).</td><td>"Tap again". Nothing is logged as an incident.</td></tr>
          </tbody>
        </table></div>
        <p className="fine hw-note">One flagged tap is a timing signal, not proof of fraud. Whether inserting the card stops a relay has not been tested. The full check takes about 5.4 s, so it flags after the fact and cannot gate a tap.</p>
      </section>

      <h2 className="section-h">Technical details</h2>
      <div className="hw-details">
        <details className="panel hw-block" open={!!opened}>
          <summary><b>The checks</b><span>What each of the four checks looks at, its limit and how it did on its own</span></summary>
          <div className="hw-checks">
            {CHECKS.map((c) => (
              <details key={c.id} id={`check-${c.id}`} className="hw-check" open={opened === c.id}>
                <summary><b>{c.name}</b><span className={`kind-tag ${c.kind === "ML MODEL" ? "model" : "rule"}`}>{c.kind === "ML MODEL" ? "Trained model" : "Rule"}</span><small>{c.short}</small></summary>
                <CheckDetail id={c.id} />
              </details>
            ))}
          </div>
        </details>

        <details className="panel hw-block">
          <summary><b>Why one fired check is enough</b><span>The reason for combining the checks with OR, and its cost</span></summary>
          <div className="hw-text">
            <p>Each check is blind to some relays. A check that compares the tap with its own first 30 pairs cannot see a relay that is on from the very first pair, because the baseline is slow too. The forests and the standard-deviation rule also look at how uneven the answers are, which such a relay still shows.</p>
            <p>In the notebook (Step 6.2, relays over a real network that were on from the first pair): the combination without the standard-deviation rule caught <b className="mono">{pct(earlyHop?.[1])}</b>; the full combination <b className="mono">{pct(earlyHop?.[2])}</b>.</p>
            <p>The cost is false alarms: on genuine taps the combination without the standard-deviation rule flagged <b className="mono">{pct(genuine?.[1])}</b>, the full combination <b className="mono">{pct(genuine?.[2])}</b>. Every check that is added gives a genuine tap one more chance to be flagged, so the combination trades a few more false alarms for many more caught relays.</p>
            <p className="fine">Development data. These numbers come from the same recordings the methods were chosen on, so they are optimistic.</p>
          </div>
        </details>

        <details className="panel hw-block">
          <summary><b>Why there are two random forests</b><span>What each adds, and what was not measured</span></summary>
          <div className="hw-text">
            <p>The <b>pair-level forest</b> scores each pair on its own and averages the scores. The <b>window-level forest</b> scores the last 10 pairs as one group, so it can also see how much they spread.</p>
            <p>The notebook compared seven methods at the same false-alarm level (Step 4.2). On their own, the window-level forest caught <b className="mono">{pct(windowRf?.values[3])}</b> of relayed windows and the pair-level forest <b className="mono">{pct(pairRf?.values[3])}</b>.</p>
            <p>The combination keeps both forests and the standard-deviation rule. Measured on 10 November 2026 (trial log Appendix AY, development data, each card held out): the pair-level forest adds 20 to 40 points on 1 ms relays switched on mid-tap at the same false alarms, and costs nothing on relays that are on from the start. The window-level forest is tuned for the jittery hop; trained only on clean delays it catches the 1 ms relays as well as the pair-level forest but then misses the hop. Each forest covers a different relay.</p>
          </div>
        </details>

        <details className="panel hw-block">
          <summary><b>The baseline and the two safety steps</b><span>When a tap is not judged, or not trusted</span></summary>
          <div className="hw-text">
            <p><b>Baseline.</b> The first 30 pairs of every tap. They describe how this card answers on this reader right now, so the checks compare the card with itself. The normal wobble of the baseline is measured as 1.4826 × the median absolute deviation, never below 0.1 ms.</p>
            <p><b>Safety step 1: did the card keep answering?</b> A pair that fails restarts the card and is not used. Three failed pairs in a row stop the tap with no verdict, and the terminal says "Tap again".</p>
            <p><b>Safety step 2: did the baseline jump?</b> If the PPSE times jump halfway through the 30 baseline pairs (a change-point score above 3.0), the baseline is not trusted. The checks still run: if one fires, the verdict is Suspected relay; if none fires, it is Verify PIN. This step was added for the live demo and is not part of the frozen detector that was tested.</p>
          </div>
        </details>

        <details className="panel hw-block">
          <summary><b>How the verdict is chosen</b><span>The exact order the live detector follows</span></summary>
          <ol className="hw-text hw-order">
            <li>Any of the four voting checks fired (pair-level forest, window-level forest, standard-deviation rule, per-card check) → <b>Suspected relay</b>.</li>
            <li>Otherwise, the baseline jumped → <b>Verify PIN</b>.</li>
            <li>Otherwise, the per-card check could not run because the card has no history (a new card or card_6) or fast mode was used → <b>Genuine</b> (the per-card check did not run).</li>
            <li>Otherwise, a known card whose gap was above the range its history covers → <b>Verify PIN</b>.</li>
            <li>Otherwise → <b>Genuine</b>.</li>
          </ol>
        </details>

        <details className="panel hw-block">
          <summary><b>Fast mode and the limits in use</b><span>Read from the model files</span></summary>
          <div className="hw-text">
            <p>Fast mode uses 10 + 10 pairs (about 2.7 s instead of 5.4 s) with its own trained forests and limits. It runs 3 of the 4 voting checks: the frozen per-card code needs a 30-pair baseline. A tap with no fired check ends as Genuine. The method was checked on existing data (notebook Step 8.7, development data); fast mode has not been tested live.</p>
            {full && <div className="table-wrap"><table className="table">
              <thead><tr><th>Limit</th><th>30 + 10 pairs</th>{fast && <th>Fast mode (10 + 10)</th>}</tr></thead>
              <tbody>
                <tr><td>Pair-level random forest model</td><td className="mono">{full.limits.pair_rf_model.toFixed(3)}</td>{fast && <td className="mono">{fast.limits.pair_rf_model.toFixed(3)}</td>}</tr>
                <tr><td>Window-level random forest model</td><td className="mono">{full.limits.window_rf_model.toFixed(3)}</td>{fast && <td className="mono">{fast.limits.window_rf_model.toFixed(3)}</td>}</tr>
                <tr><td>Standard-deviation rule (ms)</td><td className="mono">{full.limits.sd_rule_ms.toFixed(2)}</td>{fast && <td className="mono">{fast.limits.sd_rule_ms.toFixed(2)}</td>}</tr>
                <tr><td>Share of genuine windows below each limit</td><td className="mono">{full.limit_point}</td>{fast && <td className="mono">{fast.limit_point}</td>}</tr>
              </tbody>
            </table></div>}
            <p className="fine">The per-card check uses frozen per-card thresholds. Model file hashes are on the <button type="button" className="link" onClick={() => open("models")}>Models</button> page.</p>
          </div>
        </details>

        <details className="panel hw-block">
          <summary><b>What it was tested on</b><span>The scope of the results</span></summary>
          <div className="hw-text">
            <p>The checks were tested with relay delays made on the laptop and a real network round trip on my own network, on six cards at three distances. A real relay between two phones was not tested.</p>
            <p>The full results, card by card, are on <button type="button" className="link" onClick={() => open("research")}>Research results</button>.</p>
          </div>
        </details>
      </div>
      {!live && <p className="fine"><Icon name="clock" size={14} /> Reading the limits and the notebook results…</p>}
    </>
  )
}
