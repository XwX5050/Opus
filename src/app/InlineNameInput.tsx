import { useEffect, useRef, useState } from "react";

/**
 * Shared inline name editor: an unstyled text input that focuses and selects
 * its content on mount, commits on Enter and cancels on Escape. Used for
 * in-tree renames (FileSidebar) and the document-title rename (AppShell).
 * The value is uncontrolled (`defaultValue` applies on mount only), so a
 * background re-render never wipes what the user is typing.
 *
 * With `commitOnBlur`, losing focus also commits (Finder/Obsidian-style), so
 * the editor can never be left behind as an unfocused, unreachable box.
 * A settled guard keeps Enter/blur sequences from committing twice.
 */
export default function InlineNameInput({
  defaultValue = "",
  ariaLabel = "文件名",
  commitOnBlur = false,
  onCommit,
  onCancel,
}: {
  defaultValue?: string;
  ariaLabel?: string;
  commitOnBlur?: boolean;
  /** An async commit can report an error and resolve false to allow retry. */
  onCommit: (value: string) => void | Promise<boolean>;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);
  const [pending, setPending] = useState(false);
  // Focus and select once on mount only. A ref callback would get a new
  // identity every render, so a background tree update would re-select the
  // text and the user's next keystroke would wipe it.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const commit = (value: string) => {
    if (settledRef.current) return;
    settledRef.current = true;
    const result = onCommit(value);
    if (!result) return;
    setPending(true);
    const retry = () => {
      settledRef.current = false;
      setPending(false);
    };
    void result.then((saved) => {
      if (!saved) retry();
    }, retry);
  };
  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onCancel();
  };
  return (
    <input
      type="text"
      aria-label={ariaLabel}
      defaultValue={defaultValue}
      readOnly={pending}
      ref={inputRef}
      onBlur={commitOnBlur ? (event) => commit(event.currentTarget.value) : undefined}
      onKeyDown={(event) => {
        // WebKit can clear isComposing before the IME confirmation keyup.
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit(event.currentTarget.value);
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
}
