import { useState } from "react"
import "./reports.css"
import { ALL, SNAPSHOT, SNAPSHOT_LABEL, customerNames, downloadFile, fmtTime, inScope, readers, reportingOf, toCsv } from "../data"
import type { Incident } from "../data"
import { Badge, Button, EmptyState, PageHeader, useApp } from "../ui"
import { SampleTag } from "./common"
import { Count, Ring } from "../motion"

type TypeId = "executive" | "incident" | "terminal" | "merchant"
type PeriodId = "24h" | "7d" | "30d" | "this-month" | "last-month" | "custom"
type Cell = string | number

// every setting that decides what the report contains
interface Settings {
  typeId: TypeId; merchantName: string; terminalIds: string[]; periodId: PeriodId; customStart: string; customEnd: string
  includes: string[]; statusFilter: string; verdictFilter: string; incidentId: string
}
interface Section { heading: string; rows: Cell[][] }
interface HistoryEntry { id: number; name: string; typeName: string; merchantLabel: string; periodLabel: string; format: string; generatedAt: string; sample: boolean; settings: Settings }

const WATERMARK = "SAMPLE REPORT: made-up merchants and incidents"
const SNAPSHOT_MS = new Date(SNAPSHOT).getTime()
const HOUR_MS = 3600000

const REPORT_TYPES: { id: TypeId; name: string; about: string; includeIds: string[] }[] = [
  { id: "executive", name: "Executive security summary", about: "Flagged taps, open and resolved, terminals not reporting.", includeIds: ["summary", "relay", "pin", "classification", "reporting"] },
  { id: "incident", name: "Incident report", about: "One chosen incident, or all incidents in scope.", includeIds: ["summary", "list", "classification", "history"] },
  { id: "terminal", name: "Terminal health", about: "Which terminals are reporting at the snapshot.", includeIds: ["summary", "reporting"] },
  { id: "merchant", name: "Merchant summary", about: "A merchant's flagged taps and terminals in plain words.", includeIds: ["summary", "relay", "pin", "list", "classification", "reporting"] },
]
const INCLUDE_NAMES: Record<string, string> = {
  summary: "Summary paragraph", relay: "Suspected relay events", pin: "Verify PIN events", list: "Incident list with status",
  classification: "Classification of resolved incidents", reporting: "Terminal reporting state", history: "Event history of the chosen incident (notes)",
}
const PERIODS: { id: PeriodId; name: string }[] = [
  { id: "24h", name: "Last 24 hours" }, { id: "7d", name: "Last 7 days" }, { id: "30d", name: "Last 30 days" },
  { id: "this-month", name: "This month" }, { id: "last-month", name: "Last month" }, { id: "custom", name: "Custom range" },
]
const CLASSIFICATION_NAMES = ["Relay indicators corroborated", "Explained (benign)", "Terminal or reader fault", "Needs vendor review", "False alarm"]
// older data.ts names mapped to the approved names; any other value is shown as it is
const OLD_CLASSIFICATION_NAMES: Record<string, string> = { "Confirmed relay attempt": "Relay indicators corroborated", "Benign activity": "Explained (benign)", "Reader or terminal fault": "Terminal or reader fault" }
const classificationName = (value: string) => OLD_CLASSIFICATION_NAMES[value] || value

const formatDate = (date: Date) => date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const fileSafe = (text: string) => text.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")

// start and end of the chosen period, in ms, with a words label for the report
function periodRange(settings: Settings) {
  if (settings.periodId === "24h") return { startMs: SNAPSHOT_MS - 24 * HOUR_MS, endMs: SNAPSHOT_MS }
  if (settings.periodId === "7d") return { startMs: SNAPSHOT_MS - 168 * HOUR_MS, endMs: SNAPSHOT_MS }
  if (settings.periodId === "30d") return { startMs: SNAPSHOT_MS - 720 * HOUR_MS, endMs: SNAPSHOT_MS }
  if (settings.periodId === "this-month") return { startMs: new Date("2026-10-01T00:00:00").getTime(), endMs: SNAPSHOT_MS }
  if (settings.periodId === "last-month") return { startMs: new Date("2026-09-01T00:00:00").getTime(), endMs: new Date("2026-09-30T23:59:59").getTime() }
  return { startMs: new Date(settings.customStart + "T00:00:00").getTime(), endMs: new Date(settings.customEnd + "T23:59:59").getTime() }
}

