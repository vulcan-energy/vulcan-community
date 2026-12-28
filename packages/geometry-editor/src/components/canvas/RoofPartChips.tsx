// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The selected roof part's chips on the plan: one per wall along the outline, or per line of walls the roof cannot draw apart (`edgeChoices`; a click moves it on through
// eaves, gable, half-hip and abuts, less abuts where it is never valid (`abutsNeverValid`); a party wall's is fixed), "↻ Turn" at the ridge where the
// roof is not fixed, the ridge height, and the junction of an L or T plan (which wing runs through) where that is a choice
// between two roofs (`junctionIsChoice`).
// Pointer or focus on a chip previews what its click draws (`preview`, the same draw on a copy). A click the draw refuses
// changes nothing, and the chip's next click moves on from the type it tried, so a refused type cannot trap the chip.

import { useMemo, useState } from 'react';
import type { Element } from '../../geometry/types';
import type { RoofEdgeType } from '../../lib/fitRoof';
import type { ChoiceDraw } from '../../lib/choicePreview';
import { usePreviewChoice } from '../../lib/useChoicePreview';
import { abutsNeverValid, edgeChoices, fitRoofPart, junctionIsChoice, ROOF_SHAPE_LABELS, roofEdgeTypes, roofParameters, roofOutline, roofRoom, roofShape, roomHeight, turnedEdges, type RoofBasis, type RoofParameters } from '../../lib/roofPart';
import { clearOfPanels, overlaps, type VisibleCanvas } from '../../lib/canvasPanels';
import type { RectBounds } from '../../lib/labelUtils';
import '../HemieBundleEditor.css';

type P = { x: number; y: number };
const mid = (a: P, b: P, k = 0.5) => ({ x: a.x + k * (b.x - a.x), y: a.y + k * (b.y - a.y) });
const NEXT: Record<RoofEdgeType, RoofEdgeType> = { eaves: 'gable', gable: 'half-hip', 'half-hip': 'abuts', abuts: 'eaves' };

/**
 * The value an edge's chip moves on to: the next in the cycle, less abuts on an edge where it is never
 * valid (a free edge under a room or vaulted ceiling). A click on any other value the draw refuses shows
 * the refusal with its fix, and the next click moves on from it (`RoofPartChips`).
 */
export const nextEdgeType = (now: RoofEdgeType, abutsValid: boolean): RoofEdgeType =>
  NEXT[now] === 'abuts' && !abutsValid ? NEXT.abuts : NEXT[now];

/** The widest a chip gets (px): one that names several walls in line shortens the names (`.roof-chip--long`). */
export const CHIP_MAX_WIDTH = 180;
const chipTextWidth = (text: string) => text.length * 6.5 + 16;
/** A chip's box on screen (px), from its text: as `.roof-chip` sets it (11 px text, 7 px padding). */
export const chipBox = (text: string) => ({ width: Math.min(chipTextWidth(text), CHIP_MAX_WIDTH), height: 20 });

/** How many chip places out from its point a chip looks for a free place, where the canvas does not end first. */
const MOST_PLACES = 40;

/**
 * Where a chip's box goes (its top left, px): `gap` px off its point `s0` along `u`, moved clear of `obstacles` (the panels
 * and the chips placed before it) inside the canvas (`clearOfPanels`); where that is not free, one chip further out, then
 * further, to the canvas's edge; then the same way back past its point. With no free place on the canvas, the first.
 */
export function placeChip(s0: P, u: P, gap: number, size: { width: number; height: number }, obstacles: readonly RectBounds[], visible: VisibleCanvas | null): { x: number; y: number } {
  const { width, height } = size;
  const step = Math.abs(u.x) * width + Math.abs(u.y) * height + 4;
  const at = (n: number) => clearOfPanels({ x: s0.x + (gap + n * step) * u.x - width / 2, y: s0.y + (gap + n * step) * u.y - height / 2, width, height }, obstacles, visible);
  const free = (t: { x: number; y: number }) => !obstacles.some((o) => overlaps({ ...t, width, height }, o));
  const onCanvas = (n: number) => {
    const c = { x: s0.x + (gap + n * step) * u.x, y: s0.y + (gap + n * step) * u.y };
    return !visible || (c.x >= 0 && c.x <= visible.width && c.y >= 0 && c.y <= visible.height);
  };
  for (const sign of [1, -1]) {
    for (let n = sign > 0 ? 0 : -1; Math.abs(n) <= MOST_PLACES && onCanvas(n); n += sign) {
      const t = at(n);
      if (free(t)) return t;
    }
  }
  return at(0);
}

/** A chip's refused type: the type its last click tried, on the model the draw refused it on. */
type Refused = { on: Record<string, Element>; wall: string; type: RoofEdgeType };
/** The type a chip's next click moves on from: the type the draw refused on its wall, else its own. */
const movesFrom = (refused: Refused | null, on: Record<string, Element>, wall: string, type: RoofEdgeType) => (refused?.on === on && refused.wall === wall ? refused.type : type);
/** What a click leaves: nothing refused when the draw takes it, else the type it tried (a Turn or junction click tries none: the wall's stays). */
const refusedBy = (drawn: boolean, tried: Refused | null) => (was: Refused | null) => (drawn ? null : tried ?? was);

