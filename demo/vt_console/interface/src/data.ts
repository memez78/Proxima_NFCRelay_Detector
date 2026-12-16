export type Verdict = "Genuine" | "Suspected relay" | "Verify PIN"
export type Status = "New" | "Investigating" | "Resolved"
export type Role = "msp" | "client"
export type Period = "24h" | "7d" | "30d"

export const CLIENT_ORG = "Sample Retail Co."
export const ALL = "All merchants"
// The sample data is one fixed moment, so nothing on the sample pages looks like live activity.
export const SNAPSHOT = "2026-10-18T14:35:00"
export const SNAPSHOT_LABEL = "18 Oct 2026, 14:35"
const SNAP = new Date(SNAPSHOT).getTime()

export interface Reader {
  id: string; customer: string; site: string
  connectivity: "Online" | "Offline"
  reader: "Available" | "Unknown"
  agent: "Healthy" | "Degraded" | "Unknown"
  lastSec: number // seconds between last report and the sample time
}
export interface Incident {
  id: string; ts: string; customer: string; site: string; terminal: string
  type: string; verdict: Exclude<Verdict, "Genuine">; status: Status
  classification?: string
  // what was measured, in the same terms as the real detector: median PPSE answer time of the baseline and of the decision window
  baselineMs: number; windowMs: number; jumpZ?: number
  checks: [string, boolean][]; notes: { at: string; text: string }[]
  assignee?: string
  escalated?: boolean // the merchant asked the MSP to review
  notified?: boolean // the MSP has contacted the merchant
}
// The checks and one gate of the hybrid detector, named exactly as in the live demo.
export const CHECK_NAMES = ["Pair-level random forest model", "Window-level random forest model", "Standard-deviation rule", "Per-card regression-residual"] as const
export const GATE_NAME = "Baseline jump (safety step)"
export const checksOf = (fired: string[], gate = false): [string, boolean][] => [...CHECK_NAMES.map((name) => [name, fired.includes(name)] as [string, boolean]), [GATE_NAME, gate]]

// Demo MSP analysts (personas, not real accounts).
export const ANALYSTS = ["Mariam Shaaban", "Yusuf Kamal", "Lina Farouk"]

// One internally consistent sample estate: 3 merchants, 7 sites, 12 terminals.
export const readers: Reader[] = [
  { id: "POS-001", customer: CLIENT_ORG, site: "Main Store", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 18 },
  { id: "POS-002", customer: CLIENT_ORG, site: "Main Store", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 31 },
  { id: "POS-003", customer: CLIENT_ORG, site: "North Branch", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 12 },
  { id: "POS-004", customer: CLIENT_ORG, site: "North Branch", connectivity: "Offline", reader: "Unknown", agent: "Unknown", lastSec: 2520 },
  { id: "POS-005", customer: CLIENT_ORG, site: "Mall Kiosk", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 9 },
  { id: "POS-006", customer: CLIENT_ORG, site: "Mall Kiosk", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 22 },
  { id: "POS-007", customer: "Sample Hotels Co.", site: "Hotel Lobby", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 9 },
  { id: "POS-008", customer: "Sample Hotels Co.", site: "Hotel Lobby", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 27 },
  { id: "POS-009", customer: "Sample Hotels Co.", site: "Hotel Spa", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 40 },
  { id: "POS-010", customer: "Sample Pharmacy Co.", site: "Central Store", connectivity: "Online", reader: "Available", agent: "Degraded", lastSec: 12 },
  { id: "POS-011", customer: "Sample Pharmacy Co.", site: "Central Store", connectivity: "Online", reader: "Available", agent: "Healthy", lastSec: 15 },
  { id: "POS-012", customer: "Sample Pharmacy Co.", site: "East Store", connectivity: "Offline", reader: "Unknown", agent: "Unknown", lastSec: 7200 },
]
// The two terminal status fields. Lifecycle is where the terminal is in its life; reporting is whether it is sending heartbeats now.
// In the sample every terminal is Active. The reporting state would come from the Proxima SDK heartbeat (designed, not built).
export const lifecycleOf = (_terminal: Reader) => "Active"
export const reportingOf = (terminal: Reader) => terminal.connectivity === "Offline" ? "Not reporting" : terminal.agent === "Degraded" ? "Reporting, measuring poorly" : "Reporting"
export const customerNames = [CLIENT_ORG, "Sample Hotels Co.", "Sample Pharmacy Co."]

