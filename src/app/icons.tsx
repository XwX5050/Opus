/**
 * Inline SVG icons (Lucide-style: 24 viewBox, 2px strokes, round caps).
 * Decorative-only: every icon is aria-hidden and sized to 20px; the
 * accessible name lives on the button wrapping it. Strokes follow
 * currentColor, so both themes come from the surrounding text color.
 */

const iconProps = {
  xmlns: "http://www.w3.org/2000/svg",
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export const PanelLeftIcon = () => (
  <svg {...iconProps} width={16} height={16}>
    <rect
      data-panel-fill=""
      x="3"
      y="3"
      width="6"
      height="18"
      rx="2"
      fill="currentColor"
      stroke="none"
      opacity="0"
    />
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <line data-panel-divider="" x1="9" y1="3" x2="9" y2="21" />
  </svg>
);

// The open shoulder of the speech bubble leaves room for a four-point
// glint. Rounded eyes keep the face legible at the rail's native size.
export const AssistantIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...iconProps} width={size} height={size} strokeWidth={1.85}>
    <path d="M12.3 4.8H8a5.5 5.5 0 0 0-5.5 5.5v3.1c0 2.1 1.1 3.8 2.9 4.8l-.6 3.3 4.7-2.4h5.7a5.5 5.5 0 0 0 5.5-5.5v-2.2" />
    <path d="M8.8 10.8v2.5m5.1-2.5v2.5" strokeWidth={2.35} />
    <path d="M18.6.8c.7 3.3 1.5 4.2 4.6 4.9-3.1.7-3.9 1.5-4.6 4.7-.7-3.2-1.6-4-4.7-4.7 3.1-.7 4-1.6 4.7-4.9Z"
      fill="currentColor" strokeWidth={0.65} />
  </svg>
);

export const BookOpenIcon = () => (
  <svg {...iconProps} data-view-icon="book">
    <path d="M12 7v14" />
    <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
  </svg>
);

export const PencilLineIcon = () => (
  <svg {...iconProps} data-view-icon="pencil">
    <path d="M12 20h9" />
    <path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z" />
    <path d="m15 5 3 3" />
  </svg>
);

export const TranslateIcon = () => (
  <svg {...iconProps} data-translate-icon>
    <g data-translate-part="left">
      <path d="m5 8 6 6" />
      <path d="m4 14 6-6 2-3" />
      <path d="M2 5h12" />
      <path d="M7 2h1" />
    </g>
    <g data-translate-part="right">
      <path d="m22 22-5-10-5 10" />
      <path d="M14 18h6" />
    </g>
  </svg>
);

const outlineIconProps = {
  xmlns: "http://www.w3.org/2000/svg",
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

export const PresentationIcon = () => (
  <svg {...iconProps}>
    <path d="M2 3h20M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3M7 21l5-5 5 5" />
  </svg>
);

export const MoreHorizontalIcon = () => (
  <svg {...iconProps} fill="currentColor" stroke="none">
    <circle cx="4.5" cy="12" r="1.85" />
    <circle cx="12" cy="12" r="1.85" />
    <circle cx="19.5" cy="12" r="1.85" />
  </svg>
);

export const ListTreeIcon = () => (
  <svg {...iconProps}>
    <path d="M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13" />
  </svg>
);

export const PanelRightIcon = () => (
  <svg {...iconProps} width={16} height={16}>
    <rect
      data-panel-fill=""
      x="15"
      y="3"
      width="6"
      height="18"
      rx="2"
      fill="currentColor"
      stroke="none"
      opacity="0"
    />
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <line data-panel-divider="" x1="15" y1="3" x2="15" y2="21" />
  </svg>
);

export const CollapseAllIcon = () => (
  <svg {...outlineIconProps}>
    <path data-chevron="top" d="m6 5 6 4 6-4" />
    <path data-chevron="bottom" d="m6 19 6-4 6 4" />
  </svg>
);

export const FileTextIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
    <path d="M10 9H8" />
    <path d="M16 13H8" />
    <path d="M16 17H8" />
  </svg>
);

export const SettingsIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const FolderIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
  </svg>
);

export const ExpandAllIcon = () => (
  <svg {...outlineIconProps}>
    <path data-chevron="top" d="m6 9 6-4 6 4" />
    <path data-chevron="bottom" d="m6 15 6 4 6-4" />
  </svg>
);

export const DisclosureChevronIcon = () => (
  <svg
    {...outlineIconProps}
    width="14"
    height="14"
    viewBox="0 0 16 16"
  >
    <path d="m6 4 4 4-4 4" />
  </svg>
);

export const SearchIcon = ({ size = 14 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

export const SunIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.66 6.34l1.41-1.41" />
  </svg>
);

export const InfoIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </svg>
);

export const MoonIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
  </svg>
);

export const MonitorIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <rect width="20" height="14" x="2" y="3" rx="2" />
    <path d="M8 21h8" />
    <path d="M12 17v4" />
  </svg>
);

export const QuickSwitchIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <path d="M14 2v6h6" />
    <circle cx="11.25" cy="13.25" r="2.75" />
    <path d="m13.25 15.25 2.5 2.5" />
  </svg>
);

export const BookmarkIcon = ({ size = 16, filled = false }: { size?: number; filled?: boolean }) => (
  <svg {...outlineIconProps} width={size} height={size}>
    <path fill={filled ? "currentColor" : "none"}
      d="M6 21a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v15a1 1 0 0 1-1.55.83L12 17.2l-5.45 3.63A1 1 0 0 1 6 21Z" />
  </svg>
);