export function RoofPartChips({ anchor, elementsById, basis, toScreen, panels = [], visible = null, commit, preview }: {
  anchor: Element;
  elementsById: Record<string, Element>;
  /** The floors, north and settings the roof's fit reads (`useRoofBasis`): the Junction chip asks the converter's room rule. */
  basis: RoofBasis;
  toScreen: (p: P) => P;
  /** The panels over the canvas (`readCanvasPanels`) and the canvas below the page header: a chip stays clear of them, where it can be clicked. */
  panels?: readonly RectBounds[];
  visible?: VisibleCanvas | null;
  /** `at`: the chip clicked, its box on screen, which a refusal shows beside; `label`: what the click does, which the refusal starts with. False when the draw is refused. */
  commit: (next: Partial<RoofParameters>, at: RectBounds, label: string) => boolean;
  /** What `commit(next)` would draw, or null when the draw is refused (nothing to show). */
  preview: (next: Partial<RoofParameters>) => ChoiceDraw | null;
}) {
  // The chip's preview, named for the Preview note.
  const show = usePreviewChoice(({ next, label }: { next: Partial<RoofParameters>; label: string }) => {
    const drawn = preview(next);
    return drawn && { ...drawn, label };
  });
  const p = roofParameters(anchor);
  // The type the last click tried on a chip (by its edge's wall) and the draw refused, on the model it was refused on.
  const [refused, setRefused] = useState<Refused | null>(null);
  // Fitted once per change to the model, not on every pan or zoom.
  const view = useMemo(() => {
    const elements = Object.values(elementsById);
    const outline = p && roofOutline(elements, p);
    // An outline Vulcan cannot cut shows no chips: the roof editor names the problem (`roofPartFit`).
    if (!p || !outline || 'problem' in outline || p.flat) return null;
    const fit = fitRoofPart(outline, p);
    // The ridge height the section and 3D show: a room in the roof shifts the fitted roof.
    const measured = p.use === 'room' && 'faces' in fit ? roofRoom(outline, p, fit) : null;
    const room = measured && !('problem' in measured) ? measured : null;
    const ridge = 'faces' in fit ? (room ? roomHeight(room, fit.ridge.height) : fit.ridge.height) : 0;
    return { outline, fit, ridge, junction: junctionIsChoice(anchor, elementsById, basis), types: roofEdgeTypes(outline, p), choices: edgeChoices(elements, outline, p, (type, e) => nextEdgeType(movesFrom(refused, elementsById, e.wall, type), !abutsNeverValid(p, e))), turned: turnedEdges(outline, p) };
  }, [p, anchor, elementsById, basis, refused]);
  if (!p || !view) return null;
  const { outline, fit, ridge, junction, types, choices, turned } = view;
  // The chips placed so far: each next chip keeps clear of them as of a panel, so every chip can be clicked (a wall
  // shorter than a chip puts its chip on its neighbour's).
  const taken: RectBounds[] = [];
  const leaders: Array<{ key: string; from: P; to: P }> = [];
  /**
   * `act`: what a click commits and says it does (for the Preview note), and what a refused click leaves (the type it
   * tried). `out`: a model-space direction to push the chip off its point by 16 px (edge chips sit outside the wall).
   * `text`: the chip's text, for its size on screen.
   */
  const chip = (key: string, at: P, text: string, body: React.ReactNode, className: string, act?: { next: Partial<RoofParameters>; label: string; refused: Refused | null }, out?: P) => {
    const s0 = toScreen(at);
    // A point off the canvas shows no chip: kept inside the canvas, it would stand over another's place. A point under
    // the page header keeps its chip, moved below the header.
    if (visible && (s0.x < 0 || s0.x > visible.width || s0.y < 0 || s0.y > visible.height)) return null;
    const s1 = out ? toScreen({ x: at.x + out.x, y: at.y + out.y }) : s0;
    const len = Math.hypot(s1.x - s0.x, s1.y - s0.y) || 1;
    // The way it moves off its point on screen: outward for an edge chip, else down.
    const u = out ? { x: (s1.x - s0.x) / len, y: (s1.y - s0.y) / len } : { x: 0, y: 1 };
    const { width, height } = chipBox(text);
    const placed = placeChip(s0, u, out ? 16 : 0, { width, height }, [...panels, ...taken], visible);
    taken.push({ ...placed, width, height });
    const s = { x: placed.x + width / 2, y: placed.y + height / 2 };
    // A chip moved off its place beside its point has a line from the point to it, so it says which wall it is.
    if (Math.hypot(s.x - s0.x, s.y - s0.y) > (out ? 16 : 0) + 1) leaders.push({ key, from: s0, to: s });
    // The Preview note: what the click does, and the shape it gives when the shape changes (the Shape field's name).
    const named = () => {
      const { next, label } = act!;
      const shape = roofShape(outline, { ...p, ...next });
      return { next, label: shape !== roofShape(outline, p) ? `${label}. The roof becomes ${ROOF_SHAPE_LABELS[shape]}` : label };
    };
    // A chip past the widest shows its names cut short, in full on hover and to a screen reader.
    const long = chipTextWidth(text) > CHIP_MAX_WIDTH;
    const box = { className: `roof-chip ${className}${long ? ' roof-chip--long' : ''}`, style: { left: s.x, top: s.y, ...(long ? { maxWidth: CHIP_MAX_WIDTH } : {}) }, ...(long ? { title: text } : {}) };
    return act ? (
      <button key={key} type="button" {...box} {...(long ? { 'aria-label': text } : {})} onMouseDown={(e) => e.stopPropagation()}
        onPointerEnter={() => show(named())} onFocus={() => show(named())} onPointerLeave={() => show(null)} onBlur={() => show(null)}
        onClick={(e) => {
          e.stopPropagation();
          show(null);
          setRefused(refusedBy(commit(act.next, { ...placed, width, height }, act.label), act.refused));
        }}>{body}</button>
    ) : (
      <span key={key} {...box}>{body}</span>
    );
  };
  // A mono roof has no ridge: Turn sits halfway from the middle of the plan to the low side.
  const mono = types.filter((t) => t === 'eaves').length === 1;
  const middle = outline.edges.reduce((c, e) => ({ x: c.x + e.a.x / outline.edges.length, y: c.y + e.a.y / outline.edges.length }), { x: 0, y: 0 });
  const low = outline.edges[types.indexOf('eaves')];
  const centre = low ? mid(middle, mid(low.a, low.b)) : middle;
  const hip = (i: number) => 'faces' in fit && fit.faces.some((f) => f.edge === i && f.ring.length === 3);
  const chips = (
    <>
      {choices.map(({ edge: e, walls, index: i, type, edges }, k) => {
        const key = `e${k}`;
        // A third of the way along: a ridge ending at a gable or party edge ends at its middle.
        const at = mid(e.a, e.b, 0.3);
        // Outward: right of the edge on a counter-clockwise outline.
        const out = { x: e.b.y - e.a.y, y: -(e.b.x - e.a.x) };
        const name = walls.filter(Boolean).join(', ') || e.wall || `Edge ${i + 1}`;
        if (e.fixed === 'party') return chip(key, at, 'Party · gable', <><span className="roof-chip__k">Party · </span>gable</>, 'roof-chip--party', undefined, out);
        if (e.fixed === 'abuts') return chip(key, at, `${name} · abuts`, <><span className="roof-chip__k">{name} · </span>abuts</>, '', undefined, out);
        const act = { next: { edges }, label: `${name} to ${edges[walls[0]!]}`, refused: { on: elementsById, wall: e.wall, type: edges[walls[0]!]! } };
        const shown = `${type}${type === 'eaves' && hip(i) ? ' (hip)' : ''}`;
        return chip(key, at, `${name} · ${shown}`, <><span className="roof-chip__k">{name} · </span>{shown}</>, '', act, out);
      })}
      {turned && 'faces' in fit ? chip('turn', mono ? centre : mid(fit.ridge.a, fit.ridge.b), '↻ Turn', '↻ Turn', 'roof-chip--on', { next: { edges: turned }, label: 'Turn the ridge', refused: null }) : null}
      {'faces' in fit && fit.junctionAt && junction
        ? chip('junction', fit.junctionAt, `Junction: ${fit.mainThrough ? 'main runs through' : 'swapped'}`, <><span className="roof-chip__k">Junction: </span>{fit.mainThrough ? 'main runs through' : 'swapped'}</>, 'roof-chip--on', { next: { junction: (fit.junction + 1) % fit.junctions }, label: 'Swap the junction', refused: null })
        : null}
      {/* The ridge label last: the chips a click acts on keep their places. */}
      {'faces' in fit && !mono && fit.ridge.height > 0 && Math.hypot(fit.ridge.b.x - fit.ridge.a.x, fit.ridge.b.y - fit.ridge.a.y) > 0.5
        ? chip('ridge', mid(fit.ridge.a, fit.ridge.b, turned ? 0.2 : 0.5), `ridge at ${(outline.eaves + ridge).toFixed(2)} m`, `ridge at ${(outline.eaves + ridge).toFixed(2)} m`, 'roof-chip--quiet')
        : null}
    </>
  );
  return (
    <div className="roof-chips">
      {leaders.length ? (
        // Lines stop at the visible canvas: none crosses the bar over it.
        <svg className="roof-chips__leaders" aria-hidden="true" style={visible ? { clipPath: `inset(${visible.top}px 0 0 0)` } : undefined}>
          {leaders.map(({ key, from, to }) => <line key={key} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />)}
        </svg>
      ) : null}
      {chips}
    </div>
  );
}