// Incidents are taps the detector flagged (SUSPECTED RELAY or VERIFY PIN). GENUINE and TIMING CHECK PASSED taps are not incidents; a failed reading is a retry, not an incident.
export const initialIncidents: Incident[] = [
  { id: "INC-1042", ts: "2026-10-18T14:32:08", customer: CLIENT_ORG, site: "Main Store", terminal: "POS-001", type: "Relay-like timing", verdict: "Suspected relay", status: "New", baselineMs: 46.8, windowMs: 53.9, checks: checksOf(["Window-level random forest model", "Standard-deviation rule"]), notes: [] },
  { id: "INC-1039", ts: "2026-10-18T13:58:17", customer: "Sample Pharmacy Co.", site: "Central Store", terminal: "POS-010", type: "Unstable baseline", verdict: "Verify PIN", status: "Investigating", baselineMs: 47.2, windowMs: 47.9, jumpZ: 4.6, checks: checksOf([], true), assignee: "Yusuf Kamal", notes: [{ at: "18 Oct 14:05", text: "Yusuf Kamal: The Proxima component on POS-010 is degraded; checking whether the baseline jump is a reader fault." }] },
  { id: "INC-1034", ts: "2026-10-18T11:07:41", customer: CLIENT_ORG, site: "North Branch", terminal: "POS-003", type: "Relay-like timing", verdict: "Suspected relay", status: "Investigating", baselineMs: 47.0, windowMs: 49.4, checks: checksOf(["Window-level random forest model"]), assignee: "Mariam Shaaban", notes: [] },
  { id: "INC-1028", ts: "2026-10-17T19:43:02", customer: "Sample Hotels Co.", site: "Hotel Lobby", terminal: "POS-007", type: "Unstable baseline", verdict: "Verify PIN", status: "Resolved", classification: "Explained (benign)", baselineMs: 46.5, windowMs: 46.9, jumpZ: 3.6, checks: checksOf([], true), assignee: "Lina Farouk", notes: [{ at: "17 Oct 20:10", text: "Lina Farouk: resolved as \"Explained (benign)\". Baseline settled after a reader restart." }] },
  { id: "INC-1021", ts: "2026-10-17T10:12:55", customer: "Sample Pharmacy Co.", site: "East Store", terminal: "POS-012", type: "Unstable baseline", verdict: "Verify PIN", status: "New", baselineMs: 48.1, windowMs: 48.6, jumpZ: 3.4, checks: checksOf([], true), notes: [] },
  // four resolved sample incidents, one for each decision, so the report's decision summary has something to count
  { id: "INC-1015", ts: "2026-10-16T16:20:11", customer: CLIENT_ORG, site: "Mall Kiosk", terminal: "POS-005", type: "Relay-like timing", verdict: "Suspected relay", status: "Resolved", classification: "Relay indicators corroborated", baselineMs: 46.9, windowMs: 52.6, checks: checksOf(["Window-level random forest model", "Standard-deviation rule"]), assignee: "Yusuf Kamal", escalated: true, notified: true, notes: [{ at: "16 Oct 16:48", text: "Yusuf Kamal: resolved as \"Relay indicators corroborated\". Sample: a relay set up in the testbed to show this step; the card holder finished with chip and PIN and the merchant was told." }] },
  { id: "INC-1011", ts: "2026-10-16T09:41:30", customer: "Sample Pharmacy Co.", site: "Central Store", terminal: "POS-010", type: "Unstable baseline", verdict: "Verify PIN", status: "Resolved", classification: "Terminal or reader fault", baselineMs: 47.4, windowMs: 48.2, jumpZ: 4.1, checks: checksOf([], true), assignee: "Lina Farouk", notes: [{ at: "16 Oct 10:30", text: "Lina Farouk: resolved as \"Terminal or reader fault\". The Proxima component on POS-010 was degraded; the reader was reseated." }] },
  { id: "INC-1007", ts: "2026-10-15T18:05:44", customer: "Sample Hotels Co.", site: "Hotel Spa", terminal: "POS-009", type: "Relay-like timing", verdict: "Suspected relay", status: "Resolved", classification: "Needs vendor review", baselineMs: 46.6, windowMs: 48.8, checks: checksOf(["Pair-level random forest model"]), assignee: "Lina Farouk", notes: [{ at: "15 Oct 18:40", text: "Lina Farouk: resolved as \"Needs vendor review\". Timing rose on this terminal only; the terminal vendor was asked for its logs." }] },
  { id: "INC-1003", ts: "2026-10-15T11:22:09", customer: CLIENT_ORG, site: "Main Store", terminal: "POS-002", type: "Unstable baseline", verdict: "Verify PIN", status: "Resolved", classification: "Explained (benign)", baselineMs: 46.7, windowMs: 47.1, jumpZ: 3.2, checks: checksOf([], true), assignee: "Yusuf Kamal", notes: [{ at: "15 Oct 11:35", text: "Yusuf Kamal: resolved as \"Explained (benign)\". The card moved during the tap; the card holder tapped again." }] },
]

