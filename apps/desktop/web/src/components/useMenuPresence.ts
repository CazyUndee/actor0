import { useEffect, useRef, useState } from "react";

/**
 * How long a closing menu stays mounted, in milliseconds. Must match the
 * `push-close` duration in styles.css: this timer unmounts the element, so a
 * shorter value cuts the animation off and a longer one holds a collapsed,
 * invisible panel in the DOM.
 */
export const MENU_EXIT_MS = 260;

/**
 * Keeps a menu mounted for its exit animation.
 *
 * The menu opens with `push-open` and closes with the mirrored `push-close`.
 * Both live on the menu element, so the element has to survive a moment after
 * `open` turns false. `closing` is derived in the same render that sees
 * `open === false` — if it were state set from an effect, the first closing
 * frame would still carry the open animation and the wrapper would briefly
 * reset its measured anchor (the panel jumped sideways before collapsing).
 *
 * `onClosed` runs once the element is about to unmount: that is when a picker
 * resets its sub-mode and filter, so the form stays visible while it collapses.
 * Reduced motion has no animation to wait for and unmounts immediately.
 *
 * Shared by both top-bar dropdowns so the two cannot drift apart.
 */
export function useMenuPresence(
  open: boolean,
  onClosed?: () => void,
): { mounted: boolean; closing: boolean } {
  const [rendered, setRendered] = useState(open);
  const mounted = open || rendered;
  const closing = !open && rendered;
  const closed = useRef(onClosed);
  closed.current = onClosed;

  useEffect(() => {
    if (open) {
      // Reopened mid-collapse: cleanup clears the timer, and `closing` becoming
      // false restarts the entrance on the same element.
      setRendered(true);
      return;
    }
    if (!rendered) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => {
      setRendered(false);
      closed.current?.();
    }, reduced ? 0 : MENU_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open, rendered]);

  return { mounted, closing };
}
