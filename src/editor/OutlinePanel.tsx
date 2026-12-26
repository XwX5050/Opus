import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from "react";
import { DisclosureChevronIcon, SearchIcon } from "../app/icons";
import { OutlineTools } from "../workspace/FileTools";
import {
  collectOutlineParentIds,
  type OutlineHeading,
} from "./outline";
import "./outlinePanel.css";

export interface OutlinePanelHandle {
  focusCurrent(): void;
}

export interface OutlinePanelProps {
  readonly ref?: Ref<OutlinePanelHandle>;
  readonly documentId?: string;
  readonly autoScroll?: boolean;
  onAutoScrollChange?(enabled: boolean): void;
  readonly headings: ReadonlyArray<OutlineHeading> | null;
  readonly partial?: boolean;
  readonly collapsedIds: ReadonlySet<string>;
  /** Id of the heading holding the current editor location, when known. */
  readonly activeId?: string | null;
  onToggle(id: string): void;
  onCollapseAll(): void;
  onExpandAll(): void;
  onNavigate(heading: OutlineHeading): void;
}

interface Matches {
  readonly pattern: RegExp;
  readonly roots: ReadonlyArray<OutlineHeading>;
  readonly children: ReadonlyMap<string, ReadonlyArray<OutlineHeading>>;
}

// Keep the original headings and offsets. Only the child lists change while
// searching, so a click always navigates to a heading from the published tree.
function matchHeadings(headings: ReadonlyArray<OutlineHeading>, query: string): Matches {
  const pattern = new RegExp("(" + query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "iu");
  const children = new Map<string, ReadonlyArray<OutlineHeading>>();
  const visit = (items: ReadonlyArray<OutlineHeading>): OutlineHeading[] =>
    items.filter((item) => {
      if (item.children.length) {
        const kept = visit(item.children);
        if (kept.length) {
          children.set(item.id, kept);
          return true;
        }
      }
      return pattern.test(item.text);
    });
  return { pattern, roots: visit(headings), children };
}

const noChildren: ReadonlyArray<OutlineHeading> = [];
const childrenOf = (heading: OutlineHeading, matches: Matches | null) =>
  matches ? matches.children.get(heading.id) ?? noChildren : heading.children;

interface OutlineRowsProps {
  readonly matches: Matches | null;
  readonly depth: number;
  readonly headings: ReadonlyArray<OutlineHeading>;
  readonly collapsedIds: ReadonlySet<string>;
  readonly activePath: ReadonlyArray<string> | null;
  onToggle(id: string): void;
  onNavigate(heading: OutlineHeading): void;
}

// Keep the full semantic tree mounted for focus, keyboard navigation and
// accessibility. Split long sibling lists into memoized React fragments so
// a scroll only rerenders the groups on the old and new active paths.
const ROWS_PER_GROUP = 64;

const OutlineRows = memo(function OutlineList({
  headings,
  activePath,
  depth,
  ...props
}: OutlineRowsProps) {
  const groups = useMemo(() => {
    const result: OutlineHeading[][] = [];
    for (let i = 0; i < headings.length; i += ROWS_PER_GROUP) {
      result.push(headings.slice(i, i + ROWS_PER_GROUP));
    }
    return result;
  }, [headings]);
  return (
    <ul
      className={depth === 0 ? "outline-tree" : "outline-tree-group"}
      role={depth === 0 ? "tree" : "group"}
      aria-label={depth === 0 ? "文档大纲" : undefined}
    >
      {groups.map((group, index) => (
        <OutlineGroup
          key={index}
          {...props}
          headings={group}
          depth={depth}
          activePath={
            activePath && group.some((heading) => heading.id === activePath[0])
              ? activePath
              : null
          }
        />
      ))}
    </ul>
  );
});

