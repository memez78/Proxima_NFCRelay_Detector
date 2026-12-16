// Every record in this file is made up (sample). Nothing is connected to a real system.
import type { FutureStatus } from "./common"

export interface ModelVersionSample { version: string; hashShort: string; status: string; validatedOnThisModel: string }
export const modelVersionSamples: ModelVersionSample[] = [
  { version: "sample-v3", hashShort: "a1b2c3d4", status: "Designed, not released", validatedOnThisModel: "No" },
  { version: "sample-v2", hashShort: "e5f6a7b8", status: "Designed, not released", validatedOnThisModel: "No" },
  { version: "sample-v1", hashShort: "0c9d8e7f", status: "Retired (sample)", validatedOnThisModel: "No" },
]
export const terminalGroupSamples = ["Sample group: Main Store terminals", "Sample group: North Branch terminals", "Sample group: all terminals"]

export interface IntegrationModelRow { model: string; where: string; seesTiming: string; verdict: string }
export const integrationModels: IntegrationModelRow[] = [
  { model: "SDK (.aar) inside the vendor-approved payment app", where: "On the terminal, in the payment app", seesTiming: "Can see the NFC exchange, if the vendor allows it", verdict: "Recommended route" },
  { model: "Standalone Android app", where: "On the terminal, next to the payment app", seesTiming: "Usually cannot see the tag on a locked terminal", verdict: "Not enough on its own" },
  { model: "Custom reader", where: "Separate reader hardware", seesTiming: "Yes, but it replaces the terminal's reader", verdict: "Possible, high cost" },
  { model: "Backend-only risk signal", where: "On a server, from data the terminal already sends", seesTiming: "No timing, so it is a different (weaker) signal", verdict: "Fallback only" },
]

export interface VendorRow { vendor: string; nfcTimingAccess: string; managementApi: string }
const notVerified = "Not verified, vendor permission needed"
export const vendorRows: VendorRow[] = [
  { vendor: "PAX", nfcTimingAccess: notVerified, managementApi: "PAXSTORE REST: inventory, firmware and last access time documented; no online/offline field or webhooks seen in the documentation read" },
  { vendor: "Verifone", nfcTimingAccess: notVerified, managementApi: "Not verified" },
  { vendor: "Sunmi", nfcTimingAccess: notVerified, managementApi: "Not verified" },
  { vendor: "Ingenico", nfcTimingAccess: notVerified, managementApi: "Not verified" },
  { vendor: "Newland", nfcTimingAccess: notVerified, managementApi: "Not verified" },
]

export interface PipelineStep { step: string; detail: string }
export const pipelineSteps: PipelineStep[] = [
  { step: "1. Train", detail: "scikit-learn 1.8.0 RandomForest, 150 trees." },
  { step: "2. Export", detail: "A data-only, versioned tree file. Never ship .joblib or pickle files." },
  { step: "3. Kotlin tree walker", detail: "float32, golden test vectors, checked against predict_proba (lab check matched to 2.2e-16)." },
  { step: "4. Alternative: ONNX", detail: "skl2onnx plus ONNX Runtime Mobile. The conversion is untested." },
  { step: "5. Package", detail: "Model files as .aar assets, with a manifest." },
  { step: "6. Release", detail: "Signed release, with rollback." },
  { step: "7. Fallback", detail: "Backend inference only if the terminal cannot run the model." },
]

export type IntegrationCategory = "Email" | "Ticketing" | "SIEM" | "Terminal platform"
export type IntegrationStatus = "Working in the lab" | "Planned"

export interface IntegrationDetail {
  does: string
  why: string
  how: string
  exchanged: string[]
  who: [string, string][]
  needs: string[]
  dependencies: [string, string][]
  toBuild: string
}
export interface IntegrationItem {
  id: string; name: string; category: IntegrationCategory; status: IntegrationStatus
  note: string; lastResult: string; detail?: Partial<IntegrationDetail>
}

// What an integration may carry. Never a card number, an amount or a payment reference.
const incidentFields = ["Incident id", "Verdict (Suspected relay or Verify PIN)", "Terminal label", "Merchant name", "Time of the flagged tap"]
const sharedDependencies: [string, string][] = [
  ["A backend that stores incidents", "Without it there is nothing to send."],
  ["A place to keep secrets", "So keys and passwords are not kept on a laptop."],
]

