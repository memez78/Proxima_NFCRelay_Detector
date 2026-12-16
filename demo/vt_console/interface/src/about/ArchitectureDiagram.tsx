import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Drawer } from "../ui"
import { EDGES, LANES, NODES, STATUS_LABEL, type ArchLane, type ArchNode, type ArchStatus } from "./architecture"
import "./about.css"

// build and delivery sits left of the shop so every connection joins boxes in the same or the next lane, never across a lane
const LANE_ORDER: ArchLane[] = ["build", "shop", "platform", "people"]
const STATUS_ICON: Record<ArchStatus, string> = { exists: "●", partly: "◐", designed: "○", vendor: "?" }

type Line = { id: string; from: string; to: string; label: string; path: string; labelX: number; labelY: number }

// One diagram for the whole product. Choosing a part highlights what it talks to and opens its full explanation in a side panel.
export function ArchitectureDiagram({ renderExtra }: { renderExtra?: (nodeId: string) => React.ReactNode }) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const boxRef = useRef<HTMLDivElement>(null)
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const selected = NODES.find((n) => n.id === selectedId) ?? null

  const connections = useMemo(() => EDGES.filter((e) => e.from === selectedId || e.to === selectedId), [selectedId])
  const neighbourIds = useMemo(() => new Set(connections.flatMap((e) => [e.from, e.to])), [connections])

  // draw each connection from the side of one box to the side of the other
  const measure = useCallback(() => {
    const box = boxRef.current
    if (!box || window.innerWidth < 900) { setLines([]); return }
    const boxRect = box.getBoundingClientRect()
    const rectOf = (id: string) => { const r = nodeRefs.current[id]?.getBoundingClientRect(); return r ? { left: r.left - boxRect.left, right: r.right - boxRect.left, top: r.top - boxRect.top, bottom: r.bottom - boxRect.top } : null }
    const laneOf = (id: string) => LANE_ORDER.indexOf((NODES.find((n) => n.id === id) as ArchNode).lane)
    const next: Line[] = []
    const rowOf = (id: string) => NODES.filter((n) => n.lane === (NODES.find((x) => x.id === id) as ArchNode).lane).findIndex((n) => n.id === id)
    EDGES.forEach((e, k) => {
      const a = rectOf(e.from), b = rectOf(e.to)
      if (!a || !b) return
      const laneFrom = laneOf(e.from), laneTo = laneOf(e.to)
      const id = `${e.from}-${e.to}-${k}`
      if (laneFrom === laneTo) {
        const skipped = Math.abs(rowOf(e.from) - rowOf(e.to)) - 1
        if (skipped <= 0) {
          // neighbours in one lane: a straight line, on the left when going down and on the right when coming back up
          const down = a.top < b.top
          const x = (a.left + a.right) / 2 + (down ? -14 : 14)
          const y1 = down ? a.bottom : a.top, y2 = down ? b.top : b.bottom
          next.push({ id, from: e.from, to: e.to, label: e.label, path: `M ${x} ${y1} L ${x} ${y2}`, labelX: x, labelY: (y1 + y2) / 2 })
        } else {
          // boxes further apart in one lane go round the outside, so the line never crosses a box between them
          const out = 18 + skipped * 16
          const y1 = (a.top + a.bottom) / 2, y2 = (b.top + b.bottom) / 2
          next.push({ id, from: e.from, to: e.to, label: e.label, path: `M ${a.right} ${y1} C ${a.right + out} ${y1}, ${b.right + out} ${y2}, ${b.right} ${y2}`, labelX: a.right + out + 4, labelY: (y1 + y2) / 2 })
        }
      } else {
        const right = laneFrom < laneTo
        const x1 = right ? a.right : a.left, x2 = right ? b.left : b.right
        const spread = (k % 3 - 1) * 7
        const y1 = (a.top + a.bottom) / 2 + spread, y2 = (b.top + b.bottom) / 2 + spread
        const mid = (x1 + x2) / 2
        next.push({ id, from: e.from, to: e.to, label: e.label, path: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`, labelX: mid, labelY: (y1 + y2) / 2 })
      }
    })
    setLines(next)
  }, [])

  useLayoutEffect(() => { measure() }, [measure])
  // measure again once the fonts are in and whenever a part is chosen, so the lines always meet the boxes
  useEffect(() => { document.fonts?.ready.then(measure); measure() }, [measure, selectedId])
  useEffect(() => {
    window.addEventListener("resize", measure)
    const observer = new ResizeObserver(measure)
    if (boxRef.current) observer.observe(boxRef.current)
    return () => { window.removeEventListener("resize", measure); observer.disconnect() }
  }, [measure])

  const nodeTitle = (id: string) => (NODES.find((n) => n.id === id) as ArchNode).title
  const receivesFrom = connections.filter((e) => e.to === selectedId)
  const sendsTo = connections.filter((e) => e.from === selectedId)

  return (
    <div className="arch">
      <ul className="arch-key" aria-label="What the symbols mean">
        {(Object.keys(STATUS_LABEL) as ArchStatus[]).map((s) => <li key={s}><span className={`arch-dot ${s}`} aria-hidden="true">{STATUS_ICON[s]}</span>{STATUS_LABEL[s]}</li>)}
      </ul>

      <div className="arch-board" ref={boxRef}>
        <svg className="arch-lines" aria-hidden="true">
          <defs>
            <marker id="arch-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1L9 5L1 9z" /></marker>
          </defs>
          {lines.map((line) => {
            const active = line.from === selectedId || line.to === selectedId
            const mainPath = EDGES.find((e) => `${e.from}-${e.to}` === line.id.replace(/-\d+$/, ""))?.main
            // nothing selected: only the main path is drawn. A part selected: only its own connections are drawn.
            if (selectedId ? !active : !mainPath) return null
            return (
              <g key={line.id} className={active ? "on" : "idle"}>
                <path d={line.path} markerEnd="url(#arch-arrow)" />
                {active && <text x={line.labelX} y={line.labelY - 6} textAnchor="middle">{line.label}</text>}
              </g>
            )
          })}
        </svg>
        {LANE_ORDER.map((lane) => (
          <section className="arch-lane" key={lane} aria-label={LANES[lane]}>
            <h3>{LANES[lane]}</h3>
            {NODES.filter((n) => n.lane === lane).map((n) => (
              <button key={n.id} type="button" ref={(el) => { nodeRefs.current[n.id] = el }}
                className={`arch-node ${n.status} ${n.id === selectedId ? "selected" : neighbourIds.has(n.id) ? "linked" : ""}`}
                aria-pressed={n.id === selectedId} aria-haspopup="dialog" onClick={() => setSelectedId(n.id)}>
                <span className={`arch-dot ${n.status}`} aria-hidden="true">{STATUS_ICON[n.status]}</span>
                <span><b>{n.title}</b><small>{n.short}</small></span>
                <span className="sr-only">{STATUS_LABEL[n.status]}</span>
              </button>
            ))}
          </section>
        ))}
      </div>

      {selected && (
        <Drawer wide onClose={() => setSelectedId(null)} title={selected.title}
          eyebrow={<span className={`arch-status ${selected.status}`}><span aria-hidden="true">{STATUS_ICON[selected.status]}</span> {STATUS_LABEL[selected.status]}</span>}>
          <p className="arch-lead">{selected.purpose}</p>
          <dl className="arch-dl">
            <div><dt>How it works</dt><dd>{selected.how}</dd></div>
            <div><dt>Data flow</dt><dd>
              <b>Receives:</b> {selected.dataIn.join("; ")}.<br />
              <b>Sends:</b> {selected.dataOut.join("; ")}.
              {(receivesFrom.length > 0 || sendsTo.length > 0) && (
                <span className="arch-links">
                  {receivesFrom.map((e) => <button type="button" key={`in-${e.from}-${e.label}`} className="text-btn" onClick={() => setSelectedId(e.from)}>from {nodeTitle(e.from)}: {e.label}</button>)}
                  {sendsTo.map((e) => <button type="button" key={`out-${e.to}-${e.label}`} className="text-btn" onClick={() => setSelectedId(e.to)}>to {nodeTitle(e.to)}: {e.label}</button>)}
                </span>
              )}
            </dd></div>
            <div><dt>Depends on</dt><dd><ul>{selected.depends.map((d) => <li key={d}>{d}</li>)}</ul></dd></div>
            <div><dt>What has to be installed or connected</dt><dd>{selected.physical}</dd></div>
            <div><dt>Where it stands</dt><dd>{selected.current}</dd></div>
            <div><dt>Next for a pilot</dt><dd>{selected.remaining}</dd></div>
          </dl>
          {renderExtra?.(selected.id)}
        </Drawer>
      )}
    </div>
  )
}
