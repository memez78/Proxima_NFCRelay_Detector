import { useCallback, useEffect, useState } from "react"

// This console server (demo/vt_console/server.py) reads the demo logs and the model files.
export const CONSOLE_URL = import.meta.env.DEV ? "http://127.0.0.1:5100" : ""
// The reader demo server (demo/proxima_pay/server.py, port 5000) owns the ESP32 + PN532 and runs the detector. It is started on its own;
// this console reaches it through its own server (/reader/...), so the page makes no cross-origin call.
export const READER_URL = `${CONSOLE_URL}/reader`

export type ServerVerdict = "GENUINE" | "RELAY" | "UNCERTAIN" | "NO_RELAY_SIGNS"
// same words as the demo and the OLED screens
export const VERDICT_LABEL: Record<ServerVerdict, string> = { GENUINE: "Genuine", RELAY: "Suspected relay", UNCERTAIN: "Verify PIN", NO_RELAY_SIGNS: "Genuine" }
export const verdictLabel = (code: string) => VERDICT_LABEL[code as ServerVerdict] ?? code

export type Health = { hardware_connected: boolean; card_id: string | null; relay_on: boolean; relay_mode: string | null; relay_delay_ms: number | null; fast_mode_available: boolean; card_choices: string[]; firmware: string | null; library: string | null }
export type Port = { device: string; description: string }
export type Progress = { baseline_done: number; baseline_total: number; window_done: number; window_total: number }
export type TapResult = {
  replay?: { label: string; session_id: string; truth: string }
  verdict: ServerVerdict; card_id: string; fast_mode: boolean; changepoint_z: number; baseline_jump: boolean
  ensemble: { any_fired: boolean; pair_rf_model_score: number; window_rf_model_score: number; sd_rule_ms: number; fired: { pair_rf_model: boolean; window_rf_model: boolean; sd_rule: boolean }; limits: { pair_rf_model: number; window_rf_model: number; sd_rule_ms: number } }
  v2: { baseline_ppse_ms: number; baseline_aid_ms: number; window_ppse_ms: number; window_aid_ms: number; gap_lo_ms?: number | null; gap_hi_ms?: number | null; window_gap_ms?: number; same_session_fired: boolean; z_same: number | null; same_session_threshold: number | null; gap_state: string; gap_reason: string; z_gap: number | null; gap_threshold: number | null }
  relay_routed: boolean; relay_mode: string | null; injected_delay_ms: number | null; terminal_action: string | null
  pairs_used: { baseline: number; window: number }
  pairs: { ppse_ms: number; aid_ms: number }[]
}

export async function getJson<T>(url: string, ms = 3000): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (response.status === 401) window.dispatchEvent(new Event("proxima-signed-out"))   // the session ended: show the sign-in page
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `The server answered ${response.status}`)
    return await response.json() as T
  } finally { clearTimeout(timer) }
}

export async function postJson<T>(url: string, body: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const data = await response.json().catch(() => ({}))
  if (response.status === 401 && !url.endsWith("/api/auth/login")) window.dispatchEvent(new Event("proxima-signed-out"))
  if (!response.ok || data.ok === false) throw new Error(data.error || `The server answered ${response.status}`)
  return data as T
}

export type RouteKind = "direct" | "software" | "network"
export type RelayType = "custom" | "wifi" | "hotspot"

// the echo server must be on the owner's own network, so only private IPv4 addresses are accepted
export function hopIpError(ip: string) {
  if (!ip) return ""
  const parts = ip.split(".")
  if (parts.length !== 4 || parts.some((part) => part === "" || part.length > 3 || Number(part) > 255)) return "Enter a full IPv4 address: four numbers from 0 to 255, e.g. 192.168.1.20"
  const [a, b] = parts.map(Number)
  const local = a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  return local ? "" : "Use an address on your own network (10.x, 172.16 to 31.x, 192.168.x or 127.x)."
}

// how a tap was routed, in the same words as the first demo
export const relayLabel = (mode: string | null, delay: number | null) =>
  mode === "laptop_wifi" ? "Wi-Fi relay (recorded delays, in order)"
    : mode === "laptop_hotspot" ? "Hotspot relay (recorded delays, in order)"
        : mode === "real_hop" ? "Network hop (a real round trip to your echo server)"
          : `Custom median${delay != null ? ` ${delay} ms` : ""} (recorded shape, in order)`

