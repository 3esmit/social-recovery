import type { ReactNode } from 'react'

const paths = {
  key: <><circle cx="15.5" cy="8.5" r="5"/><path d="M12 12 3 21v-4l6-6"/><circle cx="17" cy="7" r=".7"/></>,
  shield: <><path d="m12 2 8 3v6c0 5-3.4 8.4-8 11-4.6-2.6-8-6-8-11V5z"/><path d="m8.5 11.5 2.5 2.5 4.5-4.5"/></>,
  friends: <><circle cx="12" cy="9" r="3"/><path d="M7 19v-1a5 5 0 0 1 10 0v1H7Z"/><circle cx="12" cy="3" r="1.25"/><circle cx="4" cy="11" r="1.5"/><circle cx="20" cy="11" r="1.5"/></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  success: <><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,
  warning: <><path d="m12 3 10 17H2L12 3Z"/><path d="M12 9v4m0 3h.01"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></>,
  error: <><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/></>,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 5V3H4v13h2"/></>,
  upload: <path d="M12 16V3m-5 5 5-5 5 5M4 15v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5"/>,
  download: <path d="M12 3v13m-5-5 5 5 5-5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  link: <><path d="m10 13 4-4m-6 2-3 3a3.5 3.5 0 0 0 5 5l3-3m-2-8 3-3a3.5 3.5 0 0 1 5 5l-3 3"/></>,
  eye: <><path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></>,
  wallet: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18m0 3h-6v4h6m-4-2h.01"/></>,
  file: <path d="M6 3h8l4 4v14H6ZM14 3v5h4M9 12h6m-6 4h6"/>,
  arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  back: <path d="M20 12H5m6-6-6 6 6 6"/>,
  chevron: <path d="m6 9 6 6 6-6"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  trash: <><path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></>,
  skip: <path d="m4 6 7 6-7 6V6Zm8 0 7 6-7 6V6Zm9 0v12"/>,
  brand: <><circle cx="12" cy="12" r="10" strokeWidth="1"/><path d="M13 13 8 18H6v-2l4.5-4.5A3.5 3.5 0 1 1 13 13Z"/><circle cx="14" cy="9.2" r=".4"/>{[[12,2],[19,5],[22,12],[19,19],[12,22],[5,19],[2,12],[5,5]].map(([x,y]) => <circle key={x + ',' + y} cx={x} cy={y} r="1.3" fill="currentColor"/>)}</>,
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof paths

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" focusable="false">
    {paths[name]}
  </svg>
}
