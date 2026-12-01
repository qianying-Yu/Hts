import React from 'react'

/** SF-Symbols-ish line icons, inlined so every window stays self-contained. */
export type IconName =
  | 'shortcuts'
  | 'translate'
  | 'ocr'
  | 'general'
  | 'about'
  | 'copy'
  | 'check'
  | 'speaker'
  | 'retry'
  | 'close'
  | 'swap'
  | 'pin'

const SHAPES: Record<IconName, React.ReactNode> = {
  shortcuts: <path d="M9 7a2 2 0 1 0-2 2h10a2 2 0 1 0-2-2v10a2 2 0 1 0 2-2H7a2 2 0 1 0 2 2V7Z" />,
  translate: (
    <>
      <path d="M2.4 18.5 5.8 9l3.4 9.5M3.6 15.4h4.4" />
      <path d="M12.6 4.5h8.6M16.9 4.5v3.2c0 4-1.3 7.4-3.6 9.9M13.6 11.4c1.6 3.3 4 5.7 7.4 7.1" />
    </>
  ),
  ocr: (
    <>
      <path d="M4 8V5.6A1.6 1.6 0 0 1 5.6 4H8M16 4h2.4A1.6 1.6 0 0 1 20 5.6V8M20 16v2.4a1.6 1.6 0 0 1-1.6 1.6H16M8 20H5.6A1.6 1.6 0 0 1 4 18.4V16" />
      <path d="M8 12h8" />
    </>
  ),
  general: (
    <>
      <path d="M4 7.5h9M17.5 7.5H20M4 16.5h2.5M11 16.5h9" />
      <circle cx="15" cy="7.5" r="2.2" />
      <circle cx="8.5" cy="16.5" r="2.2" />
    </>
  ),
  about: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11.2v5.2M12 7.8h.01" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.6" />
      <path d="M15.5 8.5V6.4A2.4 2.4 0 0 0 13.1 4H6.4A2.4 2.4 0 0 0 4 6.4v6.7a2.4 2.4 0 0 0 2.4 2.4h2.1" />
    </>
  ),
  check: <path d="M5 12.6 9.4 17 19 7.2" />,
  speaker: (
    <>
      <path d="M4 9.2v5.6h3.6L12 18.6V5.4L7.6 9.2H4Z" />
      <path d="M15.4 9.4a4 4 0 0 1 0 5.2M18 7a7.4 7.4 0 0 1 0 10" />
    </>
  ),
  retry: (
    <>
      <path d="M20 11.4a8 8 0 1 1-2.4-5.7" />
      <path d="M20 4.4v5h-5" />
    </>
  ),
  close: <path d="M6.2 6.2 17.8 17.8M17.8 6.2 6.2 17.8" />,
  swap: <path d="M4 8.5h14.5l-3.2-3.2M20 15.5H5.5l3.2 3.2" />,
  pin: (
    <>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </>
  )
}

export function Icon({
  name,
  size = 16,
  className = ''
}: {
  name: IconName
  size?: number
  className?: string
}): React.ReactElement {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {SHAPES[name]}
    </svg>
  )
}
