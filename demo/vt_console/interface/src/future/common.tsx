import { useRef } from "react"
import { Icon } from "../ui"

// The four status words used on every future page. Never green for designed things.
export type FutureStatus = "Working today" | "Designed, sample data" | "Needs vendor or credentials" | "Not measured"

const STATUS_CLASS: Record<FutureStatus, string> = {
  "Working today": "working",
  "Designed, sample data": "designed",
  "Needs vendor or credentials": "needs",
  "Not measured": "notmeasured",
}

export function FutureStatusTag({ value }: { value: FutureStatus }) {
  return <span className={`future-status ${STATUS_CLASS[value]}`}>{value}</span>
}

// Persistent banner at the top of every future page.
// The sample statement now sits in one place, the strip under the top bar (App.tsx), so this page-level copy draws nothing.
export function SampleBanner() {
  return null
}
// Small dashed-outline tag. Neutral text, never purple text.
export function SampleTag() {
  return <span className="sample-tag" title="Made-up example row">Sample</span>
}

// Every future page ends with this panel instead of a roadmap page.
// The old "Depends on" panels were taken out: they added text without helping the user.
export function DependsOn(_props: { items: string[] }) {
  return null
}

export interface TabItem { id: string; label: string }

// Simple tablist with arrow-key support. The page shows the matching panel itself.
export function TabBar({ tabs, active, onChange, label }: { tabs: TabItem[]; active: string; onChange: (id: string) => void; label: string }) {
  const listRef = useRef<HTMLDivElement>(null)

  function handleKey(event: React.KeyboardEvent, index: number) {
    let nextIndex = index
    if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length
    else return
    event.preventDefault()
    onChange(tabs[nextIndex].id)
    const buttons = listRef.current?.querySelectorAll("button")
    buttons?.[nextIndex]?.focus()
  }

  return (
    <div className="tabs" role="tablist" aria-label={label} ref={listRef}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`tab-${tab.id}`}
          aria-selected={active === tab.id}
          aria-controls={`panel-${tab.id}`}
          tabIndex={active === tab.id ? 0 : -1}
          className={active === tab.id ? "on" : ""}
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => handleKey(event, index)}
        >{tab.label}</button>
      ))}
    </div>
  )
}
