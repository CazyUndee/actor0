import { useEffect, useMemo, useState } from "react";
import type { SessionSummary } from "../protocol";
import { Caret } from "./Caret";
import { MenuOutline } from "./MenuOutline";
import { useMenuAnchor } from "./useMenuAnchor";

/**
 * The conversation picker in the top bar.
 *
 * "session: <title>" next to the provider selector, as a dropdown:
 *
 *   - conversations are grouped by the directory they happened in, the group
 *     named by the last path segment (d:/projects/actor0 -> "actor0");
 *   - the current conversation shimmers, the current one carries a tick, and
 *     ones the agent stopped on while the app was open carry a dot;
 *   - a search box narrows the list as you type (title, directory, date, id,
 *     model), and Enter opens the first match;
 *   - "new" opens a form that takes a path (or opens the file manager);
 *   - "delete" turns the list into a checkbox picker for removing conversations.
 *
 * All of the state it shows (busy, stopped, current) is handed in — the
 * dropdown renders, it does not own, conversation state.
 */

/** The first page of the picker. Exported so the render test pins the real
 *  number rather than a copy: the list is the one place a big history is
 *  rebuilt on a click. */
export const SESSION_FIRST_PAGE = 24;

/**
 * Narrow a conversation list by what the reader types.
 *
 * Every word must appear somewhere in the conversation's title, directory,
 * session id, model or date, so "twig key" finds the titled conversation and a
 * date like 2026-10 finds the untitled ones. Filtering happens over all saved
 * summaries, not only the page that is currently rendered — otherwise search
 * would be unable to find the very conversations the first page hid.
 */
