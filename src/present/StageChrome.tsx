import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StageIcon, type StageGlyph } from "./StageIcons";
import type { StageNavigation } from "./useStageNavigation";
import type { InkTool } from "./InkLayer";

export type Panel = "options" | "contents" | "shortcuts" | "compare" | null;
export type Action = "exit" | "start" | "read" | "talk" | "mode" | "options" |
  "previous" | "next" | "prevTopic" | "nextTopic" | "end" | "contents" |
  "full" | "theme" | "smaller" | "larger" | "reset" | "focus" | "notes" |
  "laser" | "pen" | "undo" | "clear" | "swap" | "compare" | "screen" | "shortcuts";

export function actionForKey(key: string, shift: boolean): Action | undefined {
  if (key === " ") return shift ? "previous" : "next";
  const shortcuts: Record<string, Action> = {
    m: "mode", g: "contents", f: "full", t: "theme", n: "notes",
    l: "laser", p: "pen", b: "compare", v: "swap", "?": "shortcuts",
    arrowright: "next", arrowdown: "next", arrowleft: "previous", arrowup: "previous",
    home: "start", end: "end", pagedown: "nextTopic", pageup: "prevTopic",
    "+": "larger", "=": "larger", "-": "smaller", "0": "reset",
  };
  return shortcuts[key.toLowerCase()];
}

export function cycleFocus(layer: HTMLElement, backward: boolean) {
  const items = [...layer.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), textarea, [tabindex="0"]',
  )].filter(el => el.tabIndex >= 0 && !el.closest("[inert], [hidden]"));
  const index = items.indexOf(document.activeElement as HTMLElement);
  const target = index < 0 ? (backward ? items.length - 1 : 0)
    : (index + (backward ? -1 : 1) + items.length) % items.length;
  (items[target] ?? layer).focus();
}

type Run = (action: Action) => void;

interface ChromeProps {
  nav: StageNavigation;
  title: string;
  run: Run;
  dark: boolean;
  fullscreen: boolean;
  connected: boolean;
  notes: boolean;
  tool: InkTool;
  faded: boolean;
  panel: Panel;
}

function iconButton(run: Run, action: Action, glyph: StageGlyph, label: string, shortcut?: string) {
  return (
    <button aria-label={label} title={shortcut ? `${label}（${shortcut}）` : label}
      onClick={() => run(action)}>
      <StageIcon name={glyph} />
    </button>
  );
}

const n = (index: number) => String(index).padStart(2, "0");

