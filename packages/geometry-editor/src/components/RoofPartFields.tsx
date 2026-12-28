// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The Roof part's fields in the part editor: shape (it sets every edge; edge chips on the plan
// take the exceptions), one pitch control (a category or typed degrees, never both), the use and
// the section across the ridge. Each change refits the roof in place.

import { useRef, useState } from 'react';
import { roundToTwoDecimals } from '../geometry/constants';
import { roofProfileAlong, type RoofFit } from '../lib/fitRoof';
import {
  midTerrace,
  PITCH_CATEGORY_DEGREES,
  ROOF_SHAPE_LABELS,
  ROOM_FIELD_LABELS,
  ROOM_WALLS_OPTIONS,
  defaultRoomPosition,
  roofEdgeTypes,
  roomEndGables,
  roomIsShorter,
  runsAlongRidge,
  roofPitchDegrees,
  roofRoom,
  roomSection,
  roomSpan,
  roofWings,
  roomHeight,
  outlineWallName,
  roomOverChoice,
  roomOverChoices,
  roomOverShown,
  wingSection,
  spanPoint,
  roofShape,
  shapeEdges,
  roofShapeLabel,
  type PartRoofFit,
  type RoofParameters,
  type RoofPitchCategory,
  type RoofRoom,
  type RoomEndGable,
  ROOM_AS_WIDE_NOTE,
  type RoofSpan,
  type RoofShape,
  type StoreyOutline,
} from '../lib/roofPart';
import type { HemieBundleKind } from '../lib/hemieBundles';
import { formatOrientationLabel } from '../stores/namingStore';
import { Labelled } from './PartFieldLabel';
import { CompactSegmentedControl } from './WindowDetailControls';
import { StandardDropdown } from './StandardDropdown';
import { StandardInput } from './StandardInput';
import { RoofLongSection, RoofSection } from './RoofSection';

const SHAPES = (['hipped', 'gable', 'half-hip', 'mono', 'flat', 'mansard', 'gambrel'] as const).map((value) => ({ value, label: ROOF_SHAPE_LABELS[value] }));
const CATEGORIES: RoofPitchCategory[] = ['Steep', 'Average', 'Moderate'];
const fmt = (n: number) => String(roundToTwoDecimals(n));
/** Degrees to 0.1°, whole ones without ".0" (45°, 25.5°). */
const deg = (n: number) => `${Number(n.toFixed(1))}°`;

/** A number field that commits on Enter or leaving it; blank clears the value. */
function NumberInput({ value, label, unit, placeholder, invalid, onCommit }: {
  value: number | undefined;
  label: string;
  unit: string;
  placeholder?: string;
  /** A blank value the roof needs: marked as invalid. */
  invalid?: boolean;
  onCommit: (value: number | undefined) => void;
}) {
  return (
    <StandardInput
      type="number"
      value={value === undefined ? '' : String(value)}
      unit={unit}
      aria-label={label}
      aria-invalid={invalid || undefined}
      placeholder={placeholder}
      onBlur={(e) => {
        const text = e.target.value.trim();
        const next = text === '' ? undefined : Number(text);
        if (next !== value) onCommit(next);
      }}
      variant="ghost"
      size="md"
    />
  );
}

export interface RoofPartView {
  parameters: RoofParameters;
  outline: StoreyOutline | null;
  fit: PartRoofFit | null;
  /** A room Vulcan cannot draw: the roof's fit without the room, for the room's fields only (no `fit`). */
  roomFit?: PartRoofFit;
  /** The knee walls whose height is not the part's Knee wall height (`kneeWallsApart`). */
  kneesApart?: Array<{ name: string; height: number; typed: boolean }>;
}

/** The category HEM:EPC takes for a roof sent with no pitch, as a picked one is named. */
const BLANK_PITCH: RoofPitchCategory = 'Average';

