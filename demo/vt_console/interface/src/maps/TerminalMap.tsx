import { useEffect, useRef, useState } from "react"
import { BAHRAIN_PATH, BAHRAIN_REGIONS, BAHRAIN_VIEW, projectBahrain } from "./bahrain"
import { reportingOf, type Reader } from "../data"

// Illustrative sample locations for the made-up sites (all on land). They are not surveyed positions and no real terminal is shown.
export const SITE_LOCATIONS: Record<string, { lat: number; lon: number }> = {
  "Main Store": { lat: 26.2235, lon: 50.5876 },
  "North Branch": { lat: 26.2150, lon: 50.4600 },
  "Mall Kiosk": { lat: 26.2377, lon: 50.5389 },
  "Hotel Lobby": { lat: 26.2330, lon: 50.5790 },
  "Hotel Spa": { lat: 26.2700, lon: 50.6180 },
  "Central Store": { lat: 26.1300, lon: 50.5550 },
  "East Store": { lat: 26.2572, lon: 50.6119 },
}
// places named on the map once it is zoomed in
const PLACE_LABELS: [string, number, number][] = [["Manama", 26.2285, 50.5860], ["Muharraq", 26.2572, 50.6119], ["Riffa", 26.13, 50.555], ["Budaiya", 26.215, 50.46], ["Seef", 26.2377, 50.5389]]
const MAX_ZOOM = 10

type MapProps = { terminals: Reader[]; selectedId: string; onSelect: (id: string) => void }

// each state has its own colour and its own shape, so the map never relies on colour alone
const STATE_LOOK: Record<string, { className: string; shape: string; word: string }> = {
  "Reporting": { className: "ok", shape: "●", word: "Reporting" },
  "Not reporting": { className: "down", shape: "×", word: "Not reporting" },
  "Reporting, measuring poorly": { className: "warn", shape: "!", word: "Measuring poorly" },
  "Never reported": { className: "idle", shape: "?", word: "Never reported" },
}

type View = { zoom: number; centerX: number; centerY: number }