export function filterSessions(sessions: SessionSummary[], query: string): SessionSummary[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return sessions;
  return sessions.filter((session) => {
    const haystack = [session.title ?? "", session.cwd ?? "", session.id, session.model, session.updatedAt.slice(0, 10)]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/** The group label for a session's cwd: the last path segment, or "unsaved" when a session predates cwd capture. */
function groupOf(cwd?: string): string {
  if (!cwd) return "elsewhere";
  // Normalize separators, drop a trailing one, take the final segment.
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || cwd;
}

export function SessionDropdown(props: {
  title?: string;
  sessions: SessionSummary[];
  currentId: string | null;
  /** The session currently streaming a turn — it shimmers. */
  busy: boolean;
  /** Sessions the agent stopped on while the app was open — a dot. */
  stopped: ReadonlySet<string>;
  onLoad: (id: string) => void;
  onNew: (cwd?: string) => void;
  onDelete: (ids: string[]) => void;
  /** Opens the system folder picker; resolves the picked directory or undefined. */
  onPickFolder: () => Promise<string | undefined>;
  /**
   * Controlled open state, for a caller that has to close this menu when
   * another one opens. Omitted, the dropdown owns the state itself.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Test affordance: start open when uncontrolled (state does not survive SSR). */
  initiallyOpen?: boolean;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(props.initiallyOpen ?? false);
  const open = props.open ?? uncontrolledOpen;
  // One setter for both modes: an uncontrolled dropdown keeps the value, a
  // controlled one is told instead. Nothing else may write `uncontrolledOpen`,
  // or the two modes drift and a menu stops closing.
  const setOpen = (next: boolean | ((value: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(open) : next;
    if (props.open === undefined) setUncontrolledOpen(value);
    props.onOpenChange?.(value);
  };
  const [mode, setMode] = useState<"list" | "new" | "delete">("list");
  const [newPath, setNewPath] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  /**
   * How many conversations are in the DOM.
   *
   * A picker with 329 saved conversations built 329 rows before its first
   * frame, which is a measurable hitch on open and was repeated on every open.
   * The menu only shows ten of them, so the first page is enough to paint; the
   * rest are revealed by scrolling or by the "older conversations" row. This
   * keeps every conversation reachable — unlike a cap, which would hide the
   * old ones.
   */
  const FIRST_PAGE = SESSION_FIRST_PAGE;
  const [limit, setLimit] = useState(FIRST_PAGE);
  const [query, setQuery] = useState("");
  /** Kept mounted after `open` turns false, until the exit animation ends. */
  const [rendered, setRendered] = useState(open);
  const mounted = open || rendered;
  const closing = !open && rendered;

  // Reset the sub-mode after the menu has finished collapsing, not the moment
  // it starts: resetting on `open` snapped a "new conversation" form back to
  // the list while it was still visibly on screen, mid-exit.
  useEffect(() => {
    if (open) {
      // Reopened mid-collapse: the cleanup clears the timer, and `closing`
      // becoming false restarts the entrance on the same element.
      setRendered(true);
      return;
    }
    if (!rendered) return;
    // No animation under reduced motion, so there is nothing to wait for.
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => {
      setRendered(false);
      setMode("list");
      setChecked(new Set());
      setLimit(FIRST_PAGE);
      setQuery("");
    }, reduced ? 0 : 260);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  // A new query is a new list: start at its first page again.
  useEffect(() => {
    setLimit(FIRST_PAGE);
  }, [query]);

  // Fill the rest only when the reader asks for it. An idle fill sounds
  // harmless, but it rebuilt the other 305 rows while the menu was open — a
  // second long frame exactly when the list had just appeared smooth. A menu
  // that shows ten rows has no reason to own the other 319.
  const revealMore = () => setLimit((value) => value + SESSION_FIRST_PAGE * 2);

  const matched = useMemo(() => filterSessions(props.sessions, query), [props.sessions, query]);
  const visible = matched.length > limit ? matched.slice(0, limit) : matched;

  const grouped = useMemo(() => {
    const groups = new Map<string, SessionSummary[]>();
    for (const session of visible) {
      const key = groupOf(session.cwd);
      const bucket = groups.get(key) ?? [];
      bucket.push(session);
      groups.set(key, bucket);
    }
    // Most-recently-touched group first, sessions sorted by updatedAt inside —
    // except "elsewhere", which is the bucket for conversations with no
    // directory at all. It is a leftover, not a place, so it is always last:
    // sorted by recency it kept appearing at the top and pushing the
    // conversations that belong to this project down the list.
    return [...groups.entries()]
      .map(([name, list]) => ({
        name,
        sessions: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      }))
      .sort((a, b) => {
        if (a.name === "elsewhere") return 1;
        if (b.name === "elsewhere") return -1;
        return (b.sessions[0]?.updatedAt ?? "").localeCompare(a.sessions[0]?.updatedAt ?? "");
      });
  }, [matched, limit]);

  // The same placement every bar menu uses (see useMenuAnchor): the leftmost
  // trigger opens from the bar's left wall, so this panel and the bar share one
  // vertical line and read as one fused shape rather than a card beside it.
  // While collapsing the menu is still anchored, so its measured position must
  // not be reset underneath it: the hook would drop `align-end` and the panel
  // would jump sideways halfway through its exit.
  const { wrapRef, menuRef, menuClass, wrapClass, flushLeft } = useMenuAnchor(mounted);

  const label = props.title ?? "new conversation";
  const untitled = (session: SessionSummary): string =>
    session.title ?? session.updatedAt.replace(/^(\d{4})-(\d{2})-(\d{2}).*?(\d{2})-(\d{2}).*/, "$1-$2-$2 $4:$5");

  return (
    <div className={`session-dd ${wrapClass}`} ref={wrapRef}>
      <button
        type="button"
        className={`dropdown-trigger session-trigger ${props.busy ? "streaming" : ""}`}
        onClick={() => setOpen((value) => !value)}
        title="Conversations"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="dd-kind">session</span>
        <span className="dropdown-value">{label}</span>
        <span className="dropdown-caret"><Caret open={open} /></span>
      </button>

      {mounted ? (
        <div className={`session-menu ${menuClass} ${closing ? "closing" : ""}`} role="menu" ref={menuRef}
          onScroll={(event) => {
            const el = event.currentTarget;
            if (matched.length > limit && el.scrollTop + el.clientHeight >= el.scrollHeight - 160) revealMore();
          }}
        >
          {mode === "list" ? (
            <>
              <div className="session-menu-actions">
                <button type="button" className="session-action" onClick={() => setMode("new")}>
                  + new conversation
                </button>
                <button
                  type="button"
                  className="session-action danger"
                  onClick={() => setMode("delete")}
                  disabled={props.sessions.length === 0}
                >
                  delete conversations…
                </button>
              </div>
              <div className="session-search">
                <div className="search-field">
                  <span className="search-icon">⌕</span>
                  <input
                    className="search-input"
                    data-autofocus
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="search conversations…"
                    aria-label="Search conversations"
                    spellCheck={false}
                    autoComplete="off"
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && query.trim()) {
                        // Enter takes the first match; the pointer still picks
                        // any row. With an empty query it does nothing rather
                        // than loading whichever conversation happens to be first.
                        event.preventDefault();
                        menuRef.current?.querySelector<HTMLButtonElement>(".session-item")?.click();
                      } else if (event.key === "Escape" && query) {
                        // First Escape clears the filter; the next closes the menu.
                        event.preventDefault();
                        event.stopPropagation();
                        setQuery("");
                      }
                    }}
                  />
                  {query ? (
                    <button
                      type="button"
                      className="session-search-clear"
                      aria-label="Clear search"
                      title="Clear search"
                      onClick={() => setQuery("")}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              </div>
              {props.sessions.length === 0 ? <div className="session-empty">no saved conversations</div> : null}
              {props.sessions.length > 0 && matched.length === 0 ? (
                <div className="session-empty">no conversations match “{query.trim()}”</div>
              ) : null}
              {grouped.map((group) => (
                <div key={group.name} className="session-group">
                  <div className="session-group-name">{group.name}</div>
                  {group.sessions.map((session) => {
                    const isCurrent = session.id === props.currentId;
                    const isBusy = isCurrent && props.busy;
                    const isStopped = props.stopped.has(session.id);
                    return (
                      <button
                        type="button"
                        key={session.id}
                        className={`session-item ${isBusy ? "active-turn" : ""}`}
                        role="menuitem"
                        onClick={() => {
                          if (!isCurrent) props.onLoad(session.id);
                          setOpen(false);
                        }}
                      >
                        <span className="session-item-status">
                          {isCurrent ? <span className="tick" title="current">✓</span> : <span className="tick-spacer" />}
                        </span>
                        <span className={`session-item-title ${isStopped ? "stopped" : ""}`}>{untitled(session)}</span>
                        {isStopped ? <span className="stopped-dot" title="stopped — waiting for a reply" /> : null}
                      </button>
                    );
                  })}
                </div>
              ))}
              {matched.length > limit ? (
                <button
                  type="button"
                  role="menuitem"
                  className="session-more"
                  onClick={revealMore}
                >
                  {matched.length - limit} older conversations…
                </button>
              ) : null}
            </>
          ) : null}

          {mode === "new" ? (
            <div className="session-new">
              <div className="session-new-hint">Start a conversation in a directory:</div>
              <div className="session-new-row">
                <input
                  className="session-new-input form-input"
                  value={newPath}
                  placeholder="d:/projects/actor0"
                  spellCheck={false}
                  onChange={(event) => setNewPath(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      props.onNew(newPath.trim() || undefined);
                      setOpen(false);
                    }
                    if (event.key === "Escape") {
                      // Consumed here: stepping back to the list must not also
                      // reach the app's Escape handler, which closes the whole
                      // menu and would take the typed path with it.
                      event.preventDefault();
                      event.stopPropagation();
                      setMode("list");
                    }
                  }}
                />
                <button
                  type="button"
                  className="session-action"
                  onClick={async () => {
                    const picked = await props.onPickFolder();
                    if (picked) setNewPath(picked);
                  }}
                >
                  browse…
                </button>
              </div>
              <div className="session-new-row">
                <button
                  type="button"
                  className="session-action primary"
                  onClick={() => {
                    props.onNew(newPath.trim() || undefined);
                    setOpen(false);
                  }}
                >
                  start
                </button>
                <button type="button" className="session-action" onClick={() => setMode("list")}>
                  cancel
                </button>
              </div>
            </div>
          ) : null}

          {mode === "delete" ? (
            <div className="session-delete">
              <div className="session-menu-actions">
                <button
                  type="button"
                  className="session-action danger"
                  disabled={checked.size === 0}
                  onClick={() => {
                    props.onDelete([...checked]);
                    setChecked(new Set());
                    setMode("list");
                  }}
                >
                  delete {checked.size > 0 ? `${checked.size}` : ""}
                </button>
                <button type="button" className="session-action" onClick={() => setMode("list")}>
                  cancel
                </button>
              </div>
              {grouped.flatMap((group) =>
                group.sessions.map((session) => {
                  const isCurrent = session.id === props.currentId;
                  const isChecked = checked.has(session.id);
                  return (
                    <button
                      type="button"
                      key={session.id}
                      className={`session-item checkable ${isChecked ? "checked" : ""}`}
                      disabled={isCurrent}
                      title={isCurrent ? "you cannot delete the conversation you are in" : undefined}
                      onClick={() => {
                        setChecked((prev) => {
                          const next = new Set(prev);
                          if (next.has(session.id)) next.delete(session.id);
                          else next.add(session.id);
                          return next;
                        });
                      }}
                    >
                      <span className="session-check">{isCurrent ? "—" : isChecked ? "✓" : ""}</span>
                      <span className="session-item-title">{untitled(session)}</span>
                    </button>
                  );
                }),
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {mounted ? <MenuOutline menuRef={menuRef} flushLeft={flushLeft} closing={closing} /> : null}
    </div>
  );
}
