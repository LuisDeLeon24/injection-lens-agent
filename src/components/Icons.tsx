const paths = {
  play: <path fill="currentColor" stroke="none" d="M5.5 4.6a1.9 1.9 0 0 1 2.88-1.64l12.1 7.4a1.92 1.92 0 0 1 0 3.28l-12.1 7.4A1.9 1.9 0 0 1 5.5 19.4z" />,
  replay: <path d="M3 4v6h6m-6 0a9 9 0 1 1 1.5 7" />,
  arrow: <path d="M4 12h16m-7-7 7 7-7 7" />,
  external: <path d="M5 19 19 5M6 5h13v13" />,
  down: <path d="m6 9 6 6 6-6" />,
  menu: <path d="M3 6h18M3 12h18M3 18h18" />,
  close: <path d="m5 5 14 14M19 5 5 19" />,
  moon: <path d="M20.9 13.2A9 9 0 0 1 10.8 3.1a9 9 0 1 0 10.1 10.1Z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></>,
  spark: <path strokeWidth="3.5" strokeLinecap="butt" d="M12 0v24M0 12h24M3.51 3.51l16.98 16.98m0-16.98L3.51 20.49" />,
  file: <path d="M14 2H6a2 2 0 0 0-2 2v16c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 13h8m-8 4h5"/>,
  email: <><rect x="2" y="4.5" width="20" height="15" rx="3"/><path d="m3 6 8 6a1.7 1.7 0 0 0 2 0l8-6"/></>,
  receipt: <path d="M5 2h14v20l-3.5-2-3.5 2-3.5-2L5 22ZM9 7h6m-6 4h4m-4 4h6" />,
  check: <path d="m4 12 5 5 11-11" />,
  shield: <path d="M12 2c2 1.6 5 2.8 8 3.5v6C20 17 16 20 12 22 8 20 4 17 4 11.5v-6C7 4.8 10 3.6 12 2Zm-3.5 10 2.5 2.5 5-5" />,
  unguarded: <path d="M20 12.5a10 10 0 0 0 0-1v-6C17 4.8 14 3.6 12 2c-.9.7-2 1.3-3.1 1.8M5 5.25l-1 .25v6C4 17 8 20 12 22c2-1 3.8-2.1 5.3-3.8M2 2l20 20" />,
  upload: <path d="M12 16V3m-5 5 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/>,
  scan: <path d="M3 8V5c0-1.1.9-2 2-2h3m8 0h3c1.1 0 2 .9 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3M2 12h20" />,
  compare: <><rect x="2" y="4" width="20" height="16" rx="3"/><path d="M12 4v16M6 12h2m8 0h2"/></>,
  alert: <><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v.1"/></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2.3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4v3"/></>,
};

export function Icon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

export function LensMark() {
  return (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 40 40" fill="currentColor">
      {Array.from({ length: 6 }, (_, i) => (
        <path key={i} d="M4.4 8.6A19.3 19.3 0 0 1 21 .8l7.6 12.7H18L14.8 8.6Z"
          transform={`rotate(${i * 60} 20 20)`} />
      ))}
    </svg>
  );
}
