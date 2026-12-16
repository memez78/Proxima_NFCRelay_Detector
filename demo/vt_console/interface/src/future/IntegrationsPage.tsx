import { useState } from "react"
import { Button, Drawer, EmptyState, Icon, PageHeader, useApp } from "../ui"
import type { IconName } from "../ui"
import { SampleTag } from "./common"
import { categoryDetails, deliverySamples, integrationItems } from "./samples"
import type { IntegrationCategory, IntegrationItem, IntegrationStatus } from "./samples"

const CATEGORIES: IntegrationCategory[] = ["Email", "Ticketing", "SIEM", "Terminal platform"]

// Every status has an icon and a word, so colour is never the only signal.
const STATUS_ICON: Record<IntegrationStatus, IconName> = { "Working in the lab": "check", "Planned": "wifiOff" }
const STATUS_CLASS: Record<IntegrationStatus, string> = { "Working in the lab": "ok", "Planned": "off" }
const STATUS_MEANING: Record<IntegrationStatus, string> = {
  "Working in the lab": "Works on the lab laptop only. The latest result is shown in Settings.",
  "Planned": "Planned only. Nothing is set up and nothing is sent.",
}

function IntegrationStatusTag({ value }: { value: IntegrationStatus }) {
  return <span className={`int-status ${STATUS_CLASS[value]}`}><Icon name={STATUS_ICON[value]} size={14} />{value}</span>
}

function IntegrationDrawer({ item, onClose }: { item: IntegrationItem; onClose: () => void }) {
  const app = useApp()
  // The category gives the shared text. The item may replace parts of it.
  const detail = { ...categoryDetails[item.category], ...item.detail }
  const isGmail = item.id === "gmail"

  return (
    <Drawer
      eyebrow={item.category}
      title={item.name}
      onClose={onClose}
      wide
      footer={isGmail
        ? <Button icon="mail" onClick={() => app.toast("Use Settings > Alert email to send a test email.")}>Send test email</Button>
        : <Button icon="integration" disabled reason="Prototype: nothing was connected">Connect</Button>}
    >
      <div className="tab-body">
        <p><IntegrationStatusTag value={item.status} /> <span className="fine">Last result: {item.lastResult}</span></p>

        <h3 className="sub-h">What it does</h3>
        <p>{detail.does}</p>

        <h3 className="sub-h">Why Proxima needs it</h3>
        <p>{detail.why}</p>

        <h3 className="sub-h">How it connects</h3>
        <p>{detail.how}</p>

        <h3 className="sub-h">What information is exchanged</h3>
        <ul className="future-lines">{detail.exchanged.map((field) => <li key={field}>{field}</li>)}</ul>
        <p className="fine">Never sent: card number, amount, payment reference.</p>

        <h3 className="sub-h">Who is responsible</h3>
        <ul className="future-lines">{detail.who.map(([party, step]) => <li key={party}><b>{party}:</b> {step}</li>)}</ul>

        <h3 className="sub-h">What you need to set it up</h3>
        <ul className="future-lines">{detail.needs.map((need) => <li key={need}>{need}</li>)}</ul>

        <h3 className="sub-h">What it depends on</h3>
        <ul className="future-lines">{detail.dependencies.map(([thing, reason]) => <li key={thing}><b>{thing}.</b> {reason}</li>)}</ul>

        <h3 className="sub-h">What the status means</h3>
        <p>{STATUS_MEANING[item.status]}</p>

        <h3 className="sub-h">What is still to build</h3>
        <p>{detail.toBuild}</p>

        {isGmail && <>
          <h3 className="sub-h">Activity <SampleTag /></h3>
          <ul className="future-lines">
            {deliverySamples.map((entry) => <li key={entry.time}>{entry.time}: {entry.result}, {entry.note}</li>)}
          </ul>
        </>}
      </div>
    </Drawer>
  )
}

export function IntegrationsPage() {
  const [view, setView] = useState<"connected" | "available">("connected")
  const [category, setCategory] = useState<IntegrationCategory | null>(null)
  const [openItem, setOpenItem] = useState<IntegrationItem | null>(null)

  const connectedCount = integrationItems.filter((item) => item.status === "Working in the lab").length
  const availableCount = integrationItems.length - connectedCount

  const shownItems = integrationItems.filter((item) => {
    const inView = view === "connected" ? item.status === "Working in the lab" : item.status !== "Working in the lab"
    return inView && (category === null || item.category === category)
  })

  return (
    <div className="future-page">
      <PageHeader title="Integrations" description="Where Proxima sends alerts, tickets and events, and how terminals would report in. Only the Gmail alert email works today." />

      <div className="int-toolbar">
        <div className="segmented" role="group" aria-label="Show integrations">
          <button type="button" className={view === "connected" ? "on" : ""} aria-pressed={view === "connected"} onClick={() => setView("connected")}>Working ({connectedCount})</button>
          <button type="button" className={view === "available" ? "on" : ""} aria-pressed={view === "available"} onClick={() => setView("available")}>Planned ({availableCount})</button>
        </div>
        <div className="int-chips" role="group" aria-label="Filter by category">
          {CATEGORIES.map((name) => (
            <button key={name} type="button" className={`chip-toggle ${category === name ? "on" : ""}`} aria-pressed={category === name} onClick={() => setCategory(category === name ? null : name)}>{name}</button>
          ))}
        </div>
      </div>

      <section className="panel">
        {shownItems.length === 0
          ? <EmptyState icon="integration" title="Nothing in this view" text="Try another category, or switch between Connected and Available." />
          : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th scope="col">Integration</th><th scope="col">Category</th><th scope="col">Status</th><th scope="col">Last result</th></tr></thead>
                <tbody>
                  {shownItems.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <button type="button" className="int-name" onClick={() => setOpenItem(item)}>{item.name}</button>
                        <div className="fine">{item.note}</div>
                      </td>
                      <td>{item.category}</td>
                      <td><IntegrationStatusTag value={item.status} /></td>
                      <td>{item.lastResult}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      {openItem && <IntegrationDrawer item={openItem} onClose={() => setOpenItem(null)} />}
    </div>
  )
}
