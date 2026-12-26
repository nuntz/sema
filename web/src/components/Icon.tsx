import Archive from "lucide-solid/icons/archive";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import ArrowUp from "lucide-solid/icons/arrow-up";
import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import BellOff from "lucide-solid/icons/bell-off";
import Blend from "lucide-solid/icons/blend";
import Check from "lucide-solid/icons/check";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ChevronUp from "lucide-solid/icons/chevron-up";
import Clock from "lucide-solid/icons/clock";
import Download from "lucide-solid/icons/download";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Expand from "lucide-solid/icons/expand";
import ExternalLink from "lucide-solid/icons/external-link";
import Funnel from "lucide-solid/icons/funnel";
import Hash from "lucide-solid/icons/hash";
import Heart from "lucide-solid/icons/heart";
import ImageIcon from "lucide-solid/icons/image";
import Layers from "lucide-solid/icons/layers";
import Link from "lucide-solid/icons/link";
import Lock from "lucide-solid/icons/lock";
import Menu from "lucide-solid/icons/menu";
import MessageSquare from "lucide-solid/icons/message-square";
import Monitor from "lucide-solid/icons/monitor";
import Moon from "lucide-solid/icons/moon";
import Newspaper from "lucide-solid/icons/newspaper";
import Play from "lucide-solid/icons/play";
import Plus from "lucide-solid/icons/plus";
import RotateCw from "lucide-solid/icons/rotate-cw";
import Search from "lucide-solid/icons/search";
import Send from "lucide-solid/icons/send";
import Settings from "lucide-solid/icons/settings";
import Shrink from "lucide-solid/icons/shrink";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import Sun from "lucide-solid/icons/sun";
import Trash2 from "lucide-solid/icons/trash-2";
import Unplug from "lucide-solid/icons/unplug";
import Upload from "lucide-solid/icons/upload";
import X from "lucide-solid/icons/x";
import ZoomIn from "lucide-solid/icons/zoom-in";
import ZoomOut from "lucide-solid/icons/zoom-out";
import { type JSX, splitProps } from "solid-js";
import { Dynamic } from "solid-js/web";

export type IconSize = 12 | 13 | 14 | 15 | 16 | 18 | 20 | 24;

type SemaRowsProps = JSX.SvgSVGAttributes<SVGSVGElement> & {
  size?: string | number;
  strokeWidth?: string | number;
};

function SemaRows(props: SemaRowsProps) {
  const [local, rest] = splitProps(props, ["size", "strokeWidth", "fill"]);
  return (
    <svg
      {...rest}
      xmlns="http://www.w3.org/2000/svg"
      width={local.size ?? 24}
      height={local.size ?? 24}
      viewBox="0 0 24 24"
      fill={local.fill ?? "none"}
      stroke="currentColor"
      stroke-width={local.strokeWidth ?? 2}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="9" height="7" rx="1" />
      <rect x="14" y="4" width="7" height="7" rx="1" />
      <rect x="3" y="13" width="7" height="7" rx="1" />
      <rect x="12" y="13" width="9" height="7" rx="1" />
    </svg>
  );
}

// The D2 app icon's bars on the 32px favicon grid: the signal bar takes
// currentColor, the others --sema-mark-rows, fading with distance from it.
function SemaMark(props: SemaRowsProps) {
  const [local, rest] = splitProps(props, ["size", "strokeWidth", "fill"]);
  return (
    <svg
      {...rest}
      xmlns="http://www.w3.org/2000/svg"
      width={local.size ?? 24}
      height={local.size ?? 24}
      viewBox="4 4 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect
        x="9"
        y="7"
        width="17"
        height="2"
        rx="1"
        fill="var(--sema-mark-rows, currentColor)"
        opacity=".4"
      />
      <rect
        x="6"
        y="11"
        width="9"
        height="2"
        rx="1"
        fill="var(--sema-mark-rows, currentColor)"
        opacity=".65"
      />
      <rect x="6" y="15" width="20" height="2" rx="1" />
      <rect
        x="17"
        y="19"
        width="9"
        height="2"
        rx="1"
        fill="var(--sema-mark-rows, currentColor)"
        opacity=".65"
      />
      <rect
        x="6"
        y="23"
        width="17"
        height="2"
        rx="1"
        fill="var(--sema-mark-rows, currentColor)"
        opacity=".4"
      />
    </svg>
  );
}

const glyphs = {
  "zoom-in": ZoomIn,
  "zoom-out": ZoomOut,
  expand: Expand,
  "add-feed": Plus,
  archive: Archive,
  "back-to-grid": ArrowLeft,
  boost: ArrowUp,
  bury: ArrowDown,
  check: Check,
  close: X,
  "copy-link": Link,
  "export-opml": Download,
  "feed-fallback": SemaRows,
  "import-opml": Upload,
  keep: Heart,
  "image-match": ImageIcon,
  "chevron-down": ChevronDown,
  "chevron-right": ChevronRight,
  "chevron-up": ChevronUp,
  hash: Hash,
  menu: Menu,
  lock: Lock,
  filter: SlidersHorizontal,
  discussion: MessageSquare,
  more: Ellipsis,
  mute: BellOff,
  newspaper: Newspaper,
  "next-item": ChevronRight,
  "open-original": ExternalLink,
  "previous-item": ChevronLeft,
  play: Play,
  "remove-feed": Trash2,
  retry: RotateCw,
  "scope-filter": Funnel,
  search: Search,
  "sema-mark": SemaMark,
  send: Send,
  settings: Settings,
  // The Dock's Expand: back to the surface it came from, not fullscreen (#219).
  shrink: Shrink,
  // Two shapes that overlap: never Search's magnifier, a Story's layers or Copy link (#151).
  similar: Blend,
  sort: ArrowUpDown,
  stack: Layers,
  "status-broken": Unplug,
  "status-muted": BellOff,
  "status-ok": Check,
  "status-slowed": Clock,
  "theme-dark": Moon,
  "theme-light": Sun,
  "theme-system": Monitor,
} as const;

export type IconName = keyof typeof glyphs;

export function Icon(props: {
  name: IconName;
  size?: IconSize;
  filled?: boolean;
  class?: string;
}) {
  const size = () => props.size ?? 16;
  const fillable = () => props.filled !== undefined;
  const className = () =>
    [
      "icon",
      `icon-${size()}`,
      fillable() ? "icon-fillable" : "",
      props.class ?? "",
    ]
      .filter(Boolean)
      .join(" ");

  return (
    <Dynamic
      component={glyphs[props.name]}
      class={className()}
      size={size()}
      fill={props.filled ? "currentColor" : "none"}
      data-on={fillable() ? String(props.filled) : undefined}
      aria-hidden="true"
    />
  );
}