const OutlineGroup = memo(function OutlineGroup({
  headings,
  depth,
  matches,
  collapsedIds,
  activePath,
  onToggle,
  onNavigate,
}: OutlineRowsProps) {
  return (
    <>
      {headings.map((heading) => {
        const children = childrenOf(heading, matches);
        const expandable = children.length > 0;
        const expanded = expandable && !collapsedIds.has(heading.id);
        const onPath = activePath?.[0] === heading.id;
        const active = onPath && activePath.length === 1;
        const collapsedAncestor = onPath && !active && !expanded;
        return (
          <li key={heading.id} role="none" className="outline-tree-node">
            <div
              className={
                active
                  ? "outline-tree-row outline-heading-active"
                  : "outline-tree-row"
              }
              data-motion-item="outline"
              data-level={heading.level}
              style={{ "--outline-depth": depth } as CSSProperties}
              data-current-ancestor={collapsedAncestor ? "true" : undefined}
            >
              {expandable ? (
                <button
                  type="button"
                  className="outline-disclosure"
                  aria-label={`${expanded ? "收起" : "展开"} ${heading.text}`}
                  aria-expanded={expanded}
                  onClick={() => onToggle(heading.id)}
                >
                  <span data-expanded={expanded}>
                    <DisclosureChevronIcon />
                  </span>
                </button>
              ) : (
                <span className="outline-disclosure-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="outline-heading-button"
                role="treeitem"
                aria-level={depth + 1}
                aria-expanded={expandable ? expanded : undefined}
                aria-current={active ? "location" : undefined}
                aria-label={
                  collapsedAncestor
                    ? `${heading.text}，包含当前标题`
                    : matches ? heading.text : undefined
                }
                title={heading.text}
                onClick={() => onNavigate(heading)}
              >
                {matches
                  ? heading.text.split(matches.pattern).map((part, index) =>
                    index % 2 ? <mark key={index}>{part}</mark> : part)
                  : heading.text}
              </button>
            </div>
            {expanded && (
              <OutlineRows
                headings={children}
                depth={depth + 1}
                matches={matches}
                collapsedIds={collapsedIds}
                activePath={onPath && !active ? activePath.slice(1) : null}
                onToggle={onToggle}
                onNavigate={onNavigate}
              />
            )}
          </li>
        );
      })}
    </>
  );
});

/** Root-to-heading id path, or null when the id is not in this outline. */
const findOutlinePath = (
  headings: ReadonlyArray<OutlineHeading>,
  id: string,
  matches: Matches | null,
): ReadonlyArray<string> | null => {
  for (const heading of headings) {
    if (heading.id === id) return [heading.id];
    const childPath = findOutlinePath(childrenOf(heading, matches), id, matches);
    if (childPath) return [heading.id, ...childPath];
  }
  return null;
};

const cssPixels = (value: string): number => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const revealRowInContainer = (content: HTMLElement, rowElement: HTMLElement) => {
  const style = getComputedStyle(content);
  const view = content.getBoundingClientRect();
  const top = view.top + cssPixels(style.paddingTop);
  const bottom = view.bottom - cssPixels(style.paddingBottom);
  const row = rowElement.getBoundingClientRect();
  if (row.top < top) {
    content.scrollTop = Math.max(0, content.scrollTop - (top - row.top));
  } else if (row.bottom > bottom) {
    content.scrollTop += row.bottom - bottom;
  }
};

function focusHeading(content: HTMLElement, button?: HTMLButtonElement | null) {
  const row = button?.closest<HTMLElement>(".outline-tree-row");
  if (row) revealRowInContainer(content, row);
  button?.focus({ preventScroll: true });
}

function focusLocation(content: HTMLElement | null) {
  if (!content) return;
  const target = content.querySelector<HTMLButtonElement>(
    '.outline-heading-active .outline-heading-button, [data-current-ancestor="true"] .outline-heading-button',
  ) ?? content.querySelector<HTMLButtonElement>(".outline-heading-button");
  if (target) focusHeading(content, target);
  else content.parentElement?.querySelector<HTMLButtonElement>(".outline-filter-toggle")?.focus();
}

// Keep navigation on the visible, rendered rows. Looking up neighbors only on
// keypress avoids rebuilding a flat index every time the active heading changes.
function moveInTree(event: KeyboardEvent<HTMLElement>) {
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || !button.matches(".outline-heading-button")) return;
  const content = event.currentTarget;
  const row = button.parentElement!;
  let next: HTMLButtonElement | null | undefined;
  switch (event.key) {
    case "ArrowRight":
    case "ArrowLeft": {
      const right = event.key === "ArrowRight";
      const disclosure = row.querySelector<HTMLButtonElement>(".outline-disclosure");
      if (disclosure?.getAttribute("aria-expanded") === String(!right)) {
        disclosure.click();
      } else {
        const target = right
          ? row.nextElementSibling
          : row.closest(".outline-tree-group")?.previousElementSibling;
        next = target?.querySelector<HTMLButtonElement>(".outline-heading-button");
      }
      break;
    }
    case "Home":
    case "End":
    case "ArrowDown":
    case "ArrowUp": {
      const items = Array.from(content.querySelectorAll<HTMLButtonElement>(".outline-heading-button"));
      if (event.key === "Home") next = items[0];
      else if (event.key === "End") next = items.at(-1);
      else next = items[items.indexOf(button) + (event.key === "ArrowDown" ? 1 : -1)];
      break;
    }
    default:
      return;
  }
  event.preventDefault();
  if (next) focusHeading(content, next);
}

export default function OutlinePanel(props: OutlinePanelProps) {
  // Filter input and temporary folds belong to one document. Keep the
  // scroll preference when changing tabs, even without a controlled value.
  const [localScroll, setLocalScroll] = useState(true);
  return (
    <DocumentOutline
      key={props.documentId}
      {...props}
      autoScroll={props.autoScroll ?? localScroll}
      onAutoScrollChange={(enabled) => {
        if (props.autoScroll === undefined) setLocalScroll(enabled);
        props.onAutoScrollChange?.(enabled);
      }}
    />
  );
}

const noFolds: ReadonlySet<string> = new Set();

function DocumentOutline({
  ref,
  headings,
  partial = false,
  collapsedIds,
  onToggle,
  onCollapseAll,
  onExpandAll,
  onNavigate,
  activeId = null,
  autoScroll,
  onAutoScrollChange,
}: OutlinePanelProps) {
  const [query, setQuery] = useState<string | null>(null);
  const [filteredFolds, setFilteredFolds] = useState(noFolds);
  const filtering = query !== null;
  const term = query?.trim();
  const matches = useMemo(
    () => headings && term ? matchHeadings(headings, term) : null,
    [headings, term],
  );
  const roots = matches?.roots ?? headings;
  const folds = filtering ? filteredFolds : collapsedIds;
  const parentIds = useMemo(
    () => matches ? new Set(matches.children.keys()) : collectOutlineParentIds(headings ?? []),
    [headings, matches],
  );
  const allCollapsed = useMemo(
    () => parentIds.size > 0 && [...parentIds].every((id) => folds.has(id)),
    [parentIds, folds],
  );
  // Opening a blank search changes where clicks store folds, but not the
  // displayed tree. A stable handler keeps memoized sibling groups mounted.
  const filterOpen = useRef(filtering);
  useLayoutEffect(() => {
    filterOpen.current = filtering;
  }, [filtering]);
  const toggleHeading = useCallback((id: string) => {
    if (!filterOpen.current) return onToggle(id);
    setFilteredFolds((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [onToggle]);

  const activePath = useMemo(
    () => roots && activeId ? findOutlinePath(roots, activeId, matches) : null,
    [roots, activeId, matches],
  );
  const resolvedActiveId = activePath?.at(-1);
  const collapsedAncestorId = activePath?.slice(0, -1).find((id) => folds.has(id));
  const contentRef = useRef<HTMLDivElement>(null);
  const focusAfterClear = useRef(false);
  const beforeFilterScroll = useRef(0);

  useImperativeHandle(ref, () => ({
    focusCurrent() {
      if (filtering) {
        focusAfterClear.current = true;
        setQuery(null);
      } else {
        focusLocation(contentRef.current);
      }
    },
  }), [filtering]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    if (query?.trim()) {
      content.scrollTop = 0;
    } else if (focusAfterClear.current) {
      focusAfterClear.current = false;
      focusLocation(content);
    } else {
      content.scrollTop = beforeFilterScroll.current;
    }
  }, [query]);

  // Follow the current row or its visible collapsed ancestor without taking
  // focus, expanding a branch or undoing a manual scroll on unrelated renders.
  useEffect(() => {
    const content = contentRef.current;
    if (!autoScroll || !content) return;
    const target = content.querySelector<HTMLElement>(
      '.outline-heading-active, [data-current-ancestor="true"]',
    );
    if (target) revealRowInContainer(content, target);
  }, [autoScroll, resolvedActiveId, collapsedAncestorId, filtering]);

  const toggleFilter = () => {
    if (!filtering) beforeFilterScroll.current = contentRef.current?.scrollTop ?? 0;
    setFilteredFolds(collapsedIds);
    setQuery(filtering ? null : "");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement | HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (filtering && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      toggleFilter();
      contentRef.current?.parentElement?.querySelector<HTMLButtonElement>(".outline-filter-toggle")?.focus();
      return;
    }
    if (event.currentTarget instanceof HTMLInputElement) {
      if (event.key !== "Enter" && event.key !== "ArrowDown") return;
      const content = contentRef.current;
      if (!content) return;
      const item = content.querySelector("mark")?.closest("button") ??
        content.querySelector<HTMLButtonElement>(".outline-heading-button");
      event.preventDefault();
      if (event.key === "Enter") item?.click();
      else focusHeading(content, item);
    } else {
      moveInTree(event);
    }
  };

  return (
    <>
      <h2 className="visually-hidden">大纲</h2>
      <OutlineTools
        filtering={filtering}
        autoScroll={!!autoScroll}
        allCollapsed={allCollapsed}
        disabled={partial || parentIds.size === 0}
        onToggleFilter={toggleFilter}
        onToggleScroll={() => onAutoScrollChange?.(!autoScroll)}
        onToggleAll={() => {
          if (filtering) setFilteredFolds(allCollapsed ? noFolds : parentIds);
          else if (allCollapsed) onExpandAll();
          else onCollapseAll();
        }}
      />
      {filtering && (
        <label className="outline-filter">
          <SearchIcon size={16} />
          <input
            type="search"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-label="筛选大纲"
            placeholder="搜索…"
            value={query}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setQuery(value);
              setFilteredFolds(value.trim() ? noFolds : collapsedIds);
            }}
            onKeyDown={onKeyDown}
          />
        </label>
      )}
      <div
        ref={contentRef}
        className="outline-content"
        data-motion-list="outline"
        aria-busy={partial || undefined}
        onKeyDown={onKeyDown}
      >
        {roots === null ? (
          <p className="outline-message" role="status">正在生成大纲…</p>
        ) : roots.length === 0 ? (
          !partial && <p className="outline-message" role="status">
            {matches ? "没有匹配的标题" : "当前文档没有标题"}
          </p>
        ) : (
          <OutlineRows
            headings={roots}
            depth={0}
            matches={matches}
            collapsedIds={folds}
            activePath={activePath}
            onToggle={toggleHeading}
            onNavigate={onNavigate}
          />
        )}
        {partial && <p className="outline-message" role="status">正在生成其余大纲…</p>}
      </div>
    </>
  );
}
