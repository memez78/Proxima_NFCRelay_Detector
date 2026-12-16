import { useState } from "react"
import { Callout, PageHeader } from "../ui"
import { DependsOn, SampleBanner, SampleTag } from "./common"
import { notificationEvents, notificationHistorySamples, recipientSamples } from "./samples"

const CHANNELS = ["Email", "Webhook"]

// Approved alert texts. No amount, card or payment reference.
const TEMPLATES = [
  { event: "Suspected relay", text: "Suspected relay at POS-003 (sample). The timing looks like a relay. Ask for the card to be inserted (chip and PIN). A signal, not proof. Proxima did not stop or approve the payment." },
  { event: "Verify PIN", text: "Timing was unstable: a measurement problem, not an accusation. Ask for the card to be inserted (chip and PIN)." },
]

export function NotificationsPage() {
  // preferences only live in this tab, nothing is saved
  const [chosenPairs, setChosenPairs] = useState<string[]>(["Suspected relay|Email", "Verify PIN|Email", "Terminal not reporting|Email"])

  function togglePair(pairKey: string) {
    setChosenPairs((current) => current.includes(pairKey) ? current.filter((item) => item !== pairKey) : [...current, pairKey])
  }

  return (
    <div className="future-page">
      <SampleBanner />
      <PageHeader title="Notifications" description="Who would be told, about what, and with which words. The alert email through Gmail works today in Settings. Everything on this page is a design." />

      <section className="panel panel-pad">
        <h2>Recipients</h2>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Name</th><th scope="col">Address</th><th scope="col">Role</th><th scope="col">Merchant</th><th scope="col"><span className="sr-only">Sample</span></th></tr></thead>
            <tbody>
              {recipientSamples.map((row) => (
                <tr key={row.address}><td>{row.name}</td><td>{row.address}</td><td>{row.role}</td><td>{row.merchant}</td><td><SampleTag /></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel panel-pad">
        <h2>Event preferences</h2>
        <p className="future-note">You can tick boxes to try it. Nothing is saved.</p>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Event</th>{CHANNELS.map((channel) => <th scope="col" key={channel} className="matrix-cell">{channel}</th>)}</tr></thead>
            <tbody>
              {notificationEvents.map((eventName) => (
                <tr key={eventName}>
                  <td>{eventName}</td>
                  {CHANNELS.map((channel) => {
                    const pairKey = `${eventName}|${channel}`
                    return (
                      <td key={channel} className="matrix-cell">
                        <input type="checkbox" aria-label={`${eventName} by ${channel}`} checked={chosenPairs.includes(pairKey)} onChange={() => togglePair(pairKey)} />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel panel-pad">
        <h2>Message templates</h2>
        <p className="future-note">No amount, card or payment reference is ever in a message.</p>
        <div className="tab-body">
          {TEMPLATES.map((template) => (
            <div key={template.event}>
              <h3 className="sub-h">{template.event}</h3>
              <p className="template-box">{template.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="panel panel-pad">
        <h2>Delivery history <SampleTag /></h2>
        <p className="future-note">Statuses (Delivered, Bounced, Deferred) would come from provider webhooks.</p>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Time</th><th scope="col">Sent to</th><th scope="col">Result</th><th scope="col">Message</th></tr></thead>
            <tbody>
              {notificationHistorySamples.map((row) => (
                <tr key={row.time}><td>{row.time}</td><td>{row.target}</td><td>{row.result}</td><td>{row.note}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <DependsOn items={[
        "An email provider that sends delivery events",
        "A backend with stored recipients and incident history",
        "Credentials from the customer for any webhook target",
      ]} />
    </div>
  )
}
