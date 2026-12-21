const paths: Record<string, string> = {
  bold: 'M6 3h7a4.5 4.5 0 0 1 0 9H6zm0 9h8a4.5 4.5 0 0 1 0 9H6z',
  italic: 'M10 4h9m-14 16h9m-5 0 6-16',
  heading: 'M5 4v16M19 4v16M5 12h14',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
  quote: 'M4 13h6V6H3v7q0 4 5 6M15 13h6V6h-7v7q0 4 5 6',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15m-9 4v7m4-7v7',
  link: 'M10 14l4-4M7 11l-2 2a4 4 0 0 0 6 6l2-2m4-4 2-2a4 4 0 0 0-6-6l-2 2',
  timeline: 'M3 5v14m7-14h11m-11 7h6m-6 7h11M6 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  return: 'M4 10a8 8 0 1 1 2 8M4 4v6h6M12 8v5l3 2',
  next: 'M4 12h16m-7-7 7 7-7 7',
  save: 'M4 3h12l5 5v13H3V3zM8 3v6h8V3M7 21v-8h10v8',
  types: 'M12 2 2 7l10 5 10-5zM2 12l10 5 10-5M2 17l10 5 10-5',
  book: 'M5 18V5q0-2 2-2h12v18H7a2 2 0 0 1 0-4h12M9 7h6',
  snapshot: 'M2 7h5l2-3h6l2 3h5v13H2zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  edit: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  upload: 'M12 16V3m-6 6 6-6 6 6M3 15v6h18v-6',
  map: 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0',
  shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5z',
  gem: 'M2 9l5-6h10l5 6-10 12zM2 9h20M12 3L8 9l4 12 4-12z',
  calendar: 'M3 5h18v16H3zM3 10h18M8 3v4m8-4v4',
  'map-pin': 'M20 10q0 5-8 12-8-7-8-12a8 8 0 0 1 16 0M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  'book-open': 'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5q-6-2-10 1v15',
  'sticky-note': 'M4 3h16v12l-6 6H4zM14 21v-6h6M8 8h8m-8 4h4',
  sidebar: 'M3 4h18v16H3zM9 4v16',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  settings:
    'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0m7 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  shrink: 'M9 3v6H3m18 0h-6V3M3 15h6v6m6 0v-6h6',
  close: 'M5 5l14 14M5 19 19 5',
  plus: 'M5 12h14M12 5v14',
  down: 'M6 9l6 6 6-6',
  end: 'M4 12h11m-4-4 4 4-4 4M19 5v14',
  sparkles: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8zM5 2l.6 1.4L7 4l-1.4.6L5 6l-.6-1.4L3 4l1.4-.6z',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  eye: 'M2 12q4-7 10-7t10 7q-4 7-10 7T2 12m13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  check: 'M4 12l5 5L20 6',
  undo: 'M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4',
  redo: 'M15 14l5-5-5-5m5 5H9a5 5 0 0 0 0 10h4',
  keyboard: 'M2 6h20v12H2zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  palette: 'M12 3a9 9 0 0 0 0 18c1.5 0 2-1 2-2s-1-2 0-3 3 0 5-1 2-3 2-4a9 9 0 0 0-9-8M7.5 11h.01M10 7h.01M15 7h.01',
  database: 'M4 5c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3m0 0v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
};
export function Icon({ name }: { name: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? paths['sticky-note']} />
    </svg>
  );
}