export function StageHeader({
  nav, title, run, dark, fullscreen, connected, notes, tool, faded, panel,
}: ChromeProps) {
  const option = (action: Action, icon: StageGlyph, label: string, shortcut?: string, selected?: boolean) => (
    <button key={action} onClick={() => run(action)} aria-pressed={selected}>
      <StageIcon name={icon} />
      <span>{label}</span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  );
  const menu = panel === "options";
  const options = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (menu) options.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [menu]);

  return (
    <header className="stage-header" data-faded={faded} data-tauri-drag-region>
      <button className="stage-document" title={title + " · 打开目录（G）"} aria-label="打开目录"
        onClick={() => run("contents")}>
        <StageIcon name="contents" /><span>{title}</span>
      </button>
      <div className="stage-switch" role="group" aria-label="演示方式">
        <button aria-pressed={nav.reading} onClick={() => run("read")} title="专注阅读（M）">
          <StageIcon name="book" />专注阅读
        </button>
        <button aria-pressed={!nav.reading} onClick={() => run("talk")} title="讲解（M）">
          <StageIcon name="talk" />讲解
        </button>
      </div>
      <div className="stage-tools">
        {connected && <button className="stage-sharing" onClick={() => run("screen")}>
          <StageIcon name="screen" />关闭观众窗口
        </button>}
        <button className="stage-options-trigger" aria-expanded={menu} aria-label="演示选项"
          title="演示选项" onClick={() => run("options")}>
          <StageIcon name="more" />
        </button>
        <button className="presentation-exit" aria-label="退出演示" title="退出演示（Esc）"
          onClick={() => run("exit")}><StageIcon name="close" /></button>
      </div>
      {menu && (
        <div className="stage-options" role="group" ref={options} aria-label="显示与讲解工具">
          {option("start", "start", "从头开始", "Home")}
          {option("contents", "contents", "章节目录", "G")}
          <div className="stage-scale">
            <span>字号</span>
            <button aria-label="减小字号" disabled={nav.zoom <= .75} onClick={() => run("smaller")}>−</button>
            <button title="恢复默认字号" onClick={() => run("reset")}>{Math.round(nav.zoom * 100)}%</button>
            <button aria-label="增大字号" disabled={nav.zoom >= 1.6} onClick={() => run("larger")}>+</button>
          </div>
          {option("theme", "theme", dark ? "切换到浅色" : "切换到深色", "T")}
          {option("full", "full", fullscreen ? "退出全屏" : "进入全屏", "F")}
          {nav.reading && option("focus", "focus", "减淡其他段落", undefined, nav.dim)}
          {nav.parallel !== null && (
            <>
              <hr />
              {option("swap", "swap", nav.translated ? "查看原文" : "查看译文", "V")}
              {option("compare", "compare", "当前段落双语对照", "B")}
            </>
          )}
          <hr />
          {option("laser", "laser", "激光笔", "L", tool === "laser")}
          {option("pen", "pen", "临时批注", "P", tool === "pen")}
          {option("notes", "notes", "演讲者备注", "N", notes)}
          {option("screen", "screen", connected ? "停止双屏演示" : "打开观众窗口")}
          <hr />
          {option("shortcuts", "help", "快捷键", "?")}
        </div>
      )}
    </header>
  );
}

export function StageFooter({ nav, run, tool, faded }: ChromeProps) {
  const { step, topic, deck, at } = nav;
  if (!step || !topic) return null;
  const count = topic.last - topic.first + 1;
  const part = at - topic.first + 1;
  const percent = (step.topic + part / count) / deck.topics.length * 100;
  return (
    <footer className="stage-footer" data-faded={faded}>
      <button className="stage-where" aria-label="跳到其他章节" onClick={() => run("contents")}>
        <span className="presentation-counter">{nav.page + 1} / {nav.pages.length}</span>
        <span className="stage-label">{topic.title}</span>
      </button>
      {tool ? (
        <div className="stage-mark-tools">
          <button aria-pressed={tool === "laser"} onClick={() => run("laser")} title="激光笔（L）" aria-label="激光笔"><StageIcon name="laser" /></button>
          <button aria-pressed={tool === "pen"} onClick={() => run("pen")} title="临时批注（P）" aria-label="临时批注"><StageIcon name="pen" /></button>
          {iconButton(run, "undo", "undo", "撤销上一笔")}
          {iconButton(run, "clear", "clear", "清除批注")}
          <button onClick={() => run(tool)}>完成</button>
        </div>
      ) : (
        <div className="stage-hints">
          <kbd>M</kbd>切换模式 <kbd>空格</kbd>
          {at === deck.steps.length - 1 ? "已到末尾" : nav.reading ? "下一段" : "下一步"}
        </div>
      )}
      <div className="stage-nav">
        {iconButton(run, "previous", "previous", "上一步", "←")}
        <span aria-live="polite" aria-label={`本节第 ${part} 步，共 ${count} 步`}>
          {count === 1 ? "整节" : `${part} / ${count}`}
        </span>
        {iconButton(run, "next", "next", "下一步", "→")}
      </div>
      {deck.topics.length > 1 && deck.topics.length <= 32 ? (
        <nav className="stage-segments" aria-label="快速跳转章节">
          {deck.topics.map((t, i) => (
            <button key={t.from} tabIndex={-1} title={t.title} aria-current={i === step.topic}
              aria-label={`跳到第 ${i + 1} 节 ${t.title}`}
              onClick={e => {
                nav.go(t.first);
                e.currentTarget.closest<HTMLElement>(".presentation-overlay")?.focus({ preventScroll: true });
              }}>
              <span style={{ width: (i < step.topic ? 100 : i > step.topic ? 0 : part / count * 100) + "%" }} />
            </button>
          ))}
        </nav>
      ) : (
        <div className="stage-progress" role="progressbar" aria-label="全文进度"
          aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: percent + "%" }} />
        </div>
      )}
    </footer>
  );
}