/** What HEM:EPC is told about the pitch, and the angle drawn; for a blank pitch, the default it draws. */
function pitchSource(p: RoofParameters, part: HemieBundleKind | undefined, epc: boolean, mansard: boolean, fit: PartRoofFit | null): string | null {
  // A mansard is sent at the mean of both pitches: the converter's notice on the roof says so (`roof` in hemie.rs).
  if (mansard && epc) return null;
  const lowered = fit?.defaultPitch;
  if (p.pitchChoice === undefined && lowered !== undefined) return `${epc ? 'Sent as' : 'Drawn at'} ${lowered}° (default): the steepest pitch that keeps this roof below the roof behind it.`;
  // A blank pitch sends none: HEM:EPC takes Average (`roof_part` in hemie.rs). A part's roof draws at its kind's default.
  if (p.pitchChoice === undefined) return epc && !part ? `Sent as ${BLANK_PITCH} (default) · drawn at ${PITCH_CATEGORY_DEGREES[BLANK_PITCH]}°.` : `Drawn at ${fmt(roofPitchDegrees(p, part))}° (default).`;
  if (typeof p.pitchChoice === 'number') return epc ? `Sent as ${fmt(p.pitchChoice)}° (Custom).` : `Drawn at ${fmt(p.pitchChoice)}°.`;
  const at = PITCH_CATEGORY_DEGREES[p.pitchChoice];
  return epc ? `Sent as ${p.pitchChoice} · drawn at ${at}°.` : `Drawn at ${at}°.`;
}

