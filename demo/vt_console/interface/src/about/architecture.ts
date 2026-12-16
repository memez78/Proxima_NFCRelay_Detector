// The architecture shown on the About page. Every statement is either read from the project's own files or from the
// research notes of 16 Nov 2026 (AFS, Android and model-packaging sources).
// The status keys keep their old names so the styles stay the same; what they mean now:
//   exists = built and tested in this project, partly = a working demo (sample data where a page says so),
//   designed = a real-world input used as is, vendor = outside this project, needs a partner.

export type ArchStatus = "exists" | "partly" | "designed" | "vendor"
export type ArchLane = "shop" | "build" | "platform" | "people"

export interface ArchNode {
  id: string
  lane: ArchLane
  title: string
  short: string
  status: ArchStatus
  purpose: string
  how: string
  dataIn: string[]
  dataOut: string[]
  depends: string[]
  physical: string
  current: string
  remaining: string
}
export interface ArchEdge { from: string; to: string; label: string; main?: boolean }

export const STATUS_LABEL: Record<ArchStatus, string> = {
  exists: "Built and tested",
  partly: "Working demo (sample data where marked)",
  designed: "Real-world input, used as is",
  vendor: "Outside this project: needs a partner",
}
export const LANES: Record<ArchLane, string> = {
  shop: "At the shop",
  build: "Build and delivery",
  platform: "Proxima platform",
  people: "People and other systems",
}