// builds the whole report once; the preview, the HTML file, the CSV file and the history all use it
function buildReport(settings: Settings, incidents: Incident[]) {
  const reportType = REPORT_TYPES.find((item) => item.id === settings.typeId) as (typeof REPORT_TYPES)[number]
  const { startMs, endMs } = periodRange(settings)
  const periodLabel = `${formatDate(new Date(startMs))} to ${formatDate(new Date(Math.min(endMs, SNAPSHOT_MS)))}`
  const merchantLabel = settings.merchantName === ALL ? "All merchants" : settings.merchantName

  const matching = incidents.filter((item) => {
    const timeMs = new Date(item.ts).getTime()
    if (!inScope(item.customer, settings.merchantName) || !settings.terminalIds.includes(item.terminal)) return false
    if (timeMs < startMs || timeMs > endMs) return false
    if (settings.statusFilter === "open" && item.status === "Resolved") return false
    if (settings.statusFilter === "resolved" && item.status !== "Resolved") return false
    if (settings.verdictFilter !== "all" && item.verdict !== settings.verdictFilter) return false
    if (settings.typeId === "incident" && settings.incidentId !== "all" && item.id !== settings.incidentId) return false
    return true
  })
  const terminals = readers.filter((item) => inScope(item.customer, settings.merchantName) && settings.terminalIds.includes(item.id))
  const notReportingCount = terminals.filter((item) => reportingOf(item) === "Not reporting").length
  const resolvedCount = matching.filter((item) => item.status === "Resolved").length
  const relayIncidents = matching.filter((item) => item.verdict === "Suspected relay")
  const pinIncidents = matching.filter((item) => item.verdict === "Verify PIN")

  let summary = ""
  if (settings.typeId === "terminal") {
    summary = `${notReportingCount} of ${terminals.length} terminals of ${merchantLabel} are not reporting at the snapshot (${SNAPSHOT_LABEL}). Only the latest state is shown: history over time needs stored data.`
  } else if (matching.length === 0) {
    summary = `No sample incidents in this period for ${merchantLabel}.`
  } else {
    summary = `For ${merchantLabel} from ${periodLabel}, Proxima flagged ${matching.length} taps: ${relayIncidents.length} Suspected relay and ${pinIncidents.length} Verify PIN. ${resolvedCount} are resolved and ${matching.length - resolvedCount} are still open. Flagged taps were asked for chip and PIN. A flag is a signal, not proof.`
  }

  const eventRows = (list: Incident[]): Cell[][] => [["Incident", "Time", "Terminal", "Status"], ...list.map((item) => [item.id, fmtTime(item.ts), item.terminal, item.status])]
  const sections: Section[] = []
  const wanted = (includeId: string) => reportType.includeIds.includes(includeId) && settings.includes.includes(includeId)
  if (wanted("relay")) sections.push({ heading: "Suspected relay events", rows: eventRows(relayIncidents) })
  if (wanted("pin")) sections.push({ heading: "Verify PIN events", rows: eventRows(pinIncidents) })
  if (wanted("list")) sections.push({ heading: "Incident list with status", rows: [["Incident", "Time", "Terminal", "Verdict", "Status"], ...matching.map((item) => [item.id, fmtTime(item.ts), item.terminal, item.verdict, item.status])] })
  if (wanted("classification")) {
    const resolvedIncidents = matching.filter((item) => item.status === "Resolved")
    sections.push({ heading: "Classification of resolved incidents", rows: [["Classification", "Incidents"], ...CLASSIFICATION_NAMES.map((name) => [name, resolvedIncidents.filter((item) => classificationName(item.classification || "") === name).length])] })
  }
  if (wanted("reporting")) sections.push({ heading: "Terminal reporting state", rows: [["Terminal", "Merchant", "State"], ...terminals.map((item) => [item.id, item.customer, reportingOf(item)])] })
  if (wanted("history")) {
    const noteRows: Cell[][] = matching.flatMap((item) => item.notes.map((note) => [item.id, note.at, note.text]))
    sections.push({ heading: "Event history of the chosen incident", rows: [["Incident", "When", "Note"], ...(noteRows.length ? noteRows : [["", "", "No notes written yet"]])] })
  }
  return { typeName: reportType.name, merchantLabel, periodLabel, summary, sections, showSummary: wanted("summary"), isEmpty: matching.length === 0 && settings.typeId !== "terminal", incidentCount: matching.length, terminalCount: terminals.length }
}