// Priority has a stated rule, so it is not a made-up severity: 1 = Suspected relay, 2 = Verify PIN.
// Within one priority, the order is repeats at the same terminal, then time since the last update.
export const PRIORITY_RULE = "Priority 1 is a Suspected relay and priority 2 is Verify PIN. Within a priority: more repeats at the same terminal first, then the oldest update first."
export const priorityOf = (incident: Incident): 1 | 2 => (incident.verdict === "Suspected relay" ? 1 : 2)

export const inScope = (customer: string, scope: string) => scope === ALL || customer === scope

const pad = (n: number) => String(n).padStart(2, "0")
export const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
export const fmtTime = (ts: string) => {
  const d = new Date(ts)
  return `${d.getDate()} ${d.toLocaleString("en", { month: "short" })} ${d.getFullYear()} · ${clock(d)}`
}
// the time of a terminal's last report, as a fixed clock time of the sample (never "x min ago", which would look live)
export const lastReport = (r: Reader) => { const d = new Date(SNAP - r.lastSec * 1000); return `${d.getDate()} ${d.toLocaleString("en", { month: "short" })} · ${clock(d)}` }
// A timestamp just after the sample time, used for incidents sent from the simulation during this session.
export const sessionIso = (offsetSec: number) => { const d = new Date(SNAP + offsetSec * 1000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${clock(d)}:${pad(d.getSeconds())}` }

// Flagged taps are counted from the incident list, so charts, cards and tables always agree.
// There are no genuine-tap counts: they would be invented numbers (and a privacy question), so none are shown.
export interface SeriesData { labels: string[]; s: number[]; i: number[]; range: [number, number]; unit: "hour" | "day" }
export function series(scope: string, period: Period, incidents: Incident[]): SeriesData {
  const flagged = incidents.filter((x) => inScope(x.customer, scope))
  const count = (from: number, to: number, v: Incident["verdict"]) => flagged.filter((x) => x.verdict === v && new Date(x.ts).getTime() >= from && new Date(x.ts).getTime() < to).length
  const endOfSnapDay = new Date("2026-10-19T00:00:00").getTime()
  if (period === "24h") {
    const startHour = new Date("2026-10-17T15:00:00").getTime() // the 24 hours ending at the sample hour
    const buckets = Array.from({ length: 24 }, (_, k) => startHour + k * 3600000)
    return {
      labels: buckets.map((b) => `${pad(new Date(b).getHours())}:00`),
      s: buckets.map((b) => count(b, b + 3600000, "Suspected relay")), i: buckets.map((b) => count(b, b + 3600000, "Verify PIN")),
      range: [startHour, startHour + 24 * 3600000], unit: "hour",
    }
  }
  const n = period === "7d" ? 7 : 30
  const days = Array.from({ length: n }, (_, k) => endOfSnapDay - (n - k) * 86400000)
  return {
    labels: days.map((d) => { const x = new Date(d); return `${x.getDate()} ${x.toLocaleString("en", { month: "short" })}` }),
    s: days.map((d) => count(d, d + 86400000, "Suspected relay")), i: days.map((d) => count(d, d + 86400000, "Verify PIN")),
    range: [days[0], endOfSnapDay], unit: "day",
  }
}

export function downloadFile(name: string, text: string, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement("a")
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 500)
}
export const toCsv = (rows: (string | number)[][]) =>
  rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n")

/* ------------------------------------------------------------------ roadmap
   Every feature that is planned or only partly built, in one place, so the work can be picked up later.
   The development view (Hide unfinished off) shows these on the Roadmap page and on the pages where they would live. */
export type RoadmapItem = {
  id: string; area: "Monitoring" | "Terminal" | "Detection" | "Policies" | "Administration" | "Integrations"
  name: string; status: "planned" | "progress" | "dropped"
  purpose: string; why: string; user: string; todo: string; depends: string; notes?: string; page?: string
}
export const ROADMAP: RoadmapItem[] = [
  { id: "reporter", area: "Terminal", name: "Authenticated reporter", status: "planned",
    purpose: "Send each tap's verdict and timing summary from a payment terminal to Proxima.",
    why: "Without it the console cannot show real terminals, so every Monitoring page stays sample data.",
    user: "Runs on the terminal; feeds every Monitoring page.",
    todo: "A device identity for each terminal, a secure upload channel, and a server endpoint that stores results per merchant.",
    depends: "Access to the terminal from its vendor.",
    notes: "Sends relay alerts only: incident number, terminal, time rounded to the minute, which check fired, the action taken, detector version and device health. Never a card number, amount or payment reference." },
  { id: "agent", area: "Terminal", name: "Proxima SDK inside the payment app", status: "planned",
    purpose: "A code library (an .aar file) inside the vendor-approved payment app that makes the verdict on the terminal, reports terminal health and can run diagnostics.",
    why: "A verdict is only worth trusting if the terminal is online and measuring properly. A separate Android app usually cannot see the NFC timing, so the library has to sit inside the payment app.",
    user: "MSP analysts (health); site staff (diagnostics).",
    todo: "The SDK, a health heartbeat over HTTPS, the Request diagnostics and Update SDK actions, and the SDK version on the terminal page.",
    depends: "Vendor permission for NFC timing on the terminal (not verified for any vendor); Authenticated reporter; Signed model releases for updates.",
    notes: "Timing on a phone or terminal is a different measurement from the laptop and PN532 used for training, so it needs its own validation per terminal model.", page: "terminal" },
  { id: "transactions", area: "Monitoring", name: "Payment transactions in the console", status: "dropped",
    purpose: "Show each shop's card payments, with their verdicts, in the MSP console.",
    why: "Decided against on 2026-11-05. The MSP does not need payments to do its job: the verdict is made on the terminal before anything reaches a console. Payment records about cardholders would make VirtuThinko hold bank customers' data, which brings in Bahrain's data protection law (PDPL), the CBB Law's rules on confidential customer information and, for card data, PCI DSS.",
    user: "Nobody. The shop already sees its own sales in the acquirer's merchant portal.",
    todo: "Nothing to build. The console shows relay alerts with a Proxima incident number instead; the shop matches an alert to a sale in the acquirer's portal.",
    depends: "Would need the acquirer's agreement, a processor contract under the PDPL and legal advice, if ever reconsidered.",
    notes: "Even alerts (terminal plus time) could be linked to a payment by the acquirer, so they are still treated as personal data: a processor contract is needed for them too." },
  { id: "reports", area: "Monitoring", name: "Scheduled reports", status: "planned",
    purpose: "Send each merchant a regular summary of verdicts, incidents and terminal health.",
    why: "Merchants ask what happened over a month, not tap by tap. Today the only report is the CSV export on the Incidents and Terminals pages, which saves what is on screen.",
    user: "MSP, sent to merchant administrators.",
    todo: "Three templates (security activity, terminal health, merchant service summary), a scheduler, email delivery and a history of sent reports.",
    depends: "A stored incident history, terminal health history, Merchant isolation.",
    notes: "The terminal health report needs health over time; the sample only has each terminal's latest status.", page: "reports" },
  { id: "merchants", area: "Monitoring", name: "Merchant onboarding", status: "planned",
    purpose: "Add a merchant, its sites and its terminals from the console.",
    why: "The three sample merchants are fixed in the code.",
    user: "MSP administrators.",
    todo: "Forms for merchants and sites, terminal enrolment, and inviting the merchant's users.",
    depends: "Merchant isolation; Users and access." },
  { id: "model-release", area: "Detection", name: "Signed model releases", status: "planned",
    purpose: "Ship a new model version to terminals, and let each terminal check that it really came from the MSP.",
    why: "Today the model files are checked against hashes stored next to them. That catches a changed file, but not a forged release.",
    user: "MSP administrators.",
    todo: "Version numbers, a signing key and service, a signature check on the terminal, and release notes with the measured results.",
    depends: "Authenticated reporter, or another way to deliver files to terminals.",
    notes: "A new model needs a new, untouched test set before release (project rule).", page: "models" },
  { id: "model-scope", area: "Detection", name: "Model assignment", status: "planned",
    purpose: "Choose which model version runs at which merchant or group of terminals.",
    why: "Lets a new version run at one site before it reaches all sites.",
    user: "MSP administrators.",
    todo: "Merchant and terminal groups, an assignment screen, and a record of which version produced each verdict.",
    depends: "Signed model releases; Merchant isolation.", page: "models" },
  { id: "model-rollback", area: "Detection", name: "Rollback", status: "planned",
    purpose: "Go back to an earlier approved model version when a new one causes problems.",
    why: "A bad release should be undone quickly, with a record of who did it and why.",
    user: "MSP administrators.",
    todo: "Keep earlier signed versions, a rollback action with confirmation, and an audit entry.",
    depends: "Signed model releases; Audit log stored on the server.", page: "models" },
  { id: "users", area: "Administration", name: "Users and access", status: "progress",
    purpose: "Real accounts with roles for MSP and merchant users.",
    why: "Each person must see only what their role allows, and every change must be traceable.",
    user: "MSP and merchant administrators.",
    todo: "Done: sign-in with hashed passwords, lockout after 5 wrong tries, four roles checked by the server, users and organizations in Settings, password change, security log. Still to do: two-step sign-in (MFA), password reset by email, single sign-on, sign-in over HTTPS when the console is on a network, and a security test by someone else.",
    depends: "An identity service for MFA and single sign-on.", page: "settings" },
  { id: "isolation", area: "Administration", name: "Merchant isolation", status: "planned",
    purpose: "Make sure each merchant only ever sees its own sites, terminals and incidents.",
    why: "Needed before more than one real merchant uses the console. Today the merchant view is a filter on shared sample data.",
    user: "Everyone.",
    todo: "Separate each merchant's data in the server and the database, and check it on every request.",
    depends: "Users and access." },
  { id: "audit", area: "Administration", name: "Audit log", status: "progress",
    purpose: "A record of who did what in the console.",
    why: "Investigations and changes to settings must be traceable.",
    user: "MSP administrators.",
    todo: "Done: actions in this browser tab are recorded and can be exported. Still to do: store the log on the server, protect it from editing, and keep it per merchant.",
    depends: "Users and access.", page: "audit" },
  { id: "alerts", area: "Integrations", name: "Alert routing", status: "planned",
    purpose: "Send new incidents to email or a webhook.",
    why: "Analysts should not have to keep the console open to notice a suspected relay.",
    user: "MSP analysts.",
    todo: "A notification service, routing rules per merchant, and a test-message button.",
    depends: "A stored incident history.", page: "integrations" },
  { id: "psa", area: "Integrations", name: "Service-desk tickets (PSA)", status: "planned",
    purpose: "Open a ticket in the MSP's service desk for each incident.",
    why: "Managed service providers (MSPs) track merchant work in their service desk, not in a separate console.",
    user: "MSP analysts.",
    todo: "Connectors for common service-desk tools, sign-in to them (OAuth), and status kept in step both ways.",
    depends: "Alert routing.", page: "integrations" },
]
export const roadmapItem = (id: string) => ROADMAP.find((r) => r.id === id) as RoadmapItem
