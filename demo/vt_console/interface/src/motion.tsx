import { useEffect, useState } from "react"

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches

// A number that counts up to its value when the page opens. With reduced motion it shows the final value at once.
export function useCountUp(target: number, durationMs = 800) {
  const [shown, setShown] = useState(reducedMotion() ? target : 0)
  useEffect(() => {
    if (reducedMotion()) { setShown(target); return }
    let frame = 0
    const start = performance.now()
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / durationMs)
      const eased = 1 - Math.pow(1 - progress, 3)
      setShown(Math.round(target * eased))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target, durationMs])
  return shown
}

export function Count({ value }: { value: number }) {
  return <>{useCountUp(value)}</>
}

// A ring that fills to value out of total. The number or text goes in the middle. The text label says what the ring shows.
export function Ring({ value, total, tone = "violet", size = 84, label, children }: { value: number; total: number; tone?: "red" | "amber" | "teal" | "violet" | "blue"; size?: number; label: string; children?: React.ReactNode }) {
  const [filled, setFilled] = useState(reducedMotion())
  useEffect(() => { if (reducedMotion()) return; const id = requestAnimationFrame(() => setFilled(true)); return () => cancelAnimationFrame(id) }, [])
  const stroke = size > 120 ? 11 : 7
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const share = total > 0 ? Math.min(1, value / total) : 0
  return (
    <span className={`ring ${tone}`} style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ring-track" cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} />
        <circle className="ring-fill" cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={circumference} strokeDashoffset={filled ? circumference * (1 - share) : circumference} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="ring-center">{children}</span>
    </span>
  )
}