// The real reader: connection state plus the settings of the next tap. Nothing here touches the detector.
export function useReader() {
  const [reachable, setReachable] = useState<boolean | null>(null)
  const [health, setHealth] = useState<Health | null>(null)
  const [ports, setPorts] = useState<Port[]>([])
  const [port, setPort] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [card, setCard] = useState("unknown")   // default for the live demo: an unknown card, direct, full 30 + 10
  const [route, setRoute] = useState<RouteKind>("direct")
  const [relayType, setRelayType] = useState<RelayType>("custom")
  const [hopIp, setHopIp] = useState("")
  const [delayMs, setDelayMs] = useState(10)
  const [fast, setFast] = useState(false)

  const refresh = useCallback(async () => {
    try { setHealth(await getJson<Health>(`${READER_URL}/health`)); setReachable(true) } catch { setHealth(null); setReachable(false) }
  }, [])
  useEffect(() => { void refresh(); const id = window.setInterval(refresh, 4000); return () => window.clearInterval(id) }, [refresh])
  useEffect(() => { if (health && !health.fast_mode_available) setFast(false) }, [health])
  useEffect(() => {
    if (!reachable) return
    getJson<{ ports: Port[]; default: string }>(`${READER_URL}/ports`).then((data) => { setPorts(data.ports); setPort((p) => p || data.default || data.ports[0]?.device || "") }).catch(() => undefined)
  }, [reachable])

  const connect = async () => {
    setBusy(true); setError(null)
    try { await postJson(`${READER_URL}/connect`, port ? { port } : {}); await refresh() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  // One tap on the real reader: set the route, run /tap, and report progress while it runs.
  const tap = async (onProgress: (percent: number, detail: Progress) => void): Promise<TapResult> => {
    setError(null)
    if (route === "direct") await postJson(`${READER_URL}/relay`, { on: false })
    else if (route === "software") await postJson(`${READER_URL}/relay`, { on: true, mode: "laptop", delay_ms: delayMs, profile: relayType })
    else {
      if (!hopIp.trim() || hopIpError(hopIp)) throw new Error(hopIpError(hopIp) || "Enter the IP address of your echo server for a network hop.")
      await postJson(`${READER_URL}/connect_hop`, { ip: hopIp.trim() })
      await postJson(`${READER_URL}/relay`, { on: true, mode: "real_hop" })
    }
    const poll = window.setInterval(async () => {
      try {
        const p = await getJson<Progress>(`${READER_URL}/progress`, 1500)
        const done = p.baseline_done + p.window_done, total = (p.baseline_total + p.window_total) || 1
        onProgress(Math.min(99, Math.round((done / total) * 100)), p)
      } catch { /* /tap is the answer that counts */ }
    }, 120)
    try { return await postJson<TapResult>(`${READER_URL}/tap`, { card_id: card, fast }) } finally { window.clearInterval(poll); void refresh() }
  }

  const routeLabel = route === "direct" ? "direct" : route === "network" ? `network hop ${hopIp || "(no IP yet)"}` : relayType === "wifi" ? "Wi-Fi relay" : relayType === "hotspot" ? "hotspot relay" : `custom median ${delayMs} ms (recorded shape)`
  return { reachable, health, ports, port, setPort, busy, error, setError, connect, card, setCard, route, setRoute, relayType, setRelayType, hopIp, setHopIp, delayMs, setDelayMs, fast, setFast, routeLabel, tap, refresh }
}
export type ReaderControl = ReturnType<typeof useReader>

// What the phone on the Live demo page needs from its source: the real reader, or a replay of a recorded session.
export type TapSource = Pick<ReaderControl, "card" | "routeLabel" | "fast" | "health" | "tap"> & { replay?: boolean }

export type ReplayItem = { id: string; card_id: string; truth: "genuine" | "relay"; label: string; session_id: string }

// Replay: recorded sessions from the reader server. Nothing is measured; the detector judges the recorded pairs like a live tap.
export function useReplay() {
  const [items, setItems] = useState<ReplayItem[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState("")
  useEffect(() => {
    getJson<{ items: ReplayItem[] }>(`${READER_URL}/replay_list`).then((data) => { setItems(data.items); setSelected((now) => now || data.items[0]?.id || "") }).catch(() => setFailed(true))
  }, [])
  const chosen = items?.find((item) => item.id === selected)

  // the ring moves over 5.4 s like a live tap, so the wait looks the same; the verdict comes from the reader server
  const tap = async (onProgress: (percent: number, detail: Progress) => void): Promise<TapResult> => {
    const started_ms = Date.now()
    const answer = postJson<TapResult>(`${READER_URL}/replay`, { id: selected })
    const timer = window.setInterval(() => {
      const share = Math.min(0.99, (Date.now() - started_ms) / 5400)
      const done = Math.round(share * 40)
      onProgress(Math.round(share * 100), { baseline_done: Math.min(30, done), baseline_total: 30, window_done: Math.max(0, done - 30), window_total: 10 })
    }, 120)
    try {
      const result = await answer
      const wait_ms = 5400 - (Date.now() - started_ms)
      if (wait_ms > 0) await new Promise((resolve) => setTimeout(resolve, wait_ms))
      return result
    } finally { window.clearInterval(timer) }
  }
  const health = { hardware_connected: true, firmware: "replay", library: "replay", fast_mode_available: false } as unknown as ReaderControl["health"]
  const source: TapSource = { card: chosen?.card_id ?? "unknown", routeLabel: "recorded session", fast: false, health, tap, replay: true }
  return { items, failed, selected, setSelected, chosen, source }
}
