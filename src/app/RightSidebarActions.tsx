import { useState, type MouseEventHandler, type ReactNode } from "react";
import { ToolHint } from "../workspace/FileTools";
import {
  AssistantIcon, BookOpenIcon, ListTreeIcon, MoreHorizontalIcon, PencilLineIcon,
  PresentationIcon, TranslateIcon,
} from "./icons";

interface ActionProps {
  label: string;
  className: string;
  pressed: boolean;
  disabled?: boolean;
  hint?: string;
  onClick: MouseEventHandler<HTMLButtonElement>;
  children: ReactNode;
}

function HeaderAction({ label, hint, className, pressed, disabled, onClick, children }: ActionProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return <>
    <button type="button" className={"icon-button " + className}
      aria-label={label} aria-pressed={pressed} disabled={disabled}
      onPointerEnter={e => { if (e.pointerType === "mouse") setAnchor(e.currentTarget); }}
      onPointerLeave={() => setAnchor(null)}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setAnchor(e.currentTarget); }}
      onBlur={() => setAnchor(null)}
      onClick={event => { setAnchor(null); onClick(event); }}>
      {children}
    </button>
    <ToolHint anchor={disabled ? null : anchor} label={hint ?? label} />
  </>;
}

interface RightSidebarActionsProps {
  assistant: boolean;
  translationLabel: string;
  translated: boolean;
  translating: boolean;
  presenting: boolean;
  onOutline(): void;
  onAssistant(): void;
  onTranslate(): void;
  onPresent(selected: boolean): void;
}

export function RightSidebarActions({
  assistant, translationLabel, translated, translating, presenting,
  onOutline, onAssistant, onTranslate, onPresent,
}: RightSidebarActionsProps) {
  return (
    <div className="right-sidebar-actions" role="group" aria-label="右侧栏工具">
      <HeaderAction className="translate-toggle" label={translationLabel}
        pressed={translated} onClick={onTranslate}>
        <TranslateIcon />
      </HeaderAction>
      <HeaderAction className="presentation-toggle" label="演示模式"
        hint="演示模式 · 按住 Shift 点击可演示选区"
        disabled={translating} pressed={presenting} onClick={event => onPresent(event.shiftKey)}>
        <PresentationIcon />
      </HeaderAction>
      <HeaderAction className="outline-title-button" label="大纲" pressed={!assistant} onClick={onOutline}>
        <ListTreeIcon />
      </HeaderAction>
      <HeaderAction className="header-assistant-toggle" label="AI 助手" pressed={assistant} onClick={onAssistant}>
        <AssistantIcon />
      </HeaderAction>
    </div>
  );
}

interface DocumentViewActionsProps {
  reading: boolean;
  translated: boolean;
  menuOpen: boolean;
  onToggleReading(): void;
  onMenu(anchor: HTMLButtonElement): void;
}

export function DocumentViewActions({
  reading, translated, menuOpen, onToggleReading, onMenu,
}: DocumentViewActionsProps) {
  return (
    <div className="document-view-actions" role="group" aria-label="文档操作">
      <button type="button" className="icon-button view-mode-toggle"
        aria-pressed={reading} aria-label={reading ? "阅读模式" : "编辑模式"}
        title={translated ? "译文为只读" : reading ? "切换到编辑模式" : "切换到阅读模式"}
        disabled={translated} onClick={onToggleReading}>
        {reading ? <PencilLineIcon /> : <BookOpenIcon />}
      </button>
      <button type="button" className="icon-button document-more"
        aria-label="更多文档操作" title="更多文档操作" aria-haspopup="menu" aria-expanded={menuOpen}
        onPointerDown={event => { if (menuOpen) event.stopPropagation(); }}
        onClick={event => onMenu(event.currentTarget)}>
        <MoreHorizontalIcon />
      </button>
    </div>
  );
}