export function RoofPartFields({ view, epc, commit, offset }: {
  view: RoofPartView;
  /** HEM:EPC for an existing building: it is told the pitch category. */
  epc: boolean;
  commit: (next: Partial<RoofParameters>) => void;
  /** The model's north offset: the way a gable faces. */
  offset: number;
}) {
  const { parameters: p, outline, fit } = view;
  const fields = useRef<HTMLDivElement>(null);
  const focus = (field: string) => fields.current?.parentElement?.querySelector<HTMLInputElement>(`[data-field="${field}"] input`)?.focus();
  const isRoom = p.use === 'room';
  const measured = isRoom && outline && fit ? roofRoom(outline, p, fit) : null;
  const room = measured && !('problem' in measured) ? measured : null;
  // As picked: Mansard shows (and asks for its break) before it can be drawn.
  const shape = outline ? roofShape(outline, p, true) : 'custom';
  const types = outline ? roofEdgeTypes(outline, p) : [];
  const mansard = shape === 'mansard' || shape === 'gambrel';
  const drawnShape = outline ? roofShape(outline, p) : 'custom';
  const mansardDrawn = drawnShape === 'mansard' || drawnShape === 'gambrel';
  const source = pitchSource(p, outline?.part, epc, mansardDrawn, fit);
  const mainPitch = fit?.defaultPitch ?? roofPitchDegrees(p, outline?.part);
  const pitchText = p.flat ? '' : mansardDrawn ? `${fmt(mainPitch)}° / ${fmt(p.upperPitch ?? 0)}°` : `${fmt(mainPitch)}°`;
  const pickShape = (next: Exclude<RoofShape, 'custom'>) => {
    if (!outline || next === shape) return;
    if (next === 'flat') {
      commit({ flat: true, mansard: undefined, ...(isRoom ? { use: undefined } : {}) });
      return;
    }
    // A mansard and a room in the roof do not go together: the later choice wins.
    const toMansard = next === 'mansard' || next === 'gambrel';
    commit({ flat: undefined, mansard: toMansard ? true : undefined, ...(toMansard && isRoom ? { use: undefined } : {}), edges: shapeEdges(outline, fit, next === 'mansard' ? 'hipped' : next === 'gambrel' ? 'gable' : next) });
  };
  // A mid-terrace's party walls are both ends: hipped, half-hip and gambrel would draw the same roof as gable ends and mansard.
  const terrace = !!outline && midTerrace(outline);
  const options = [...SHAPES.filter((o) => !terrace || !['hipped', 'half-hip', 'gambrel'].includes(o.value)), ...(shape === 'custom' ? [{ value: 'custom' as const, label: 'Custom' }] : [])]
    .map((o) => ({ value: o.value, label: outline ? roofShapeLabel(outline, o.value) : o.label }));

  return (
    <>
      <Labelled label="Shape" tip="shape" kind="Roof">
        <StandardDropdown
          value={shape}
          onChange={(value) => { if (value !== 'custom') pickShape(value as Exclude<RoofShape, 'custom'>); }}
          options={options}
          aria-label="Shape"
          variant="ghost"
          size="md"
        />
      </Labelled>
      {!p.flat && !isRoom ? (
        <Labelled label="Pitch" tip={outline?.part === 'bay' ? 'bayPitch' : outline?.part ? 'conservatoryPitch' : 'pitch'} kind="Roof">
          <div className="part-editor__pitch">
            <CompactSegmentedControl
              ariaLabel="Pitch"
              value={(typeof p.pitchChoice === 'string' ? p.pitchChoice : '') as RoofPitchCategory}
              options={CATEGORIES.map((c) => ({ value: c, label: `${c}\n≈${PITCH_CATEGORY_DEGREES[c]}°` }))}
              onChange={(c) => commit({ pitchChoice: c === p.pitchChoice ? undefined : c })}
            />
            <div className="part-editor__pitch-or" data-field="pitch">
              <span>or</span>
              <NumberInput
                label="Pitch in degrees"
                unit="°"
                value={typeof p.pitchChoice === 'number' ? p.pitchChoice : undefined}
                onCommit={(value) => commit({ pitchChoice: value })}
              />
            </div>
          </div>
          {source ? <div className="field-source-note">{source}</div> : null}
        </Labelled>
      ) : null}
      {mansard ? (
        <div className="part-editor__two" data-message-row>
          <Labelled label="Break height" tip="breakHeight" fieldKey="breakHeight" kind="Roof">
            <NumberInput label="Break height" unit="m" invalid={p.breakHeight === undefined} value={p.breakHeight} onCommit={(breakHeight) => commit({ breakHeight })} />
          </Labelled>
          <Labelled label="Upper pitch" tip="upperPitch" fieldKey="upperPitch" kind="Roof">
            <NumberInput label="Upper pitch" unit="°" invalid={p.upperPitch === undefined} value={p.upperPitch} onCommit={(upperPitch) => commit({ upperPitch })} />
          </Labelled>
        </div>
      ) : null}
      {types.includes('half-hip') && !p.flat ? (
        <Labelled label="Half-hip height" tip="halfHipHeight" fieldKey="halfHipHeight" kind="Roof">
          <NumberInput label="Half-hip height" unit="m" invalid={p.halfHipHeight === undefined} value={p.halfHipHeight} onCommit={(halfHipHeight) => commit({ halfHipHeight })} />
        </Labelled>
      ) : null}
      {/* A part's roof is over heated space, as the part is: it has no use to choose. */}
      {!p.flat && !p.part ? (
        <div data-field-key="use">
        <Labelled label="Use" tip="use" kind="Roof">
          <CompactSegmentedControl
            ariaLabel="Use"
            value={p.use ?? 'loft'}
            options={[
              { value: 'loft', label: 'Loft' },
              ...(mansard ? [] : [{ value: 'room' as const, label: 'Room in roof' }]),
              { value: 'vaulted', label: 'Vaulted ceiling' },
            ]}
            onChange={(use) => commit({ use: use === 'loft' ? undefined : use })}
          />
        </Labelled>
        </div>
      ) : null}
      <div ref={fields} hidden />
      {fit && outline ? (
        <RoofSection
          input={{
            points: room ? roomSection(room, room.span.across ? wingSection(fit, room.span) : fit.section.points) : fit.section.points,
            eaves: outline.eaves,
            pitch: room ? { text: deg(room.pitch), editable: false } : { text: pitchText, editable: !p.flat && !isRoom },
            use: p.use ?? 'loft',
            ...(room ? { room: { inset: (room.w - room.wi) / (room.mono ? 1 : 2), knee: room.hw, ceiling: room.hv, ceilingWidth: room.wc, width: room.wi, mono: room.mono, setIn: room.setIn } } : {}),
          }}
          onEdit={focus}
        />
      ) : null}
      {/* With the outline gone the notice line says so; the room's fields need the outline. */}
      {isRoom && !p.flat && outline ? <RoomFields parameters={p} outline={outline} fit={fit ?? view.roomFit ?? null} commit={commit} offset={offset} room={room} kneesApart={view.kneesApart ?? []} /> : null}
    </>
  );
}

