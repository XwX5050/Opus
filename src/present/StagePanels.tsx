import { StageDialog } from "./StageChrome";
import { StageIcon } from "./StageIcons";
import { StagePreview, wholeFrame, type PreviewEnvironment } from "./StagePreview";
import type { StageNavigation } from "./useStageNavigation";

export function Comparison({ nav, env, close }: {
  nav: StageNavigation; env: PreviewEnvironment; close(): void;
}) {
  if (!nav.step || !nav.other || nav.parallel === null) return null;
  const counterpart = nav.other.steps[nav.parallel];
  const texts = [
    nav.deck.text.slice(nav.step.from, nav.step.to),
    nav.other.text.slice(counterpart.from, counterpart.to),
  ];
  if (nav.translated) texts.reverse();
  return (
    <StageDialog title="当前段落双语对照" close={close} wide>
      <div className="stage-comparison">
        {texts.map((text, index) => (
          <section key={index}>
            <h3>{index ? "译文" : "原文"}</h3>
            <StagePreview {...env} frame={wholeFrame(text)} />
          </section>
        ))}
      </div>
    </StageDialog>
  );
}

export function SpeakerNotes({ nav, text, onChange, close }: {
  nav: StageNavigation; text: string; onChange(text: string): void; close(): void;
}) {
  const next = nav.deck.steps[nav.at + 1];
  return (
    <aside className="stage-notes" aria-label="演讲者备注">
      <div className="stage-dialog-title">
        <h2>演讲者备注</h2>
        <button aria-label="关闭备注" onClick={close}><StageIcon name="close" /></button>
      </div>
      <strong>{nav.topic?.title}</strong>
      <textarea aria-label="本节备注" value={text} placeholder="写下这一节的讲解要点…"
        onChange={event => onChange(event.target.value)} />
      <p>仅在主窗口显示。临时修改会在退出演示后清除。</p>
      <div className="stage-upcoming">
        <span>{next ? "下一步" : "已到末尾"}</span>
        {next && <p>{nav.deck.text.slice(next.from, Math.min(next.to, next.from + 160))}</p>}
      </div>
    </aside>
  );
}
