import React, { useRef, useState, useEffect } from 'react'
import { ResponsiveContainer } from 'recharts'

/**
 * Jsdom-safe Recharts ResponsiveContainer wrapper.
 * Falls back to explicit dimensions when container clientWidth is 0 (e.g. jsdom unit tests)
 * so charts render cleanly without zero-dimension warnings.
 */
export default function ChartContainer({ height = 240, minWidth = 300, children, className = '' }) {
  const hostRef = useRef(null)
  const [hasBox, setHasBox] = useState(false)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const check = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        setHasBox(true)
      }
    }
    check()
  }, [])

  return (
    <div
      ref={hostRef}
      className={`chart-responsive-host ${className}`}
      style={{ width: '100%', height, minHeight: height, minWidth }}
    >
      <ResponsiveContainer
        width="100%"
        height={height}
        initialDimension={hasBox ? undefined : { width: 720, height }}
      >
        {children}
      </ResponsiveContainer>
    </div>
  )
}
