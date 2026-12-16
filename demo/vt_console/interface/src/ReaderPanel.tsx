import { StatusBadge } from "./ui"
import { hopIpError, type ReaderControl } from "./real"

// Operator side of the real reader: connect it, pick the card and the route of the next tap.
export function ReaderPanel({ reader }: { reader: ReaderControl }) {
  const health = reader.health
  const connected = !!health?.hardware_connected
  const delayBad = reader.route === "software" && reader.relayType === "custom" && (!(reader.delayMs >= 1) || reader.delayMs > 200)
  return (
    <section className="panel panel-pad reader-panel">
      <div className="rp-head"><h2>Reader</h2></div>
      <div className="rp-row"><span>Reader server<small>on this laptop</small></span><StatusBadge value={reader.reachable === null ? "Unknown" : reader.reachable ? "Online" : "Offline"} /></div>
      <div className="rp-row"><span>Reader (ESP32 + PN532)<small>{connected ? `firmware ${health?.firmware}, library ${health?.library}` : "not connected"}</small></span><StatusBadge value={connected ? "Online" : "Offline"} /></div>
      {reader.reachable === false && <div className="rp-help">
        <p>The reader server is not running. Plug in the ESP32 + PN532 and start it; this page connects by itself. Until then, use Replay (switch above).</p>
      </div>}
      {reader.reachable && !connected && <div className="rp-field">
        <label>Serial port
          <select value={reader.port} onChange={(e) => reader.setPort(e.target.value)}>
            {reader.ports.map((p) => <option key={p.device} value={p.device}>{p.device} · {p.description}</option>)}
            {!reader.ports.length && <option value="">No serial ports found</option>}
          </select>
        </label>
        <button type="button" className="button primary" disabled={reader.busy || !reader.port} onClick={reader.connect}>{reader.busy ? "Connecting…" : "Connect the reader"}</button>
      </div>}
      {reader.error && <p className="p-error" role="alert">{reader.error}</p>}
      {connected && <>
        <div className="rp-field">
          <label>Card on the reader
            <select value={reader.card} onChange={(e) => reader.setCard(e.target.value)}>
              {(health?.card_choices ?? []).map((c) => <option key={c} value={c}>{c === "unknown" ? "unknown (a card that is not enrolled)" : c}</option>)}
            </select>
          </label>
          <small>Pick the card that is really on the reader; the per-card check uses its history.</small>
        </div>
        <fieldset className="rp-field">
          <legend>How the next tap is sent</legend>
          <label className="rp-radio"><input type="radio" name="route" checked={reader.route === "direct"} onChange={() => reader.setRoute("direct")} />Direct, no relay<small>The genuine path</small></label>
          <label className="rp-radio"><input type="radio" name="route" checked={reader.route === "software"} onChange={() => reader.setRoute("software")} />Relay on this laptop<small>Extra delay added to every command</small></label>
          <label className="rp-radio"><input type="radio" name="route" checked={reader.route === "network"} onChange={() => reader.setRoute("network")} />Relay over a network<small>A real round trip to a second device of yours</small></label>
          {reader.route === "software" && <label className="rp-delay">Relay type
            <select value={reader.relayType} onChange={(e) => reader.setRelayType(e.target.value as typeof reader.relayType)}>
              <option value="wifi">Wi-Fi relay (recorded delays, in order)</option>
              <option value="hotspot">Hotspot relay (recorded delays, in order)</option>
              <option value="custom">Custom median (recorded shape)</option>
            </select>
            <small>{reader.relayType === "custom" ? "Your median plus the shape of one recorded real-hop tap, in the order it happened." : "Each command gets the next delay from one recorded real-hop tap on my own network, in the order it happened."} Delays above 100 ms are cut to 100 ms. These recordings are part of the data the detector was trained on, so this shows the detector working, not how accurate it is. It is not a radio relay between two phones.</small>
          </label>}
          {reader.route === "software" && reader.relayType === "custom" && <>
            <label className="rp-delay">Delay (ms)
              <input type="number" min={1} max={200} value={reader.delayMs} onChange={(e) => reader.setDelayMs(Number(e.target.value))} aria-invalid={delayBad} />
              <small>{delayBad ? "Use 1 to 200 ms." : reader.delayMs > 20 ? "Above 20 ms is outside the tested range (2 to 20 ms). Shown for demonstration only." : "The detector was tested with 2 to 20 ms injected delays."}</small>
            </label>
          </>}
          {reader.route === "network" && <label className="rp-delay">Echo-server IP
            <input value={reader.hopIp} maxLength={15} inputMode="decimal" placeholder="e.g. 192.168.1.20" onChange={(e) => reader.setHopIp(e.target.value.replace(/[^0-9.]/g, ""))} aria-invalid={!!hopIpError(reader.hopIp)} />
            <small>{hopIpError(reader.hopIp) || "Your own second device running the echo server. Only dummy bytes go over the network, never card data."}</small>
          </label>}
        </fieldset>
        <label className="rp-check"><input type="checkbox" checked={reader.fast} disabled={!health?.fast_mode_available} onChange={(e) => reader.setFast(e.target.checked)} />Fast mode (10 + 10 pairs)
          <small>{health?.fast_mode_available ? "About 2.7 s instead of 5.4 s, 3 of 4 voting checks: the frozen per-card code needs a 30-pair baseline, so a passing tap ends as Genuine. Checked on existing data (notebook Step 8.7), not tested live." : "The fast-mode models are missing, so it is off."}</small>
        </label>
      </>}
    </section>
  )
}
