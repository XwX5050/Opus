const icons = {
  add: "M5 12h14M12 5v14",
  history: "M3 12a9 9 0 1 0 2.5-6.2L3 8m0-5v5h5m4-1v5l3 2",
  bolt: "M13.6 2 3.7 13.4h7.4l-.8 8.5L20.4 10H13Z",
  right: "m9 5 7 7-7 7",
  back: "m15 5-7 7 7 7",
  reset: "M4 4v5h5M4 9a8.5 8.5 0 1 1-.1 6",
  send: "M12 19V5m-6 6 6-6 6 6",
  down: "m6 9 6 6 6-6",
  attach: "M20 11.5 12 19.5a5.65 5.65 0 1 1-8-8l8.5-8.5a3.85 3.85 0 0 1 5.5 5.4L9.5 17A2 2 0 0 1 6.7 14L15 5.8",
  remove: "m6 6 12 12M18 6 6 18",
  stop: "M7 7h10v10H7Z",
  summary: "M4 5h16M4 10h16M4 15h9M4 20h5",
  explain: "M6 17a8 8 0 1 1 3 2l-5 1ZM10 9a2 2 0 1 1 3 2c-1 .7-1 1-1 1.8m0 2.7h.01",
  edit: "M14 5 19 10m-16 11 5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L4 16Z",
  doc: "M6 3h8l5 5v13H5V3Zm7 0v6h6m-10 4h6m-6 4h4",
  selection: "M6 5h12M6 19h12M9 5v14M15 5v14M3 10v4m18-4v4",
  copy: "M9 9h11v12H9zM15 6V3H4v12h2",
  check: "m5 12 5 5 9-10",
  insert: "M4 4h16m-16 16h16M12 8v8m-4-4h8",
  retry: "M3 10a9 9 0 1 1 1 7M3 4v6h6",
  arrow: "M5 12h14m-5-5 5 5-5 5",
};
export type GlyphName = keyof typeof icons;
export default function Glyph({ icon, size = 16 }: { icon: GlyphName; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
      stroke="currentColor" strokeWidth="1.75" fill={icon === "stop" || icon === "bolt" ? "currentColor" : "none"}
      strokeLinejoin="round" strokeLinecap="round">
      <path d={icons[icon]} />
    </svg>
  );
}
