import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Turn } from "./useConversations";

const count = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
const tokens = (value: number) => compact.format(value).replace("K", "k");

function windowShare(ratio: number) {
  // Round once so the two labels agree, including at half percentages.
  const used = Math.round(ratio * 100);
  if (used === 0 && ratio > 0) return "<1% 已用（剩余 >99%）";
  if (used === 100 && ratio < 1) return ">99% 已用（剩余 <1%）";
  return `${used}% 已用（剩余 ${100 - used}%）`;
}

interface Props {
  host: RefObject<HTMLDivElement | null>;
  turn?: Pick<Turn, "usage" | "previousUsage" | "status">;
  blocked: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function ContextMeter({ host, turn, blocked, onOpenChange }: Props) {
  const [open, setOpen] = useState<"peek" | "pinned" | null>(null);
  useLayoutEffect(() => {
    if (!open || blocked) return;
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [open, blocked, onOpenChange]);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const usage = turn?.usage ?? turn?.previousUsage;
  const retained = !!usage && !turn?.usage;
  const active = turn?.status === "streaming";
  const limit = usage?.contextWindow;
  const ratio = usage && limit ? Math.min(1, usage.usedTokens / limit) : undefined;
  // A CLI can publish token counts at message_start and capacity only
  // at completion. Never divide a new count by an old capacity.
  const prior = turn?.previousUsage;
  const arc = ratio ?? (active && prior?.contextWindow
    ? Math.min(1, prior.usedTokens / prior.contextWindow) : undefined);
  const pendingLimit = ratio === undefined && arc !== undefined;
  const fraction = ratio === undefined ? "" : ratio > 0 && ratio < .001 ? "<0.1%"
    : ratio < 1 && ratio > .999 ? ">99.9%" : percent.format(ratio);
  const exact = usage ? "已用 " + count.format(usage.usedTokens) + " 标记，"
    + (limit ? "共 " + count.format(limit) : "总容量未知") : "";
  const note = !turn ? "发送消息后可查看接口返回的用量"
    : !usage ? (active ? "等待本次请求的统计" : "接口未返回上下文用量")
    : retained ? (active ? "最近统计（等待更新）" : "最近统计（本次未返回）")
    : pendingLimit ? "本次请求，圆环显示上次占比"
    : active ? "本次请求" : "上次请求";
  const peek = () => {
    if (blocked || host.current?.querySelector('.assistant-model-button[aria-expanded="true"]')) return;
    setOpen(previous => previous ?? "peek");
  };
  useEffect(() => {
    if (blocked) setOpen(null);
    if (!open || blocked) return;
    const outside = (event: PointerEvent) => {
      if (!button.current?.contains(event.target as Node)) setOpen(null);
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", dismiss, true);
    };
  }, [open, blocked]);

  return <>
    <button type="button" className="assistant-context-meter" ref={button}
      aria-label={["上下文用量", fraction, exact, note].filter(Boolean).join("，")}
      aria-expanded={!!open} aria-controls={open ? id : undefined}
      onPointerEnter={event => { if (event.pointerType === "mouse") peek(); }}
      onPointerLeave={() => setOpen(state => state === "peek" ? null : state)}
      onFocus={event => { if (event.currentTarget.matches(":focus-visible")) peek(); }}
      onBlur={() => setOpen(null)}
      onClick={() => { if (!blocked) setOpen(state => state === "pinned" ? null : "pinned"); }}>
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
        strokeWidth="2.4" aria-hidden="true">
        <circle className="assistant-context-track" cx="10" cy="10" r="7.5"
          strokeDasharray={arc === undefined ? "3.9 2" : undefined} />
        {arc !== undefined && <circle className="assistant-context-fill" cx="10" cy="10" r="7.5"
          pathLength="100" strokeDasharray="100" strokeDashoffset={100 - arc * 100}
          transform="rotate(-90 10 10)" />}
      </svg>
    </button>
    {open && !blocked && (
      <div role="tooltip" className="assistant-context-info" id={id}>
        <div>{retained ? note : pendingLimit ? "圆环显示上次占比" : "背景信息窗口："}</div>
        {usage ? <>
          <p>{ratio === undefined ? "总容量未知" : windowShare(ratio)}</p>
          <p>已用 {tokens(usage.usedTokens)} 标记{limit ? "，共 " + tokens(limit) : ""}</p>
        </> : <p>{note}</p>}
      </div>
    )}
  </>;
}
