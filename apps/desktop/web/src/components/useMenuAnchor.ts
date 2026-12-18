import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MENU_FLARE } from "./MenuOutline";

/**
 * Where a top-bar menu hangs: the one measurement both menus share.
 *
 * The session picker and the bar's own dropdowns are separate components ,  the
 * picker has sub-modes (new, delete) and its own open state ,  but there is one
 * right answer to "where does a bar menu go", and both have to give it. It was
 * written twice for one commit and the picker's copy was missing the fuse, so
 * the two menus met the bar differently: exactly the kind of drift a shared
 * measurement prevents.
 *
 * Everything here is measured rather than declared, and in a layout effect, so
 * the correction happens before paint and nothing is seen moving:
 *
 *  - the panel is measured at its own preferred width, with any clamp from the
 *    previous open cleared first, or the second open is narrower than the first;
 *  - it hangs from whichever side of the trigger has more window behind it;
 *  - it is clamped to that side's room, because a 460px panel in a 520px window
 *    fits neither edge, so picking a side was never enough on its own;
 *  - the panel hangs from the *bar's* bottom edge, not the trigger's, because
 *    below 820px the bar wraps onto two rows and a first-row trigger ends far
 *    above it;
 *  - a trigger at the bar's left wall opens from the bar's own left wall (so the
 *    panel and the bar share one vertical line), which is what makes the two
 *    read as a single fused shape.
 */
