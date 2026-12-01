import React, { useId } from 'react'

/** Original geometric H artwork, inlined so every window is self-contained. */
export function HLogo({
  size = 22,
  className = ''
}: {
  size?: number
  className?: string
}): React.ReactElement {
  const rawId = useId().replace(/:/g, '')
  const id = (name: string) => `${name}-${rawId}`
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 1024 1024" aria-label="Hts">
      <defs>
        <linearGradient id={id('bg')} x1="0" y1="0" x2="1024" y2="1024" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#141D31" />
          <stop offset="0.55" stopColor="#1B2540" />
          <stop offset="1" stopColor="#0A0E1A" />
        </linearGradient>
        <linearGradient id={id('h')} x1="250" y1="300" x2="780" y2="720" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3BE9C1" />
          <stop offset="0.46" stopColor="#5C8DFF" />
          <stop offset="1" stopColor="#B672FF" />
        </linearGradient>
        <linearGradient id={id('edge')} x1="60" y1="60" x2="960" y2="960" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#A6BCFF" stopOpacity="0.6" />
          <stop offset="1" stopColor="#B672FF" stopOpacity="0.15" />
        </linearGradient>
      </defs>
      <rect x="32" y="32" width="960" height="960" rx="232" fill={`url(#${id('bg')})`} />
      <rect
        x="34" y="34" width="956" height="956" rx="230"
        fill="none" stroke={`url(#${id('edge')})`} strokeWidth="4"
      />
      <g fill={`url(#${id('h')})`}>
        <path d="M328 248 L400 248 L400 728 L352 776 L280 776 L280 296 Z" />
        <path d="M672 248 L744 248 L744 728 L696 776 L624 776 L624 296 Z" />
        <path d="M400 470 L624 424 L624 548 L400 594 Z" />
      </g>
      <rect x="352" y="846" width="320" height="8" rx="4" fill={`url(#${id('h')})`} opacity="0.8" />
    </svg>
  )
}