const two = (n: number | undefined) => (n === undefined ? '—' : `${n.toFixed(2)} m`);
const MIDDLE = 'middle';
/** Room position's stored value: none for the middle, else the gable's wall. */
const positionOf = (value: string): Partial<RoofParameters> => ({ roomPosition: value === MIDDLE ? undefined : value });

/**
 * The section along the ridge for Room position: the roof's ends named as the choices name them,
 * the room where it is, and where `previewed` would put it. West (or the first end) on the left.
 */
function longSection(outline: StoreyOutline, p: RoofParameters, fit: RoofFit, span: RoofSpan, room: RoofRoom,
  choices: Array<{ value: string; label: string }>, endGables: RoomEndGable[], previewed: string | null) {
  const along = (q: { x: number; y: number }) => q.x * span.ax.x + q.y * span.ax.y - span.lo;
  const end = (i: 0 | 1) => endGables.find((g) => g.end === i);
  const name = (i: 0 | 1) => { const g = end(i); return g ? [`${g.party ? 'Party' : 'External'} gable`, formatOrientationLabel(g.faces, 'long')] : ['Hip end']; };
  const moved = previewed === null ? null : roofRoom(outline, { ...p, ...positionOf(previewed) }, fit);
  // A wing's ridge: where the roof along its middle is highest.
  const wingRidge = () => {
    const [c0, c1] = span.across!;
    const line = (s: number) => spanPoint(span, s, (c0 + c1) / 2);
    const profile = roofProfileAlong(fit.faces, line(span.lo), line(span.lo + span.length));
    const height = Math.max(...profile.map((q) => q.h));
    const top = profile.filter((q) => q.h >= height - 1e-3).map((q) => q.t * span.length);
    return { a: Math.min(...top), b: Math.max(...top), height };
  };
  const ridgeOf = span.across ? wingRidge() : { a: along(fit.ridge.a), b: along(fit.ridge.b), height: fit.ridge.height };
  const shown = moved && !('problem' in moved) ? moved : null;
  // Faces east (or the far end faces west): drawn the other way round.
  const east = (g: RoomEndGable | undefined) => !!g && Math.sin((g.faces * Math.PI) / 180) > 0.1;
  const flip = end(0) ? east(end(0)) : !!end(1) && !east(end(1));
  const s = (x: number) => (flip ? span.length - x : x);
  const box = (r: RoofRoom | null) => r && { from: flip ? span.length - r.from - r.l : r.from, l: r.l, h: r.hv };
  const ridge = [s(ridgeOf.a), s(ridgeOf.b)].sort((a, b) => a - b) as [number, number];
  const ends: [string[], string[]] = flip ? [name(1), name(0)] : [name(0), name(1)];
  // The names the sketch shows under its ends, for a screen reader: "External gable (West)".
  const said = ([name, faces]: string[]) => (faces ? `${name} (${faces})` : name);
  const at = (value: string | undefined) => (value === undefined || value === MIDDLE ? 'in the middle' : `against the ${choices.find((c) => c.value === value)?.label.toLowerCase() ?? value}`);
  return {
    input: { length: span.length, ridge, eaves: roomHeight(room, 0), height: roomHeight(room, ridgeOf.height), ends, room: box(room), preview: box(shown) },
    label: `Section along the ridge: left ${said(ends[0])}, right ${said(ends[1])}; the room ${at(p.roomPosition)}${shown ? `; pointed at: ${at(previewed!)}` : ''}.`,
  };
}