export function useMenuAnchor(open: boolean): {
  wrapRef: React.RefObject<HTMLDivElement | null>;
  menuRef: React.RefObject<HTMLDivElement | null>;
  menuClass: string;
  wrapClass: string;
  /** The panel's left wall is the bar's wall: its top-left corner is square. */
  flushLeft: boolean;
} {
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [alignEnd, setAlignEnd] = useState(false);
  const [origin, setOrigin] = useState<"wall" | "caret" | "trigger">("trigger");
  // Re-running the measurement needs a dependency that changes; a window resize
  // is the one event that can invalidate every number taken here at once.
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    const bump = (): void => setRevision((value) => value + 1);
    window.addEventListener("resize", bump);
    return () => window.removeEventListener("resize", bump);
  }, [open]);

  /**
   * A menu that opened is a menu that can be driven from the keyboard.
   *
   * The triggers are real buttons, so Enter and Space open them, but nothing
   * moved the focus into the panel: a keyboard user could open the model list
   * and then have to Tab through the whole app to reach a row. Focusing the
   * first row on open is what a menu means by opening — and `:focus-visible`
   * only draws it for the keyboard, so a click opens it silently.
   */
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      // A menu with a filter focuses its search box rather than its first row:
      // opening the conversation picker and typing should narrow it, not jump
      // to "new conversation".
      menuRef.current?.querySelector<HTMLElement>("[data-autofocus], [role='menuitem']")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) {
      setAlignEnd(false);
      setOrigin("trigger");
      return;
    }
    const wrap = wrapRef.current;
    const menu = menuRef.current;
    if (!wrap || !menu) return;

    const trigger = wrap.getBoundingClientRect();
    menu.style.maxWidth = "";
    menu.style.left = "";
    const natural = menu.offsetWidth;

    // A menu opens from the caret of the control to its left, not from its own
    // edge: the caret is where the previous control visibly ends, so the panel
    // reads as continuing the row rather than starting under this trigger. The
    // leftmost has no caret before it, so it opens from the bar's own left wall.
    const bar = wrap.closest(".top-bar")?.getBoundingClientRect();
    const previousCaret = wrap.previousElementSibling?.querySelector(".dropdown-caret");
    const caret = previousCaret?.getBoundingClientRect();
    const caretLeft = caret && caret.width > 0 ? caret.left : undefined;

    // Which side of the trigger has more window behind it, then a width that
    // fits that room. A 460px panel in a 520px window fits neither edge, so
    // picking a side was never enough on its own.
    const margin = 16;
    // The room a panel may take is the room its *silhouette* needs: the mouth
    // overhangs the body by a flare on each side (see MenuOutline), and the
    // flare is part of what the user sees, so clamping by the body alone hangs
    // the mouth outside the window at narrow widths.
    const roomRight = window.innerWidth - trigger.left - margin - MENU_FLARE;
    const roomLeft = trigger.right - margin - MENU_FLARE;
    const useEnd = roomLeft > roomRight;
    setAlignEnd(useEnd);
    const room = useEnd ? roomLeft : roomRight;
    if (natural > room) menu.style.maxWidth = `${Math.max(240, room)}px`;
    // ... and never wider than the bar it hangs from.
    const barRoom = (bar?.width ?? window.innerWidth) - 4 - MENU_FLARE * 2;
    if (menu.offsetWidth > barRoom) menu.style.maxWidth = `${Math.max(240, barRoom)}px`;

    // The panel hangs from the *bar's* bottom edge, not the trigger's: below
    // 820px the bar wraps onto two rows, so a first-row trigger ends 24px above
    // the bar's bottom and `top: 100%` would open the panel inside the bar, over
    // the directory line. `- 2` puts the panel's first row exactly on the bar's
    // 2px bottom border, which is what covers it.
    // Whole pixels, and rounded in *page* space rather than in the wrapper's.
    // The wrapper sits at the trigger's own fractional top (49.5625 on this
    // window), so an integer offset still put the panel's 2px border at a
    // fractional y — where the compositor snaps it — while the concave fillet
    // beside it rasterised at the fractional coordinate. The two disagree at the
    // one place they are meant to be a single stroke, which is the sharp,
    // aliased corner that survived the fillet being "fixed" twice.
    // `- 2`: the panel's top edge sits on the bar's *content* bottom, inside its
    // 2px border, so its material covers that border along its width. The border
    // between the panel's two lips is then gone entirely, which is what makes the
    // open panel read as stretched out of the bar rather than parked under it.
    const menuTop = Math.round(bar ? bar.bottom : trigger.bottom) - 2 - trigger.top;
    wrap.style.setProperty("--menu-top", `${menuTop}px`);

    const chained = caretLeft !== undefined && !useEnd;
    const width = menu.offsetWidth;
    // The leftmost control has no caret before it, so it opens from the bar's
    // own left wall, on the bar's own x: the two walls are one line. Inset by
    // the bar's radius instead (the previous attempt) the panel's wall stood
    // 16px inside the bar's, and the space between them was filled by the bar's
    // bottom-left quarter-circle — a convex blob beside a square corner, which
    // reads as an inverted fillet and is why this looked wrong however the
    // fillet itself was drawn. While such a panel is open the bar squares that
    // corner (`.top-bar:has(.session-dd.flush-left)`), so the line runs straight
    // from the bar's top edge into the panel's bottom edge with no corner in it
    // at all.
    const wall = bar?.left ?? margin;
    // Every open panel carries a flare on its right, and one on its left
    // unless it opens from the bar's own wall (see `.session-dd.flush-left`).
    const opensAtWall = !chained && !useEnd;
    const leftLip = opensAtWall ? 0 : MENU_FLARE;
    const wanted = chained ? caretLeft : useEnd ? trigger.right - width - MENU_FLARE : wall;
    const minLeft = wall + leftLip;
    const finalLeft = Math.min(Math.max(wanted, minLeft), Math.max(minLeft, window.innerWidth - width - MENU_FLARE - margin));

    // The x is computed rather than delegated to CSS. `align-end` alone cannot
    // express it (pinned by its right edge, a 420px panel still runs past the
    // left wall at 520px), and a class-based clamp cannot be *measured* in the
    // same pass it is applied in, so the dressing below would classify a panel
    // that is already at the wall as though it were still chained.
    const menuLeft = Math.round(finalLeft) - trigger.left;
    menu.style.left = `${menuLeft}px`;
    // At the bar's own wall the two shapes share an edge and no fillet belongs
    // outside the bar; the bar also squares that corner, so the union is one
    // continuous outline.
    const atWall = Math.abs(finalLeft - wall) <= 1;
    setOrigin(atWall ? "wall" : chained ? "caret" : "trigger");
    wrap.style.setProperty("--menu-left", `${menuLeft}px`);
    wrap.style.setProperty("--menu-width", `${Math.round(width)}px`);
    // The first row inside the panel lines up with the *trigger's* own highlight
    // on the x axis: same fused shape, so the list's first column continues the
    // control instead of starting 8px further in from it. Capped, because a
    // panel clamped hard against the window wall (align-end at 520px) is over
    // 200px from its trigger, and insetting the whole menu by that would be a
    // different bug rather than this fix.
    const inset = Math.min(20, Math.max(0, trigger.left - finalLeft - 8));
    wrap.style.setProperty("--menu-inset", `${inset}px`);
  }, [open, revision]);

  const state = [
    "menu-open",
    origin === "wall" ? "flush-left" : "",
    origin === "caret" ? "chained" : "",
    alignEnd ? "align-end" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    wrapRef,
    menuRef,
    flushLeft: origin === "wall",
    wrapClass: open ? state : "",
    menuClass: [
      "fused",
      alignEnd ? "align-end" : "",
      origin === "wall" ? "flush-left" : "",
      origin === "caret" ? "chained" : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}