export function TerminalMap({ terminals, selectedId, onSelect }: MapProps) {
  const { width, height } = BAHRAIN_VIEW
  const [view, setView] = useState<View>({ zoom: 1, centerX: width / 2, centerY: height / 2 })
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const firstSelection = useRef(true)

  // keep the picture inside the map when it is zoomed in
  const clampView = (next: View): View => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, next.zoom))
    const halfW = width / zoom / 2, halfH = height / zoom / 2
    return { zoom, centerX: Math.min(width - halfW, Math.max(halfW, next.centerX)), centerY: Math.min(height - halfH, Math.max(halfH, next.centerY)) }
  }
  const viewBox = `${view.centerX - width / view.zoom / 2} ${view.centerY - height / view.zoom / 2} ${width / view.zoom} ${height / view.zoom}`

  // zoom towards a point of the map (in map units), so what is under the cursor stays under the cursor
  const zoomAt = (factor: number, mapX: number, mapY: number) => setView((v) => {
    const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom * factor))
    const ratio = v.zoom / zoom
    return clampView({ zoom, centerX: mapX + (v.centerX - mapX) * ratio, centerY: mapY + (v.centerY - mapY) * ratio })
  })
  const zoomCentre = (factor: number) => zoomAt(factor, view.centerX, view.centerY)
  const pointOnMap = (clientX: number, clientY: number) => {
    const svg = svgRef.current
    if (!svg) return { x: view.centerX, y: view.centerY }
    const box = svg.getBoundingClientRect()
    return { x: view.centerX - width / view.zoom / 2 + ((clientX - box.left) / box.width) * (width / view.zoom), y: view.centerY - height / view.zoom / 2 + ((clientY - box.top) / box.height) * (height / view.zoom) }
  }

  // Ctrl + scroll (and a pinch on a trackpad) zooms; a plain scroll still scrolls the page
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const point = pointOnMap(event.clientX, event.clientY)
      zoomAt(event.deltaY < 0 ? 1.25 : 0.8, point.x, point.y)
    }
    svg.addEventListener("wheel", onWheel, { passive: false })
    return () => svg.removeEventListener("wheel", onWheel)
  })

  // choosing a terminal (on the map or in the list) brings it into view
  useEffect(() => {
    if (firstSelection.current) { firstSelection.current = false; return }
    const chosen = terminals.find((t) => t.id === selectedId)
    const place = chosen && SITE_LOCATIONS[chosen.site]
    if (!place) return
    const [x, y] = projectBahrain(place.lon, place.lat)
    setView((v) => clampView({ zoom: Math.max(v.zoom, 3), centerX: x, centerY: y }))
  }, [selectedId]) // eslint-disable-line react-hooks/exhaustive-deps

  // drag to move the map
  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => { drag.current = { x: event.clientX, y: event.clientY, moved: false } }
  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const start = drag.current
    const svg = svgRef.current
    if (!start || !svg || view.zoom === 1) return
    const dx = event.clientX - start.x, dy = event.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < 4) return
    start.moved = true
    const box = svg.getBoundingClientRect()
    const unitsPerPixel = width / view.zoom / box.width
    drag.current = { x: event.clientX, y: event.clientY, moved: true }
    setView((v) => clampView({ ...v, centerX: v.centerX - dx * unitsPerPixel, centerY: v.centerY - dy * unitsPerPixel }))
  }
  const onPointerUp = () => { window.setTimeout(() => { drag.current = null }, 0) }
  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = 40 / view.zoom
    if (event.key === "+" || event.key === "=") zoomCentre(1.4)
    else if (event.key === "-") zoomCentre(1 / 1.4)
    else if (event.key === "0") setView({ zoom: 1, centerX: width / 2, centerY: height / 2 })
    else if (event.key === "ArrowLeft") setView((v) => clampView({ ...v, centerX: v.centerX - step }))
    else if (event.key === "ArrowRight") setView((v) => clampView({ ...v, centerX: v.centerX + step }))
    else if (event.key === "ArrowUp") setView((v) => clampView({ ...v, centerY: v.centerY - step }))
    else if (event.key === "ArrowDown") setView((v) => clampView({ ...v, centerY: v.centerY + step }))
    else return
    event.preventDefault()
  }

  // terminals at one site stand side by side, a fixed distance apart on the screen at every zoom
  const siblings: Record<string, string[]> = {}
  terminals.forEach((t) => { (siblings[t.site] ||= []).push(t.id) })
  const inverse = 1 / view.zoom

  return (
    <figure className="tmap panel">
      <figcaption>
        <b>Where the terminals are</b>
        <span>Illustrative sample locations</span>
      </figcaption>
      <div className="tmap-stage">
        <div className="tmap-controls" role="group" aria-label="Map zoom">
          <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={view.zoom >= MAX_ZOOM} onClick={() => zoomCentre(1.5)}>+</button>
          <button type="button" aria-label="Zoom out" title="Zoom out (-)" disabled={view.zoom <= 1} onClick={() => zoomCentre(1 / 1.5)}>−</button>
          <button type="button" aria-label="Show the whole map" title="Show the whole map (0)" disabled={view.zoom === 1} onClick={() => setView({ zoom: 1, centerX: width / 2, centerY: height / 2 })}>⤢</button>
        </div>
        <svg ref={svgRef} viewBox={viewBox} tabIndex={0} role="group" className={view.zoom > 1 ? "can-pan" : ""}
          aria-label="Map of Bahrain with the sample terminals. Plus and minus zoom, the arrow keys move the map. The terminal list is the text version."
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerLeave={onPointerUp} onKeyDown={onKeyDown}
          onDoubleClick={(event) => { const p = pointOnMap(event.clientX, event.clientY); zoomAt(2, p.x, p.y) }}>
          <path className="tmap-land" d={BAHRAIN_PATH} />
          {BAHRAIN_REGIONS.map((region) => <path key={region.name} className="tmap-region" d={region.path} />)}
          {BAHRAIN_REGIONS.map((region) => <text key={region.name} className="tmap-area" x={region.x} y={region.y} textAnchor="middle" fontSize={13 * inverse}>{region.name.replace(" Governorate", "")}</text>)}
          {view.zoom >= 2.2 && PLACE_LABELS.map(([name, lat, lon]) => { const [x, y] = projectBahrain(lon, lat); return <text key={name} className="tmap-place" x={x + 16 * inverse} y={y - 14 * inverse} fontSize={12 * inverse}>{name}</text> })}
          {terminals.map((t) => {
            const place = SITE_LOCATIONS[t.site]
            if (!place) return null
            const group = siblings[t.site]
            const [cx, cy] = projectBahrain(place.lon, place.lat)
            const index = group.indexOf(t.id)
            const x = cx + ((index - (group.length - 1) / 2) * 25) * inverse
            const look = STATE_LOOK[reportingOf(t)] ?? STATE_LOOK["Never reported"]
            const selected = t.id === selectedId
            return (
              <g key={t.id} className={`tmap-pin ${look.className} ${selected ? "selected" : ""}`} transform={`translate(${x} ${cy}) scale(${inverse})`} tabIndex={0} role="button"
                aria-label={`${t.id}, ${t.site}, ${t.customer}: ${look.word}`} aria-pressed={selected}
                onClick={() => { if (!drag.current?.moved) onSelect(t.id) }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onSelect(t.id) } }}>
                <circle r={selected ? 17 : 13} />
                <text textAnchor="middle" dy="5">{look.shape}</text>
                <title>{`${t.id} · ${t.site} · ${look.word}`}</title>
              </g>
            )
          })}
        </svg>
      </div>
      <ul className="tmap-legend" aria-label="Map key">
        {Object.values(STATE_LOOK).filter((l) => l.className !== "idle").map((l) => <li key={l.word}><span className={`tmap-dot ${l.className}`} aria-hidden="true">{l.shape}</span>{l.word}</li>)}
      </ul>
    </figure>
  )
}