/** A room in the roof: HEM:EPC's measurements. The full width and length come from the fit; the pitch from the measurements. */
function RoomFields({ parameters: p, outline, fit, commit, offset, room, kneesApart }: {
  parameters: RoofParameters;
  outline: StoreyOutline;
  fit: RoofFit | null;
  commit: (next: Partial<RoofParameters>) => void;
  offset: number;
  room: RoofRoom | null;
  kneesApart: Array<{ name: string; height: number; typed: boolean }>;
}) {
  const setIn = p.roomWalls === 'set-in';
  const spanOrProblem = fit ? roomSpan(outline, fit, p) : null;
  const span = spanOrProblem && !('problem' in spanOrProblem) ? spanOrProblem : null;
  // Room over: the whole roof, or one wing of an L or T.
  const wings = fit ? roofWings(fit) : [];
  const overOptions = roomOverChoices(outline, fit, offset);
  // The choice the room is at, by any wall that names it; blank while it is to set (`roomSpan`'s problem).
  const over = fit ? roomOverChoice(outline, overOptions, fit, span)?.value ?? '' : '';
  // Moving the room starts it again at the full length there.
  const overCommit = (value: string) => { const choice = overOptions.find((o) => o.value === value); if (choice) commit(choice.set); };
  // Room position: Middle, or against a gable at an end of the ridge; only for a shorter room.
  const endGables = fit && span ? roomEndGables(outline, p, fit, offset, span) : [];
  const shorter = !!span && roomIsShorter(p.roomLength, span.length);
  // Each choice, and why one cannot be drawn (`roofRoom`, the draw's rule) when another can.
  const choices = [{ value: MIDDLE, label: 'Middle' }, ...endGables.map((g) => ({ value: g.wall, label: `${g.party ? 'Party' : 'External'} gable (${formatOrientationLabel(g.faces, 'long')})` }))]
    .map((o) => {
      const drawn = fit ? roofRoom(outline, { ...p, ...positionOf(o.value) }, fit) : null;
      return { ...o, problem: drawn && 'problem' in drawn ? drawn.problem : undefined };
    });
  // The choice under the pointer or focus: the section along the ridge shows the room there.
  const [previewed, setPreviewed] = useState<string | null>(null);
  const along = fit && span && room ? longSection(outline, p, fit, span, room, choices, endGables, previewed) : null;
  const positions = choices.map(({ problem, ...o }) => (problem && choices.some((c) => !c.problem) ? { ...o, disabled: true, title: problem } : o));
  // A room made shorter takes the default position; one made full length drops its position.
  const lengthCommit = (roomLength: number | undefined) => {
    const now = !!span && roomIsShorter(roomLength, span.length);
    commit({ roomLength, ...(now && !shorter ? { roomPosition: defaultRoomPosition(endGables) } : !now ? { roomPosition: undefined } : {}) });
  };
  // `required`: the room needs this value, so a blank one is marked invalid; an optional one is 0 when blank.
  const field = (key: 'roomWidth' | 'kneeWallHeight' | 'maxCeilingHeight' | 'ceilingWidth', required = false) => (
    <div data-field={key} data-field-key={key}>
      <Labelled label={ROOM_FIELD_LABELS[key]} tip={key} kind="Roof">
        <NumberInput label={ROOM_FIELD_LABELS[key]} unit="m" invalid={required && p[key] === undefined} placeholder={required ? undefined : '0'} value={p[key]} onCommit={(value) => commit({ [key]: value })} />
        {/* A height typed on a knee wall stays through a redraw (`kneeHeightTyped`): each wall not at this height, as it is. */}
        {key === 'kneeWallHeight' ? kneesApart.map((k) => <div key={k.name} className="field-source-note">{k.name}: {fmt(k.height)} m{k.typed ? ', set on the wall' : ''}.</div>) : null}
        {/* Set in within `ROOM_ROUNDING_M` of the full width: `roofRoom` draws it with common walls. */}
        {key === 'roomWidth' && room && !room.setIn ? <div className="field-source-note">{ROOM_AS_WIDE_NOTE}</div> : null}
      </Labelled>
    </div>
  );
  const types = roofEdgeTypes(outline, p);
  const gableEdges = outline.edges.filter((_, i) => types[i] === 'gable' || types[i] === 'half-hip');
  const gables = gableEdges.map((e) => (e.fixed === 'party' ? 'Party' : 'External'));
  const hips = roofShape(outline, p) === 'mono' ? 0 : Math.max(0, 2 - gables.length);
  // A room shorter than the roof ends in a wall to the loft at each end short of a gable; a gable
  // along the ridge (a mono roof's high wall) stays beside it.
  // Room position names its gable by any wall along it (`outlineWallName`).
  const position = p.roomPosition === undefined ? undefined : outlineWallName(outline, p.roomPosition);
  const against = endGables.find((g) => g.wall === position);
  // Under a wing: each end a gable or hip end where the room reaches a closed end, else a wall to the loft.
  const wingEnds = room && span?.across
    ? ([0, 1] as const).map((end) => {
      const reaches = end === 0 ? room.from < 1e-6 : room.from + room.l > room.length - 1e-6;
      if (!reaches || span.open![end]) return 'Wall to the loft';
      const g = endGables.find((x) => x.end === end);
      return g ? (g.party ? 'Party' : 'External') : 'Hip end';
    })
    : null;
  const ends = wingEnds ?? (room?.shorter && span
    ? [
      ...gableEdges.filter((e) => runsAlongRidge(span, e) || e.wall === against?.wall).map((e) => (e.fixed === 'party' ? 'Party' : 'External')),
      ...Array<string>(against ? 1 : 2).fill('Wall to the loft'),
    ]
    : [...gables, ...Array<string>(hips).fill('Hip end')]);
  return (
    <>
      {/* Shown while it names a wall, so a roof no longer in wings can go back to Whole roof. */}
      {roomOverShown(p, wings) ? (
        <div data-field="roomWing" data-field-key="roomWing">
          <Labelled label={ROOM_FIELD_LABELS.roomWing} tip="roomWing" kind="Roof">
            <StandardDropdown aria-label={ROOM_FIELD_LABELS.roomWing} value={over} options={overOptions.map(({ value, label }) => ({ value, label }))} onChange={overCommit} variant="ghost" size="md" />
          </Labelled>
        </div>
      ) : null}
      <div className="part-editor__two" data-message-row>
        <Labelled label={ROOM_FIELD_LABELS.fullWidth} readout={two(span?.w)} tip="fullWidth" kind="Roof" />
        {/* Blank: the room runs the roof's full length, the placeholder. */}
        <div data-field="roomLength" data-field-key="roomLength">
          <Labelled label={ROOM_FIELD_LABELS.length} tip="length" kind="Roof" source={p.roomLength === undefined && span ? 'from the drawing' : undefined}>
            <NumberInput label={ROOM_FIELD_LABELS.length} unit="m" placeholder={span ? span.length.toFixed(2) : '—'} value={p.roomLength} onCommit={lengthCommit} />
          </Labelled>
        </div>
      </div>
      {shorter && (endGables.length || p.roomPosition !== undefined) ? (
        <div data-field="roomPosition">
          <Labelled label={ROOM_FIELD_LABELS.roomPosition} tip="roomPosition" kind="Roof">
            <CompactSegmentedControl
              ariaLabel={ROOM_FIELD_LABELS.roomPosition}
              value={position ?? MIDDLE}
              options={positions}
              onChange={(value) => commit(positionOf(value))}
              onPreview={setPreviewed}
            />
          </Labelled>
          {along ? <RoofLongSection input={along.input} label={along.label} /> : null}
        </div>
      ) : null}
      <Labelled label={ROOM_FIELD_LABELS.roomWalls} tip="roomWalls" kind="Roof" value={setIn ? 'set-in' : 'common'}>
        <CompactSegmentedControl
          ariaLabel={ROOM_FIELD_LABELS.roomWalls}
          value={setIn ? 'set-in' : 'common'}
          options={[...ROOM_WALLS_OPTIONS]}
          onChange={(walls) => commit({ roomWalls: walls === 'set-in' ? 'set-in' : undefined, ...(walls === 'set-in' ? {} : { roomWidth: undefined }) })}
        />
      </Labelled>
      <div className="part-editor__two" data-message-row>
        {setIn ? field('roomWidth', true) : null}
        {field('kneeWallHeight', !setIn)}
      </div>
      <div className="part-editor__two" data-message-row>
        {field('maxCeilingHeight', true)}
        {field('ceilingWidth')}
      </div>
      <div className="part-editor__two" data-message-row>
        {room ? <Labelled label={ROOM_FIELD_LABELS.roomPitch} readout={deg(room.pitch)} tip="roomPitch" kind="Roof" source="from the measurements" /> : null}
        <Labelled label={ROOM_FIELD_LABELS.gables} readout={ends.join(' · ') || '—'} tip="gables" kind="Roof" />
      </div>
    </>
  );
}