export const NODES: ArchNode[] = [
  {
    id: "card", lane: "shop", title: "Contactless card", short: "Answers the reader", status: "designed",
    purpose: "The card or phone wallet that is tapped. Its answers are what Proxima times.",
    how: "On a tap the reader sends SELECT PPSE, then SELECT AID. The card answers each one. Proxima never needs the card number or the PIN.",
    dataIn: ["SELECT PPSE and SELECT AID commands"],
    dataOut: ["The card's answers (Proxima times them and does not read or keep card data)"],
    depends: ["Nothing of Proxima's. Cards answer at different speeds, which is why each card is compared with its own history."],
    physical: "Nothing to install.",
    current: "The lab uses six expired debit cards (card_1 to card_6), used with their owners' consent.",
    remaining: "Nothing. Cards from more banks and chips would be needed to test unseen chips.",
  },
  {
    id: "terminal", lane: "shop", title: "POS terminal and reader", short: "Takes the sale", status: "vendor",
    purpose: "The payment terminal with its contactless reader and payment app. It takes the sale and talks to the acquirer.",
    how: "The payment app drives the reader. The EMV kernel finishes a contactless payment in a few hundred milliseconds. Android documents about 1 KB exchanged within 300 ms for card emulation as an upper bound; EMVCo gives no timing figure on the page we read.",
    dataIn: ["The card's answers"],
    dataOut: ["The transaction to the acquirer (Proxima never sees it)"],
    depends: ["The terminal vendor and the acquirer", "AFS documents Android terminals, for example the PAX A920 (PAX press release). Other terminal types are unknown."],
    physical: "A dedicated Android terminal or a SoftPOS app. The terminal is the vendor's, not Proxima's.",
    current: "A real shop terminal is outside this project. In the lab an ESP32 and a PN532 reader, joined by USB to a laptop, take its place and run the same detector.",
    remaining: "Find out from AFS which terminal models are used and whether a third-party library may run inside the payment app.",
  },
  {
    id: "sdk", lane: "shop", title: "Reader-side software", short: "Times each answer", status: "exists",
    purpose: "Times each answer from the card and turns the times into features the detector can use.",
    how: "It sends repeated SELECT PPSE and SELECT AID pairs: 30 for the baseline and 10 to judge, about 5.4 s in total. For each pair it measures how long the card took. It then computes how far each judged pair is from the baseline median, z-values, spread and range, and the gap between the AID and PPSE answers.",
    dataIn: ["Answer times in milliseconds"],
    dataOut: ["A feature row: 6 values for the pair model and 15 for the window model, plus the gap values"],
    depends: ["Access to raw timing on the terminal's own reader path (kernel access to confirm with the vendor)", "A library (.aar) inside the payment app: an AAR is a zip with a manifest, classes and native code"],
    physical: "A signed library inside the vendor-approved payment app.",
    current: "Built and tested on the lab reader: reader firmware 04 and 06 and the collector. It times with the laptop clock, so USB and PN532 delay is inside every sample.",
    remaining: "Collect new timings on the terminal's own NFC path and retrain: timings learned on the lab path do not transfer to another reader. Port about 40 lines of feature code and prove it with test vectors.",
  },
  {
    id: "model", lane: "shop", title: "Detection logic and model", short: "Decides the verdict", status: "exists",
    purpose: "Decides the verdict: Genuine, Suspected relay, Verify PIN, or no decision when the card stops answering.",
    how: "Four checks vote: a pair-level random forest, a window-level random forest, a standard-deviation rule and a per-card regression-residual check. If any voting check fires, the verdict is Suspected relay. If the baseline jumped, it is Verify PIN. Otherwise it is Genuine, including a card with no history, where the per-card check simply cannot run.",
    dataIn: ["The feature row", "The per-card table of frozen parameters for six cards"],
    dataOut: ["The verdict, which checks fired, and the scores"],
    depends: [
      "Model files today: scikit-learn 1.8.0 random forests saved with joblib (pair model 150 trees, 223,164 nodes, 17.9 MB; window model 150 trees, 16,492 nodes, 1.4 MB)",
      "Joblib is not suitable on a terminal: loading a pickle can run code, it needs the same scikit-learn version and a Python runtime. The per-card check is plain arithmetic and needs no model file.",
      "Where it would run: on the terminal, after the tap, as advice. A server-side check adds network delay and sends timing-derived data off the device. At about 5.4 s it cannot hold up a payment that completes in a few hundred milliseconds.",
    ],
    physical: "Runs inside the library on the terminal. A model file is read from the app's private storage and its hash is checked before use.",
    current: "Runs in the lab on a laptop in Python, with 123 automated tests. The model files are hash-checked against the config (an integrity check, not a signature). See the live check below.",
    remaining: "Convert and package the model (ONNX or a plain tree format with a small walker, neither built), prove it gives the same answers as the joblib files, validate on the terminal, and use a new untouched test set before any claim.",
  },
  {
    id: "build", lane: "build", title: "Model build and release", short: "Train, package, sign", status: "exists",
    purpose: "Trains and validates the model offline, then packages and signs it for terminals.",
    how: "The notebook trains on the recorded lab sessions (272 sessions, 204,222 rows). Parameters are frozen and checked against a hash. Each final test set is used once. A release would add a converted model, a manifest with versions and hashes, and a signature.",
    dataIn: ["Recorded lab sessions"],
    dataOut: ["A model package and a manifest (designed)"],
    depends: [
      "scikit-learn lists RandomForestClassifier as convertible by skl2onnx. ONNX Runtime Mobile for Android: a prebuilt package is about 24 MB, a reduced build 4 to 7.5 MB. Conversion has not been tried here.",
      "A plain tree export (feature, threshold, left, right, value per tree) is our own idea, with no vendor source, and must be tested against the joblib output.",
      "A signing key kept safe by the MSP or its vendor",
    ],
    physical: "A build machine and a safely stored signing key.",
    current: "Training, freezing, hash checks and the one-time test rule exist.",
    remaining: "Export, a signed manifest, version numbers, and a way to go back to the previous model. A new model needs a new untouched test set.",
  },
  {
    id: "vendor", lane: "build", title: "Terminal platform and delivery (AFS)", short: "Gets software onto terminals", status: "vendor",
    purpose: "The company that runs the terminals and delivers apps to them. For Bahrain, the one we are evaluating is Arab Financial Services (AFS).",
    how: "Documented: AFS offers Android POS terminals, the PAX A920 across the GCC, AFS Pay on Google Play (Sept 2023) and Tap to Pay on iPhone. Not found publicly: how apps reach AFS terminals, any developer or SDK programme, which connections the terminals use, or any statement about relay attacks. AFS's own pages blocked our research tool, so some facts come from search summaries.",
    dataIn: ["The signed app or library and model package"],
    dataOut: ["The software on each terminal", "Terminal inventory (designed)"],
    depends: [
      "Questions only AFS can answer: which terminals and Android versions; how third-party apps or libraries are installed; whether an SDK or certification path exists and whether adding a library means re-certifying; whether the app can read APDU timing; terminal connectivity and delay; data rules for a pilot; a test environment.",
      "Proxima is not integrated with AFS. Nothing here has been agreed with AFS.",
    ],
    physical: "Whatever AFS uses to push apps to terminals. We do not know it.",
    current: "Research done from public sources only. There has been no contact and no agreement with AFS.",
    remaining: "Ask AFS the questions above before any design depends on them.",
  },
  {
    id: "comms", lane: "platform", title: "Terminal-to-platform link", short: "Sends verdicts home", status: "partly",
    purpose: "Carries the verdict records and the health signal from the terminal to the platform.",
    how: "The library sends a heartbeat and, after a flagged tap, an incident record over HTTPS. The terminal proves who it is with a device certificate. Records carry an ID so a retry cannot create a duplicate. If the network is down, they wait on the terminal.",
    dataIn: ["The verdict, checks fired, versions and device health"],
    dataOut: ["An incident record and a heartbeat"],
    depends: ["A network connection on the terminal (AFS terminal connectivity is unknown)", "A device identity for each terminal"],
    physical: "Outbound HTTPS from the terminal. A vendor terminal system could report inventory and versions, but the PAXSTORE documentation we read shows no online or offline field.",
    current: "The reader server and the console talk over local HTTP on the laptop, and the demo works end to end. The certificate-based link to a real terminal is a pilot step.",
    remaining: "The protocol, device certificates, an offline queue, and a privacy decision for timing-derived data. Never sent: card number, amount, payment reference, raw timing or APDU bytes.",
  },
  {
    id: "backend", lane: "platform", title: "Backend and APIs", short: "Receives and applies rules", status: "partly",
    purpose: "Receives records from terminals, checks them, stores them and starts the notifications.",
    how: "An ingestion API checks the device, drops duplicates and stores the record. A worker then applies the priority rule and sends alerts, tickets and events to the connected systems. A dead-letter list keeps what could not be delivered.",
    dataIn: ["Incident records and heartbeats"],
    dataOut: ["Stored incidents and health", "Messages to the connected systems"],
    depends: ["A database", "An identity provider for sign-in and roles (a design option, no product chosen)", "A queue for deliveries"],
    physical: "A small server setup in the MSP's cloud account. A modular application plus one worker is enough for a pilot.",
    current: "The console server on the laptop works: sign-in, four roles, users and organizations, demo logs, a reader proxy and alert email. It serves every console page.",
    remaining: "A production-grade backend with device certificates and a database, plus a security test by someone else.",
  },
  {
    id: "storage", lane: "platform", title: "Data storage", short: "Keeps the records", status: "partly",
    purpose: "Keeps incidents, terminal state, users and the audit log.",
    how: "One database holds everything. Every row carries the organization it belongs to, and row-level security stops one merchant from reading another's rows. The audit log is chained with hashes, so a change can be detected (tamper-evident, not tamper-proof).",
    dataIn: ["Records from the backend"],
    dataOut: ["Data for the console, merchant portal and reports"],
    depends: ["PostgreSQL is the design choice. Row-level security needs to be switched on in a way that also covers the table owner."],
    physical: "A managed database and storage for generated reports.",
    current: "Works for the lab: users and organizations are JSON files in a private folder outside the project, and the demo taps are daily CSV files.",
    remaining: "The database, tenant separation, backups, and a retention rule decided with legal advice.",
  },
  {
    id: "monitoring", lane: "platform", title: "Monitoring and health", short: "Is each terminal reporting?", status: "partly",
    purpose: "Shows whether each terminal is reporting and whether it is measuring properly.",
    how: "The last heartbeat time gives the reporting state: Reporting, Not reporting, Reporting but measuring poorly, or Never reported. The model version on each terminal is shown next to it.",
    dataIn: ["Heartbeats", "Terminal inventory from the vendor system"],
    dataOut: ["Terminal status for the console"],
    depends: ["The terminal link above"],
    physical: "Nothing extra: it reads the stored heartbeats.",
    current: "Only sample data. The Terminals page shows the design.",
    remaining: "Real heartbeats, a stale-after rule, and noise measures per terminal.",
  },
  {
    id: "incidents", lane: "platform", title: "Security events and incidents", short: "Flagged taps become incidents", status: "partly",
    purpose: "Turns a flagged tap into an incident that an MSP analyst can work on.",
    how: "Only Suspected relay and Verify PIN create an incident. Genuine taps are not stored as incidents. Priority 1 is a Suspected relay and priority 2 is Verify PIN. Status runs New, Investigating, Resolved. When resolving, the analyst picks a classification, never a confirmation from timing alone.",
    dataIn: ["Flagged taps from the backend"],
    dataOut: ["Incidents for the MSP", "The merchant's own alerts"],
    depends: ["The backend and storage"],
    physical: "Nothing extra.",
    current: "The Incidents page works on sample data. Real flagged taps on the lab reader already send an alert email.",
    remaining: "Real incident storage, terminal history and peers, and a ticket reference field.",
  },
  {
    id: "msp", lane: "people", title: "MSP console", short: "Where the MSP works", status: "partly",
    purpose: "The console the MSP's analysts and administrators use.",
    how: "Dashboard with a security queue and a terminal checks queue, Incidents, Terminals, Reports, Integrations, Notifications, Users and access, and Settings.",
    dataIn: ["Incidents, terminal status, reports"],
    dataOut: ["Analyst decisions: status, classification, notes"],
    depends: ["The backend"],
    physical: "A web page served by the platform.",
    current: "The pages are built on sample data. Sign-in with four roles, users, organizations and alert email are real.",
    remaining: "Connect the pages to the real backend, add multi-factor sign-in, and have the security reviewed.",
  },
  {
    id: "merchant", lane: "people", title: "Merchant portal", short: "The shop's own view", status: "partly",
    purpose: "Lets a merchant see its own alerts and terminals in plain words.",
    how: "Four items: Overview, My terminals, Alerts and Reports. A merchant can only see its own organization. It can ask its MSP to review an alert. The wording is never an accusation.",
    dataIn: ["The merchant's own incidents and terminals"],
    dataOut: ["A request for review"],
    depends: ["Tenant separation in the database"],
    physical: "The same web app, with a different view.",
    current: "Works on sample data. A merchant sees only its own company, and a real merchant sign-in is limited to its own organization.",
    remaining: "Real tenant separation and real merchant accounts.",
  },
  {
    id: "reports", lane: "people", title: "Reporting and administration", short: "Reports, users, settings", status: "partly",
    purpose: "Produces reports and manages users, roles and settings.",
    how: "A report is built on one page: type, merchant and terminals, period, what to include, then generate. Periods are the last 24 hours, 7 days, 30 days, this month, last month or a custom range. Exports are HTML and CSV.",
    dataIn: ["Stored incidents and terminal status"],
    dataOut: ["Report files", "User and role changes"],
    depends: ["Stored history for real reports", "An email provider for scheduled reports"],
    physical: "Report files kept in storage.",
    current: "The report page works on sample data. Real user, organization and password management works in Settings.",
    remaining: "Real data, PDF export and scheduling, which are designed and not built.",
  },
  {
    id: "integrations", lane: "people", title: "External integrations", short: "Email, tickets, SIEM", status: "partly",
    purpose: "Sends alerts, tickets and events to the systems the MSP already uses.",
    how: "Email is the only one that works today, through a Gmail account on the laptop. Designed: other email providers, service-desk tickets (PSA) and SIEM events. Each adapter runs in the worker and its failures are shown in the console.",
    dataIn: ["Incidents and alerts from the worker"],
    dataOut: ["Emails, tickets, events"],
    depends: ["Credentials and permissions from the MSP for each system", "Details of some APIs (ConnectWise, ServiceNow) are not verified"],
    physical: "Outbound calls from the worker to each system.",
    current: "Gmail alert email works (limited to about 2,000 messages a day, with no delivery events).",
    remaining: "Provider webhooks for delivery status, ticket adapters and SIEM adapters.",
  },
]

export const EDGES: ArchEdge[] = [
  { from: "card", to: "terminal", label: "SELECT PPSE and SELECT AID answers", main: true },
  { from: "terminal", to: "sdk", label: "answer times (access to confirm)", main: true },
  { from: "sdk", to: "model", label: "timing features", main: true },
  { from: "model", to: "sdk", label: "verdict" },
  { from: "sdk", to: "comms", label: "verdict record and health", main: true },
  { from: "build", to: "vendor", label: "signed model and library" },
  { from: "vendor", to: "terminal", label: "installs on the terminal" },
  { from: "comms", to: "backend", label: "HTTPS with a device certificate", main: true },
  { from: "backend", to: "storage", label: "incidents and health" },
  { from: "backend", to: "monitoring", label: "last seen and versions" },
  { from: "backend", to: "incidents", label: "flagged taps", main: true },
  { from: "incidents", to: "msp", label: "alerts and queues", main: true },
  { from: "incidents", to: "merchant", label: "the merchant's own alerts" },
  { from: "monitoring", to: "msp", label: "terminal status" },
  { from: "storage", to: "reports", label: "history for reports" },
  { from: "backend", to: "integrations", label: "alerts, tickets, events out" },
]
