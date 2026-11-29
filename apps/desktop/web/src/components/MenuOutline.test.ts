import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MENU_FLARE, borderPath, outlinePath } from "./MenuOutline";

/**
 * The beaker corner is geometry, so it is asserted as geometry.
 *
 * Every previous version of this corner was judged by pixels, and pixels lost:
 * a probe scanning a band wide enough to find the panel's edge also found the
 * bar's border and the next trigger, and the readings contradicted each other
 * three sessions running. The shape is a pure function of the panel's box, so
 * what can be nailed down is nailed down here — the boundary retreats inward as
 * it descends, both joins are tangent, nothing bulges past the mouth, and the
 * drawn border *is* the fill's boundary rather than a second geometry that has
 * to agree with it.
 */

const W = 400;
const H = 200;
const FLARE = MENU_FLARE;

type Cubic = [number, number, number, number, number, number];

/** The cubic segments of a path, as [x1, y1, x2, y2, x, y]. */
const cubics = (d: string): Cubic[] =>
  [...d.matchAll(/C([^A-Za-z]+)/g)].map(
    (m) => m[1]!.trim().split(/[\s,]+/).map(Number) as Cubic,
  );

/** A point on the cubic that starts at `p0`. */
const at = (p0: [number, number], c: Cubic, t: number): [number, number] => {
  const u = 1 - t;
  const [x1, y1, x2, y2, x3, y3] = c;
  return [
    u * u * u * p0[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
    u * u * u * p0[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
  ];
};

describe("the dropdown's silhouette", () => {
  const fill = outlinePath({ w: W, h: H, flushLeft: false });
  const border = borderPath({ w: W, h: H, flushLeft: false });
  // The right throat runs from the mouth's corner down to the body's wall; the
  // left one runs the other way, from the wall up to the mouth.
  const rightStart: [number, number] = [W + FLARE, 0];
  const rightEnd: [number, number] = [W, FLARE];
  const leftStart: [number, number] = [0, FLARE];
  const leftEnd: [number, number] = [-FLARE, 0];

  it("hangs the mouth one flare outside the body and closes the path", () => {
    assert.ok(fill.startsWith(`M${-FLARE},0 H${W + FLARE} `), fill);
    assert.ok(fill.endsWith("Z"), fill);
  });

  it("draws the same throat in the fill and in the border", () => {
    // What every previous attempt got wrong: the arc and the panel's border were
    // two geometries kept in agreement by hand. Here they are the same numbers.
    assert.deepEqual(cubics(border), cubics(fill));
  });

  it("joins the mouth and the wall with no step", () => {
    const [right, left] = cubics(fill);
    assert.deepEqual(at(rightStart, right!, 0), rightStart);
    assert.deepEqual(at(rightStart, right!, 1), rightEnd);
    assert.deepEqual(at(leftStart, left!, 0), leftStart);
    assert.deepEqual(at(leftStart, left!, 1), leftEnd);
  });

  it("is tangent to the mouth horizontally and to the wall vertically", () => {
    const [right, left] = cubics(fill);
    // Tangent at an end is the direction to its control point: horizontal out of
    // the mouth means the first control shares the mouth's y, vertical into the
    // wall means the second shares the wall's x.
    assert.equal(right![1], 0);
    assert.equal(right![2], W);
    // The left throat runs the other way, wall to mouth: vertical at the wall
    // (control 1 shares its x) and horizontal at the mouth (control 2 shares
    // its y).
    assert.equal(left![0], 0);
    assert.equal(left![3], 0);
  });

  it("cuts inward instead of bulging outward", () => {
    // The acceptance test the pixel probes kept failing: measured down the
    // throat, the boundary's x must decrease (material removed) and its y must
    // increase, and no point may sit outside the mouth it hangs from.
    const right = cubics(fill)[0]!;
    let previous = at(rightStart, right, 0);
    for (let i = 1; i <= 64; i += 1) {
      const next = at(rightStart, right, i / 64);
      assert.ok(next[0] < previous[0], `x moved outward at t=${i / 64}`);
      assert.ok(next[1] > previous[1], `y did not descend at t=${i / 64}`);
      assert.ok(next[0] <= rightStart[0], "material added outside the mouth");
      previous = next;
    }
    // Halfway down it is the quarter circle centred outside the body, not the
    // straight chord (which would be half the flare, 9px, from either end).
    const quarter = FLARE * (1 - Math.SQRT1_2);
    const [mx, my] = at(rightStart, right, 0.5);
    assert.ok(Math.abs(mx - (W + quarter)) < 0.05, `midpoint x ${mx}`);
    assert.ok(Math.abs(my - quarter) < 0.05, `midpoint y ${my}`);
  });

  it("leaves the mouth's top edge out of the border, so no line crosses the join", () => {
    // The border traces the boundary from one mouth corner round to the other,
    // extended 2px past both ends so the clip removes the caps. Nothing is drawn
    // along y=0 between them: that is the bar's edge, and the panel's material
    // covers it instead.
    assert.ok(border.startsWith(`M${W + FLARE},-2 L${W + FLARE},0 `), border);
    assert.ok(border.endsWith(`L${-FLARE},-2`), border);
  });

  it("has no left throat when the panel's wall is the bar's wall", () => {
    const flushFill = outlinePath({ w: W, h: H, flushLeft: true });
    const flushBorder = borderPath({ w: W, h: H, flushLeft: true });
    assert.ok(flushFill.startsWith("M0,0 "), flushFill);
    assert.equal(cubics(flushFill).length, 1);
    assert.equal(cubics(flushBorder).length, 1);
    assert.ok(!flushFill.includes(`${-FLARE}`), flushFill);
    assert.ok(flushBorder.endsWith("L0,-2"), flushBorder);
  });
});