type Report = ReturnType<typeof buildReport>

function fileNameOf(report: Report, extension: string) {
  return `SAMPLE_${fileSafe(report.typeName)}_${fileSafe(report.merchantLabel)}_${fileSafe(report.periodLabel)}.${extension}`
}

function downloadReport(settings: Settings, format: string, incidents: Incident[]) {
  const report = buildReport(settings, incidents)
  if (format === "CSV") {
    const csvRows: Cell[][] = [[WATERMARK], [report.typeName], ["Merchant", report.merchantLabel], ["Period", report.periodLabel], ["Generated at", SNAPSHOT_LABEL]]
    if (report.showSummary) csvRows.push([report.summary])
    report.sections.forEach((section) => csvRows.push([], [section.heading], ...section.rows))
    downloadFile(fileNameOf(report, "csv"), toCsv(csvRows))
    return
  }
  const sectionsHtml = report.sections.map((section) => {
    const rowsHtml = section.rows.map((row, index) => "<tr>" + row.map((cell) => `<${index === 0 ? "th" : "td"}>${escapeHtml(String(cell))}</${index === 0 ? "th" : "td"}>`).join("") + "</tr>").join("")
    return `<h2>${escapeHtml(section.heading)}</h2><table border="1" cellpadding="6" style="border-collapse:collapse">${rowsHtml}</table>`
  }).join("")
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(report.typeName)} (sample)</title></head><body style="font-family:sans-serif;max-width:800px;margin:24px auto"><p><b>${WATERMARK}</b></p><h1>${escapeHtml(report.typeName)}</h1><p>Merchant: ${escapeHtml(report.merchantLabel)}<br>Period: ${report.periodLabel}<br>Generated at: ${SNAPSHOT_LABEL}</p>${report.showSummary ? `<p>${escapeHtml(report.summary)}</p>` : ""}${sectionsHtml}</body></html>`
  downloadFile(fileNameOf(report, "html"), html, "text/html")
}

export function ReportsFlow({ incidents }: { incidents: Incident[] }) {
  const app = useApp()
  const isMerchantUser = app.role === "client"
  const startMerchant = isMerchantUser ? app.scope : ALL
  const idsOfMerchant = (merchantName: string) => readers.filter((item) => inScope(item.customer, merchantName)).map((item) => item.id)

  const [typeId, setTypeId] = useState<TypeId>("executive")
  const [merchantName, setMerchantName] = useState(startMerchant)
  const [terminalIds, setTerminalIds] = useState(idsOfMerchant(startMerchant))
  const [periodId, setPeriodId] = useState<PeriodId>(isMerchantUser ? "this-month" : "7d")
  const [customStart, setCustomStart] = useState("2026-10-15")
  const [customEnd, setCustomEnd] = useState("2026-10-18")
  const [includes, setIncludes] = useState(Object.keys(INCLUDE_NAMES))
  const [statusFilter, setStatusFilter] = useState("all")
  const [verdictFilter, setVerdictFilter] = useState("all")
  const [incidentId, setIncidentId] = useState("all")
  const [format, setFormat] = useState("HTML")
  const [nextId, setNextId] = useState(3)

  const firstSettings: Settings = { typeId: "executive", merchantName: ALL, terminalIds: idsOfMerchant(ALL), periodId: "7d", customStart: "", customEnd: "", includes: Object.keys(INCLUDE_NAMES), statusFilter: "all", verdictFilter: "all", incidentId: "all" }
  const [history, setHistory] = useState<HistoryEntry[]>([
    { id: 1, name: "SAMPLE_Executive-security-summary_All-merchants_last-7-days", typeName: "Executive security summary", merchantLabel: "All merchants", periodLabel: "11 Oct 2026 to 18 Oct 2026", format: "HTML", generatedAt: "17 Oct 2026, 09:00", sample: true, settings: firstSettings },
    { id: 2, name: "SAMPLE_Terminal-health_Sample-Retail-Co", typeName: "Terminal health", merchantLabel: "Sample Retail Co.", periodLabel: "17 Oct 2026 to 18 Oct 2026", format: "CSV", generatedAt: "16 Oct 2026, 09:00", sample: true, settings: { ...firstSettings, typeId: "terminal", merchantName: "Sample Retail Co.", terminalIds: idsOfMerchant("Sample Retail Co."), periodId: "24h", includes: ["summary", "reporting"] } },
  ])

  const settings: Settings = { typeId, merchantName, terminalIds, periodId, customStart, customEnd, includes, statusFilter, verdictFilter, incidentId }
  const reportType = REPORT_TYPES.find((item) => item.id === typeId) as (typeof REPORT_TYPES)[number]
  const report = buildReport(settings, incidents)
  const scopeTerminals = readers.filter((item) => inScope(item.customer, merchantName))
  const scopeIncidents = incidents.filter((item) => inScope(item.customer, merchantName))

  function chooseMerchant(newMerchantName: string) {
    setMerchantName(newMerchantName)
    setTerminalIds(idsOfMerchant(newMerchantName))
    setIncidentId("all")
  }
  function toggleInList(list: string[], value: string) {
    return list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
  }
  function generateReport() {
    const entry: HistoryEntry = { id: nextId, name: fileNameOf(report, format.toLowerCase()).replace(/\.[a-z]+$/, ""), typeName: report.typeName, merchantLabel: report.merchantLabel, periodLabel: report.periodLabel, format, generatedAt: SNAPSHOT_LABEL, sample: false, settings }
    setHistory([entry, ...history])
    setNextId(nextId + 1)
    app.toast("Report generated. Find it under Generated reports.")
  }

  return (
    <div className="future-page">
      <PageHeader title="Reports" source="sample" />

      <div className="report-layout">
        <section className="panel panel-pad report-config" aria-label="Report settings">
          <fieldset className="report-group"><legend>1. Report type</legend>
            {REPORT_TYPES.map((item) => (
              <label key={item.id} className={`report-type-card ${item.id === typeId ? "on" : ""}`}>
                <input type="radio" name="report-type" checked={item.id === typeId} onChange={() => setTypeId(item.id)} />
                <b>{item.name}</b><span>{item.about}</span>
              </label>
            ))}
          </fieldset>

          <fieldset className="report-group"><legend>2. Scope</legend>
            <label className="field"><span>Merchant</span>
              <select value={merchantName} disabled={isMerchantUser} onChange={(event) => chooseMerchant(event.target.value)}>
                {!isMerchantUser && <option value={ALL}>All merchants</option>}
                {(isMerchantUser ? [app.scope] : customerNames).map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <div className="report-checks" role="group" aria-label="Terminals">
              {scopeTerminals.map((item) => (
                <label key={item.id} className="report-check">
                  <input type="checkbox" checked={terminalIds.includes(item.id)} onChange={() => setTerminalIds(toggleInList(terminalIds, item.id))} />
                  {item.id} <span className="fine">{item.site}</span>
                </label>
              ))}
            </div>
            {typeId === "incident" && (
              <label className="field"><span>Incident</span>
                <select value={incidentId} onChange={(event) => setIncidentId(event.target.value)}>
                  <option value="all">All incidents in scope</option>
                  {scopeIncidents.map((item) => <option key={item.id} value={item.id}>{item.id}: {item.verdict} at {item.terminal}</option>)}
                </select>
              </label>
            )}
          </fieldset>

          <fieldset className="report-group"><legend>3. Period</legend>
            <label className="field"><span>Period</span>
              <select value={periodId} onChange={(event) => setPeriodId(event.target.value as PeriodId)}>
                {PERIODS.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            {periodId === "custom" && (
              <div className="report-two">
                <label className="field"><span>From</span><input type="date" value={customStart} onChange={(event) => setCustomStart(event.target.value)} /></label>
                <label className="field"><span>To</span><input type="date" value={customEnd} onChange={(event) => setCustomEnd(event.target.value)} /></label>
              </div>
            )}
            <span className="fine">Shown as: {report.periodLabel}</span>
          </fieldset>

          <fieldset className="report-group"><legend>4. Include</legend>
            {reportType.includeIds.map((includeId) => (
              <label key={includeId} className="report-check">
                <input type="checkbox" checked={includes.includes(includeId)} onChange={() => setIncludes(toggleInList(includes, includeId))} />
                {INCLUDE_NAMES[includeId]}
              </label>
            ))}
          </fieldset>

          <fieldset className="report-group"><legend>5. Filters</legend>
            <div className="report-two">
              <label className="field"><span>Status</span>
                <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                  <option value="all">All</option><option value="open">Open</option><option value="resolved">Resolved</option>
                </select>
              </label>
              <label className="field"><span>Verdict</span>
                <select value={verdictFilter} onChange={(event) => setVerdictFilter(event.target.value)}>
                  <option value="all">All</option><option value="Suspected relay">Suspected relay</option><option value="Verify PIN">Verify PIN</option>
                </select>
              </label>
            </div>
          </fieldset>
        </section>

        <section className="report-sticky" aria-label="Report preview">
          <div className="report-rings">
            <Ring value={report.incidentCount} total={Math.max(report.incidentCount, 1)} tone="violet" size={92} label={`${report.incidentCount} incidents in this report`}><b className="kpi-value"><Count value={report.incidentCount} /></b></Ring>
            <span className="ring-caption">Incidents in this report</span>
            <Ring value={report.terminalCount} total={Math.max(readers.length, 1)} tone="teal" size={92} label={`${report.terminalCount} of ${readers.length} sample terminals in scope`}><b className="kpi-value"><Count value={report.terminalCount} /></b></Ring>
            <span className="ring-caption">Terminals in scope</span>
          </div>
          <div className="report-doc">
            <div className="report-watermark">{WATERMARK}</div>
            <h3>{report.typeName}</h3>
            <div className="report-meta">Merchant: {report.merchantLabel}<br />Period: {report.periodLabel}<br />Generated at: {SNAPSHOT_LABEL}</div>
            {report.showSummary && <p>{report.summary}</p>}
            {report.isEmpty && <div className="report-empty">No sample incidents in this period.</div>}
            {report.sections.map((section) => (
              <div key={section.heading}>
                <h4>{section.heading}</h4>
                <div className="table-wrap"><table><tbody>
                  {section.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => rowIndex === 0 ? <th scope="col" key={cellIndex}>{cell}</th> : <td key={cellIndex}>{cell}</td>)}</tr>)}
                </tbody></table></div>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="panel panel-pad report-generate">
        <h2>Generate</h2>
        <div className="report-history-actions" style={{ marginTop: 10 }}>
          <label className="field"><span>Format</span>
            <select value={format} onChange={(event) => setFormat(event.target.value)}><option>HTML</option><option>CSV</option></select>
          </label>
          <Button primary icon="download" onClick={generateReport}>Generate report</Button>
          <Button disabled reason="Scheduled reports need a backend scheduler and an email provider. Not built.">Schedule</Button>
        </div>
      </section>

      <section className="panel panel-pad">
        <h2>Generated reports</h2>
        {history.length === 0 ? <EmptyState icon="reports" title="No reports yet" text="Generate one above." /> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Merchant</th><th scope="col">Period</th><th scope="col">Format</th><th scope="col">Generated at</th><th scope="col">Status</th><th scope="col">File</th></tr></thead>
              <tbody>
                {history.map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.name} {entry.sample && <SampleTag />}</td><td>{entry.typeName}</td><td>{entry.merchantLabel}</td><td>{entry.periodLabel}</td><td>{entry.format}</td><td>{entry.generatedAt}</td>
                    <td><Badge tone="green">Ready</Badge></td>
                    <td><Button small icon="download" title={entry.sample ? "Sample entry: made again from the current data" : "Download"} onClick={() => downloadReport(entry.settings, entry.format, incidents)}>Download</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

    </div>
  )
}
