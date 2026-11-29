# The dropdown's "beaker" corner

**Status: resolved (build 171).** Read this before touching the corner; it is
the requirements, the mechanism, and — the part that cost four sessions — how to
measure it without lying to yourself.

---

## 1. What is being asked for

The top bar has dropdown buttons. When one opens, a panel appears below it. The
panel and the bar are meant to read as **one silhouette** — a beaker: the bar is
the mouth, the panel is the body, and the mouth is **wider** than the body, so the
join on each side is a **concave** quarter circle (a throat / scoop): the sharp
corner between the bar's bottom edge and the panel's wall is cut away and the arc
is what is left of the boundary.

Requirements, in priority order:

1. **No seams.** A 0px step where the curve meets the mouth (horizontal) and where
   it meets the body's wall (vertical). This is the whole task.
2. **No hand-kept numbers.** Positions, sizes and clamping come from the DOM at
   runtime, and the curve is derived from the panel's own wall — not a
   pseudo-element offset by a number that must agree with a border by eye.
3. **One geometry.** One path, one coordinate system, no second decoration to
   keep in register.
4. **Clamping includes the overhang.** The mouth is wider than the body, so
   clamping by the body alone hangs the mouth outside the window at 520px.
5. **Flush-left is square.** The leftmost dropdown's wall *is* the bar's wall, so
   its top-left corner is square and only the top-right is scooped.
6. Unmounted when shut, not merely transparent.
7. The bar's bottom border must not read as a line across the mouth.

## 2. What ships

- `apps/desktop/web/src/components/MenuOutline.tsx` — `MENU_FLARE = 18`,
  `outlinePath()` (the fill: mouth, concave throat, wall, rounded bottom, the
  other side mirrored), `borderPath()` (the same boundary without the mouth's top
  edge, extended 2px past both ends so its caps land outside the fill and are
  clipped). The `<svg>` is sized from the panel's `offsetWidth`/`offsetHeight`
  (not `getBoundingClientRect`: the panel is mid-`scaleY` when this first runs)
  and placed by `--menu-left`/`--menu-top`, the same variables the anchor
  positions the panel with. `flushLeft` removes the left throat from the path.
- The concave bow is the quarter circle **centred below the mouth's end**:
  tangent to the mouth at `(w + flare, 0)` and to the wall at `(w, flare)`, so the
  control points are `(w + flare - k, 0)` and `(w, flare - k)`, `k = 0.5523 × 18`.
  The other bow (the shoulder) bulges outward and is not this shape.
- The fill and the border are two paths over **identical coordinates**. The stroke
  is drawn at 4px and clipped to the fill, so the visible band is the inner 2px —
  the same 2px the bar's border occupies inside the bar. A centred stroke would
  straddle the edge; a separate stroked circle drifts off the band at the
  tangencies, and that drift *is* the seam every earlier attempt had.
- `.session-menu` is a transparent box: no border, no background, no shadow, no
  backdrop blur, no radius. The shape is the path, so anything that follows the
  element's rectangle is wrong by construction — a blur under it stops at the
  rectangle (a haze inside the throat) or blurs the silhouette's own edge.
- `useMenuAnchor` reserves `MENU_FLARE` on the right and (unless flush-left) on
  the left, and returns `flushLeft: origin === "wall"`.
- Both dropdowns render `<MenuOutline>` as a sibling of the panel, gated on
  `open`.

## 3. How it is verified

Two mechanisms, and the second is the one that ended four sessions of guessing.

**The geometry is a pure function, so it is unit-tested** —
`src/components/MenuOutline.test.ts`: the fill and the border have the same
cubics, the endpoints are the tangency points (`(w+18,0)`, `(w,18)`), the tangents
at those ends are horizontal/vertical, the boundary's x *decreases* down the
throat and never leaves the mouth, the midpoint is the quarter circle
(`0.2929 × flare`) not the chord, the border omits the mouth's top edge, and the
flush-left shape has one cubic and no negative x.

**The rendered shape is sampled by the browser itself.** With the app running
with `--remote-debugging-port=9333` (a WebView2 is reachable on that port while
the app is up), attach over CDP and ask the fill path directly:

```js
const f = document.querySelector('.menu-outline-fill');
const inv = f.getScreenCTM().inverse();
const inside = (x, y) => f.isPointInFill(new DOMPoint(x, y).matrixTransform(inv));
// walk a row for the boundary's x; walk a column for the bottom edge
```

`isPointInFill` + `getScreenCTM` give the boundary in page coordinates to 0.25px,
through the open animation, with no rasterising and no chrome to confuse. Measured
on the shipped shape (panel 404 × 110 at 16,78):

```
row   78.5 80.5 84.5 88.5 92.5 96.5 110.5 170.5 180.5 185.5
left    16   16   16   16   16   16    16    16  17.75 22.25
right 433.8 428.8  424 421.5 420.3 420   420   420 418.3 413.8
bottom: 188 at every x; the fill tracks the panel's bottom within 0.5px at every
frame of `push-open` (110 vs 110.25: `offsetHeight` rounds).
```

**The fill's opacity and the band's width are pixels**, from a magenta mask
(`.shell { background: #ff00ff }`, everything else `visibility: hidden`, and
`filter: none` on the outline so the shadow cannot be mistaken for material):

```
magenta holes inside the body (rows top+2 .. bottom-20): 0
rows 80..85 across the body (the bar's border's own rows): 0
outside the wall, x 421..430: all magenta (nothing bleeds out)
left band x=16,17 = (74,73,72) at rows 100 .. 170, fill from 18
right band x=419,420, bottom band y=186,187, both 2px, hard edges
```

At 520 wide (via `Emulation.setDeviceMetricsOverride`) all three dropdowns keep
their mouths inside: flush-left mouth 16..382, chained 20..371, end-anchored
20..456, in a 520px window.

## 4. Why the measurements kept lying

Read this before building a probe; every one of these produced a wrong conclusion
at least once.

- **A PNG cannot be looked at.** `read()` on an image returns "the image will be
  omitted", and the separate vision model contradicted itself on two readings of
  the same corner. Everything must be numbers.
- **"The rightmost lit pixel" is not the boundary.** In the mouth's rows the bar's
  own border is legitimately visible *beyond* the mouth's end, and the panel's
  stroke band sits 2px *inside* the boundary, so a luminance scan reports the
  band's outer edge, the bar's border, or the next trigger depending on the row.
  That is how the same corner measured 714, 713 and 706 in one session.
- **Other chrome overlaps the corner.** A notification toast (`.notices`)
  rendered exactly over the mouth and truncated the fill in every probe until it
  was hidden. Check `document.elementFromPoint` at the pixels you are reading
  before believing they are yours.
- **The band is 2px inside, deliberately.** Any predicate that asks "is this pixel
  border-coloured" answers about the band, not the boundary. Use
  `isPointInFill` when you want the boundary.
- **An isolated HTML file is the control.** The same `<path>` + `clipPath` +
  convention-identical CSS in a plain page separates "my geometry is wrong" from
  "something in the app paints over it". It settled exactly that this session.
- **Check the curve against its analytic value, not its shape.** The quarter
  circle's midpoint is `0.2929 × radius` in from each edge; that one number caught
  a mental model that had the arc centred on the panel's corner instead of below
  the mouth's end, and both readings had looked plausible in ASCII.

## 5. Repo rules you must follow (not optional)

- `AGENTS.md` and `CLAUDE.md` are both mandatory reading.
- Commit the moment the tree is coherent; stage **your own paths** only, never
  `git add -A`.
- Before committing: `npm run check:boundaries`, `check:theme`, `typecheck`,
  `test`, `lint`, `build` — all six, in that order. `npm test` is one item.
- `apps/desktop/web/src/styles.css` is **LF** in the index; a CRLF-preserving
  write makes the diff a whole-file rewrite (`git diff --numstat` tells you).
- Build number: `bash scripts/build-number.sh` (171 after this commit). Version
  fields move only at a release the user ordered; releases are gated on the user.
- Push after verifying, then check CI *and* "Desktop packages" are green.