export function StageDialog({ title, close, children, wide = false }: {
  title: string; close(): void; children: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus({ preventScroll: true });
  }, []);
  return (
    <div className="stage-shade" onClick={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={ref} className="stage-dialog" role="dialog" aria-modal="true"
        aria-label={title} data-wide={wide} tabIndex={-1}>
        <div className="stage-dialog-title">
          <h2>{title}</h2>
          <button aria-label="关闭" onClick={close}><StageIcon name="close" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function StageContents({ nav, close }: { nav: StageNavigation; close(): void }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const items = nav.deck.topics;
  const active = nav.step?.topic ?? 0;
  const matches = query ? items.filter(t => t.title.toLocaleLowerCase().includes(query)) : items;
  // Avoid mounting a document-sized menu. Search always covers every topic.
  const [start, setStart] = useState(Math.max(0, active - 50));
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    menu.current?.querySelector<HTMLElement>("[aria-current=true]")?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const jump = (first: number) => {
    close();
    nav.go(first);
  };
  return (
    <StageDialog title="章节目录" close={close}>
      {items.length > 10 && (
        <input className="stage-search" placeholder="搜索章节" aria-label="搜索章节" value={search}
          data-autofocus onChange={e => { setSearch(e.target.value); setStart(0); }}
          onKeyDown={e => {
            if (!e.nativeEvent.isComposing && e.key === "Enter" && matches[0]) jump(matches[0].first);
          }} />
      )}
      <div className="stage-contents" ref={menu} onKeyDown={e => {
        if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        const buttons = [...e.currentTarget.querySelectorAll("button")];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(index + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }}>
        {start > 0 && <button onClick={() => setStart(Math.max(0, start - 100))}>上一组章节</button>}
        {matches.slice(start, start + 100).map(t => {
          const index = nav.deck.steps[t.first].topic;
          return (
            <button key={t.from} aria-current={index === active}
              data-autofocus={items.length <= 10 && index === active || undefined}
              onClick={() => jump(t.first)}>
              <small>{n(index + 1)}</small><span>{t.title}</span>
            </button>
          );
        })}
        {!matches.length && <p>没有匹配的章节</p>}
        {start + 100 < matches.length && <button onClick={() => setStart(start + 100)}>下一组章节</button>}
      </div>
    </StageDialog>
  );
}

export function StageHelp({ close }: { close(): void }) {
  return (
    <StageDialog title="快捷键" close={close}>
      <dl className="stage-help">
        {[
          ["切换阅读与讲解", "M"], ["下一步 / 上一步", "空格 / Shift + 空格"],
          ["前后移动", "← → 或 ↑ ↓"], ["切换章节", "Page Up / Page Down"],
          ["开头 / 结尾", "Home / End"], ["目录", "G"], ["全屏 / 深浅色", "F / T"],
          ["调整字号 / 重置", "− + / 0"], ["激光笔 / 批注", "L / P"],
          ["演讲者备注", "N"], ["原文与译文 / 双语对照", "V / B"],
          ["关闭工具或退出", "Esc"],
        ].map(([label, key]) => <div key={label}><dt>{label}</dt><dd>{key}</dd></div>)}
      </dl>
      <p className="stage-tip">单击空白区域前进。点按公式、图片、代码和表格放大。临时批注随翻页清除。</p>
    </StageDialog>
  );
}