// One shared description per category. A single item can override parts of it.
export const categoryDetails: Record<IntegrationCategory, IntegrationDetail> = {
  Email: {
    does: "Sends an alert email when an incident is raised.",
    why: "People must hear about a suspected relay without watching the console.",
    how: "The Proxima backend sends the message to the email provider over SMTP or an HTTPS API.",
    exchanged: incidentFields,
    who: [["Proxima", "Builds and sends the message"], ["Email provider", "Delivers it and reports bounces"], ["MSP", "Owns the recipient list and the sender domain"]],
    needs: ["An account at the provider (provided by the MSP)", "An API key or SMTP login (provided by the provider)", "A verified sender domain (set up by whoever manages the MSP's DNS)"],
    dependencies: [...sharedDependencies, ["A recipient list", "Without addresses nobody receives the alert."]],
    toBuild: "A provider adapter, delivery events, and a retry queue.",
  },
  Ticketing: {
    does: "Opens a ticket in the MSP's service desk for each incident.",
    why: "Analysts already work from their own queue, so incidents should land there.",
    how: "The Proxima backend calls the service desk REST API over HTTPS with a key or token.",
    exchanged: [...incidentFields, "A link back to the incident in Proxima"],
    who: [["Proxima", "Creates and updates the ticket"], ["Service desk", "Stores the ticket and runs the queue"], ["MSP", "Owns the queue, the fields and the merchant mapping"]],
    needs: ["An API user that can create tickets (provided by the MSP's service desk admin)", "The queue or board to use (chosen by the MSP)"],
    dependencies: [...sharedDependencies, ["A merchant mapping", "So a ticket lands under the right customer."]],
    toBuild: "A ticket adapter, field mapping, and status sync. A merchant would only see 'Review requested', never ticket details.",
  },
  SIEM: {
    does: "Forwards incident events to the MSP's security monitoring.",
    why: "The MSP's security team wants Proxima events next to its other alerts.",
    how: "The Proxima backend pushes each event over HTTPS.",
    exchanged: incidentFields,
    who: [["Proxima", "Formats and pushes the events"], ["SIEM", "Receives, stores and alerts on them"], ["MSP", "Owns the SIEM workspace and its rules"]],
    needs: ["An endpoint and a token or key (provided by the MSP's security team)", "Permission to write events to the workspace"],
    dependencies: [...sharedDependencies, ["An event format", "Each SIEM expects its own fields, so a mapping is needed."]],
    toBuild: "A sender per SIEM and a field mapping. Not tested against a real workspace.",
  },
  "Terminal platform": {
    does: "Connects Proxima to the terminal fleet.",
    why: "Detection runs on terminals, so Proxima must know which ones exist and that they are alive.",
    how: "To be confirmed with AFS.",
    exchanged: ["Terminal id", "Software version", "Last seen time"],
    who: [["Proxima", "Shows the fleet and raises alerts"], ["AFS", "To be confirmed with AFS"], ["MSP", "Reviews the fleet and the alerts"]],
    needs: ["Agreement from AFS (to be confirmed with AFS)", "Credentials for any AFS interface (provided by AFS)"],
    dependencies: [["A terminal library", "Without it a terminal has nothing to report."], ["A backend that stores terminal status", "Without it there is nothing to show."]],
    toBuild: "Everything. No public AFS developer portal was found.",
  },
}

export const integrationItems: IntegrationItem[] = [
  { id: "gmail", name: "Alert email (Gmail SMTP)", category: "Email", status: "Working in the lab", note: "The only working integration. Used for the prototype.", lastResult: "See Settings > Alert email",
    detail: { how: "The Proxima backend sends the message to Gmail over SMTP with TLS.", needs: ["A Gmail app password (kept on the laptop, entered in Settings)"], toBuild: "A production provider replaces this. Gmail gives no delivery events." } },
  { id: "ses", name: "Amazon SES", category: "Email", status: "Planned", note: "Delivery events are documented.", lastResult: "Never connected" },
  { id: "sendgrid", name: "SendGrid", category: "Email", status: "Planned", note: "Webhooks are signed.", lastResult: "Never connected" },
  { id: "postmark", name: "Postmark", category: "Email", status: "Planned", note: "Webhooks are not signed: use basic auth or an IP allow-list.", lastResult: "Never connected" },
  { id: "jira", name: "Jira Service Management", category: "Ticketing", status: "Planned", note: "Rate limits and auth are documented.", lastResult: "Never connected" },
  { id: "autotask", name: "Autotask", category: "Ticketing", status: "Planned", note: "Rate limits and auth are documented.", lastResult: "Never connected" },
  { id: "connectwise", name: "ConnectWise", category: "Ticketing", status: "Planned", note: "API details not verified.", lastResult: "Never connected" },
  { id: "servicenow", name: "ServiceNow", category: "Ticketing", status: "Planned", note: "API details not verified.", lastResult: "Never connected" },
  { id: "sentinel", name: "Microsoft Sentinel", category: "SIEM", status: "Planned", note: "Logs Ingestion API. The older HTTP Data Collector support ended on 14 Sep 2026.", lastResult: "Never connected",
    detail: { how: "HTTPS to the Logs Ingestion API, through a data collection rule." } },
  { id: "splunk", name: "Splunk", category: "SIEM", status: "Planned", note: "HTTP Event Collector with a token.", lastResult: "Never connected",
    detail: { how: "HTTPS to the Splunk HTTP Event Collector, with a token." } },
  { id: "qradar", name: "IBM QRadar", category: "SIEM", status: "Planned", note: "Syslog with LEEF or CEF.", lastResult: "Never connected",
    detail: { how: "Syslog messages in LEEF or CEF format.", needs: ["A log source in QRadar (set up by the MSP's security team)", "A network path from the backend to QRadar"] } },
  { id: "afs-inventory", name: "AFS terminal platform: terminal inventory", category: "Terminal platform", status: "Planned", note: "To be confirmed with AFS.", lastResult: "Never connected",
    detail: { does: "Lists the terminals and their software versions.", why: "So Proxima shows the real fleet, not a typed-in list." } },
  { id: "afs-delivery", name: "AFS terminal platform: app and library delivery", category: "Terminal platform", status: "Planned", note: "To be confirmed with AFS.", lastResult: "Never connected",
    detail: { does: "Gets the Proxima library onto terminals.", why: "Detection only works if the library runs where the tap happens.", exchanged: ["Library version", "Terminal group"],
      dependencies: [["A terminal library", "Without it there is nothing to deliver."], ["AFS approval", "Whether code inside the payment app needs approval: to be confirmed with AFS."]] } },
  { id: "afs-heartbeat", name: "AFS terminal platform: heartbeat", category: "Terminal platform", status: "Planned", note: "To be confirmed with AFS.", lastResult: "Never connected",
    detail: { does: "Each terminal tells the backend it is alive.", why: "A silent terminal may be offline or tampered with, so the MSP needs to know.", how: "A short HTTPS call from the terminal library to the Proxima backend (design). The route through AFS is to be confirmed with AFS.",
      dependencies: [["A terminal library", "Without it a terminal cannot call in."], ["A backend that stores last seen time", "Without it a silent terminal is not noticed."]] } },
]

