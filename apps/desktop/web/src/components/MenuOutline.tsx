import { useId, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

/**
 * The dropdown's silhouette, drawn as one path.
 *
 * A bar menu is a beaker: the bar is the mouth, the panel is the body, and the
 * mouth is wider than the body, so the join on each side is a **concave** quarter
 * circle — the sharp corner between the bar's bottom edge and the panel's wall is
 * cut away, and the arc is what is left of the boundary.
 *
 * Everything wrong with every previous attempt came from drawing that with more
 * than one geometry. A 2px border centered on the panel's edge and a stroked
 * circle centered a pixel outside it cannot be tangent at both ends, the panel
 * and its two decorations were positioned by numbers that had to be kept in
 * agreement by hand, and the arc that was meant to cut material away was drawn
 * *beside* the panel's border, where it read as a lip hanging off the side.
 *
 * So the whole outline is one `<path>`: mouth, throat, wall, rounded bottom, the
 * other side mirrored. The tangent points are the shared endpoints of the
 * segments, so there is no step to line up — 0px at both tangencies is a property
 * of the geometry, not something to measure and hope for.
 *
 * The fill and the visible border are two paths over that same geometry. The
 * border path omits the mouth's top edge (the panel must not draw a line across
 * the join with the bar) and is drawn at double width, clipped to the fill, so
 * the visible band is the *inner* 2px — the same 2px the bar's own border
 * occupies inside the bar, which is what makes the two meet as one line.
 *
 * Both are sized from the panel's measured box and positioned from the two
 * variables that position the panel itself (`--menu-top`, `--menu-left`), so the
 * silhouette cannot drift from its panel: they are never two numbers.
 */

/** How far the mouth overhangs the body on each side, in px. Shared with the anchor's clamp. */
export const MENU_FLARE = 18;
/** Radius of the two bottom corners: `--radius-card`. */
const BOTTOM = 14;
/** Visible border width. The stroke is drawn at 2x and clipped to the fill. */
const STROKE = 2;
/** Control-point distance for a quarter circle, as a fraction of its radius. */
const K = 0.5522847498;

export type OutlineShape = { w: number; h: number; flushLeft: boolean };

/**
 * The fill: the full silhouette, closed, mouth included.
 *
 * The throat is the quarter circle centred *outside* the body — tangent to the
 * mouth (horizontal) at the mouth's corner and to the wall (vertical) one flare
 * lower — so the boundary retreats inward as it descends and the material
 * between it and the mouth's corner is removed. The opposite bow is the convex
 * shoulder: it adds material outside the panel and is the "bulge" this shape is
 * not.
 */
export function outlinePath({ w, h, flushLeft }: OutlineShape): string {
  const c = MENU_FLARE;
  const b = BOTTOM;
  const k = K * c;
  return [
    `M${flushLeft ? 0 : -c},0`,
    `H${w + c}`,
    `C${w + c - k},0 ${w},${c - k} ${w},${c}`,
    `V${h - b}`,
    `A${b},${b} 0 0 1 ${w - b},${h}`,
    `H${b}`,
    `A${b},${b} 0 0 1 0,${h - b}`,
    `V${c}`,
    flushLeft ? "" : `C0,${c - k} ${k - c},0 ${-c},0`,
    "Z",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The border: the same boundary without the mouth's top edge, and extended
 * `STROKE` past both ends so the butt caps land outside the fill and are clipped
 * away rather than drawn as two flat ends at the join.
 */
export function borderPath({ w, h, flushLeft }: OutlineShape): string {
  const c = MENU_FLARE;
  const b = BOTTOM;
  const k = K * c;
  return [
    `M${w + c},${-STROKE}`,
    `L${w + c},0`,
    `C${w + c - k},0 ${w},${c - k} ${w},${c}`,
    `V${h - b}`,
    `A${b},${b} 0 0 1 ${w - b},${h}`,
    `H${b}`,
    `A${b},${b} 0 0 1 0,${h - b}`,
    `V${c}`,
    flushLeft ? "" : `C0,${c - k} ${k - c},0 ${-c},0`,
    `L${flushLeft ? 0 : -c},${-STROKE}`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Signed px for use inside a `calc()`: `- 20px`, `+ 2px`. */
const signed = (value: number): string => `${value < 0 ? "-" : "+"} ${Math.abs(value)}px`;

export function MenuOutline({
  menuRef,
  flushLeft,
  closing = false,
}: {
  menuRef: RefObject<HTMLDivElement | null>;
  /** The panel's left wall is the bar's wall, so this side has no throat. */
  flushLeft: boolean;
  /** Playing the silhouette's collapse in step with its panel. */
  closing?: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;

    const measure = (): void => {
      // offsetWidth/offsetHeight, not getBoundingClientRect: the panel is
      // mid-animation when this first runs (scaleY from 0.55), and a transformed
      // box would size the silhouette to the squash and then fight it.
      const w = menu.offsetWidth;
      const h = menu.offsetHeight;
      setSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
    };

    // In a layout effect, so the first paint already has the silhouette: a
    // dropdown that appears and grows its outline a frame later is the flicker
    // this whole component is meant to stop.
    measure();
    // The session picker switches between a list, a "new name" form and a
    // delete confirmation while it stays open, and the panel's height follows.
    const observer = new ResizeObserver(measure);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [menuRef]);

  if (!size || size.w <= 0 || size.h <= 0) return null;

  const shape: OutlineShape = { w: size.w, h: size.h, flushLeft };
  const left = flushLeft ? 0 : MENU_FLARE;
  // Room for the clipped stroke on the outside, plus the flare the box has to
  // overflow to draw the mouth.
  const vx = -left - STROKE;
  const vy = -STROKE;
  const vw = left + size.w + MENU_FLARE + STROKE * 2;
  const vh = size.h + STROKE * 2;

  return (
    <svg
      className={`menu-outline ${closing ? "closing" : ""}`}
      aria-hidden="true"
      width={vw}
      height={vh}
      viewBox={`${vx} ${vy} ${vw} ${vh}`}
      // The same two variables the panel's own box is placed by, rather than a
      // copy of the numbers: the anchor positions the panel inline, so anything
      // measured here would be a frame behind it on the open.
      style={{
        left: `calc(var(--menu-left, 0px) ${signed(vx)})`,
        top: `calc(var(--menu-top, calc(100% + 2px)) ${signed(vy)})`,
        // The panel's top-left inside this box: the shape animates from there,
        // exactly where the panel's own content animates from.
        transformOrigin: `${-vx}px ${-vy}px`,
      }}
    >
      <defs>
        <clipPath id={id}>
          <path d={outlinePath(shape)} />
        </clipPath>
      </defs>
      <path className="menu-outline-fill" d={outlinePath(shape)} />
      <path
        className="menu-outline-stroke"
        d={borderPath(shape)}
        clipPath={`url(#${id})`}
      />
    </svg>
  );
}
