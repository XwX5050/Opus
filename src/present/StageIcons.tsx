const paths = {
  contents: "M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
  book: "M12 6Q8 3 2.5 4v15q5.5-1 9.5 2 4-3 9.5-2V4Q16 3 12 6v15",
  talk: "M3 4h18v13H3zM8 21l4-4 4 4M12 17v4",
  more: "M4 12h1m6 0h1m6 0h1",
  close: "M6 6l12 12M18 6 6 18",
  previous: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  full: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  theme: "M12 3a9 9 0 1 0 9 9A9 9 0 0 1 12 3Z",
  focus: "M5 5h14M2 12h20M5 19h14",
  notes: "M4 4h16v11l-5 5H4ZM15 20v-5h5M8 8h8M8 12h5",
  laser: "M12 2v4m0 12v4M2 12h4m12 0h4M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
  pen: "M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4",
  undo: "M3 11l5-5m-5 5 5 5m-5-5h11q7 0 7 8",
  clear: "M4 6h16M9 3h6m-9 3 1 15h10l1-15M10 10v7m4-7v7",
  screen: "M2 5h15v11H2zM8 19h4M20 8h2v12h-7",
  help: "M3 5h18v14H3ZM6 9h.2m3.8 0h.2m3.8 0h.2m3.8 0h.1M6 12h.2m3.8 0h.2m3.8 0h.2m3.8 0h.1M9 15h6",
  swap: "M3 8h18l-5-5M21 16H3l5 5",
  compare: "M2 5h20v14H2zM12 5v14",
  zoom: "M16 16l5 5M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0M7 10h6M10 7v6",
  start: "M5 5v14M19 5l-10 7 10 7Z",
};

export type StageGlyph = keyof typeof paths;

export function StageIcon({ name }: { name: StageGlyph }) {
  return (
    <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