export interface DeliverySample { time: string; target: string; result: string; note: string }
export const deliverySamples: DeliverySample[] = [
  { time: "18 Oct 14:32", target: "analyst@example.test", result: "Delivered", note: "Sample provider event" },
  { time: "18 Oct 13:58", target: "oncall@example.test", result: "Deferred", note: "Sample: receiving server was busy" },
  { time: "17 Oct 19:43", target: "old-address@example.test", result: "Bounced", note: "Sample: mailbox not found" },
]

export interface RecipientSample { name: string; address: string; role: string; merchant: string }
export const recipientSamples: RecipientSample[] = [
  { name: "Sample Analyst A", address: "analyst-a@example.test", role: "MSP analyst", merchant: "All merchants" },
  { name: "Sample Analyst B", address: "analyst-b@example.test", role: "MSP analyst", merchant: "All merchants" },
  { name: "Sample Owner (Retail)", address: "owner@retail.example.test", role: "Merchant admin", merchant: "Sample Retail Co." },
]
export const notificationEvents = ["Suspected relay", "Verify PIN", "Terminal not reporting", "Report ready"]
export const notificationHistorySamples: DeliverySample[] = [
  { time: "18 Oct 14:32", target: "analyst-a@example.test", result: "Delivered", note: "Suspected relay at POS-003 (sample)" },
  { time: "18 Oct 13:58", target: "analyst-b@example.test", result: "Deferred", note: "Verify PIN at POS-010 (sample)" },
  { time: "17 Oct 19:43", target: "owner@retail.example.test", result: "Bounced", note: "Verify PIN at POS-007 (sample)" },
]


// Members are made up. The page keeps them in React state only, so a reload resets them.
export type MemberStatus = "Active" | "Invited" | "Suspended"
export interface MemberSample { id: number; name: string; email: string; org: string; role: string; status: MemberStatus; expires?: string }

export const mspName = "VirtuThinko"
export const merchantNames = ["Sample Retail Co.", "Sample Hotels Co.", "Sample Pharmacy Co."]
export const mspRoles = ["MSP administrator", "Security analyst"]
export const merchantRoles = ["Merchant administrator", "Merchant viewer"]

export const memberSamples: MemberSample[] = [
  { id: 1, name: "Sample Admin", email: "admin@msp.example.test", org: mspName, role: "MSP administrator", status: "Active" },
  { id: 2, name: "Sample Analyst A", email: "analyst-a@msp.example.test", org: mspName, role: "Security analyst", status: "Active" },
  { id: 3, name: "Sample Analyst B", email: "analyst-b@msp.example.test", org: mspName, role: "Security analyst", status: "Suspended" },
  { id: 4, name: "Sample Owner (Retail)", email: "owner@retail.example.test", org: "Sample Retail Co.", role: "Merchant administrator", status: "Active" },
  { id: 5, name: "Sample Viewer (Hotels)", email: "viewer@hotels.example.test", org: "Sample Hotels Co.", role: "Merchant viewer", status: "Active" },
  { id: 6, name: "Sample Manager (Hotels)", email: "manager@hotels.example.test", org: "Sample Hotels Co.", role: "Merchant administrator", status: "Invited", expires: "24 Nov 2026" },
]

export const roleNames = ["MSP administrator", "Security analyst", "Merchant administrator", "Merchant viewer"]
// true = the role can do it. Designed, not enforced anywhere.
export const roleMatrix: { action: string; allowed: boolean[] }[] = [
  { action: "See all merchants (only those that granted access)", allowed: [true, true, false, false] },
  { action: "Investigate incidents", allowed: [true, true, false, false] },
  { action: "Manage users", allowed: [true, false, true, false] },
  { action: "Edit alert settings", allowed: [true, false, true, false] },
  { action: "View own terminals", allowed: [false, false, true, true] },
]
