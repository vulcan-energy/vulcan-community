// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useLayoutEffect, useRef, useState } from 'react';
import { roofLongSectionView, roofSectionView, roofSectionSummary, type RoofLongSectionInput, type RoofSectionInput, type RoomField } from '../lib/roofSectionView';
import type { SvgLabel } from '../lib/heatingSizingView';
import './RoofSection.css';

/** Content width from which the section is drawn inline; narrower panels get one summary line. */
const INLINE_MIN_PX = 320;

/** Open state of the narrow disclosure, kept for the browser session. */
let narrowOpen = false;

function Label({ label, className }: { label: SvgLabel; className?: string }) {
  return <text className={className} x={label.x} y={label.y} textAnchor={label.anchor}>{label.text}</text>;
}

/** A value the user can edit: a click (or Enter) focuses its field. */
function Link({ label, onClick }: { label: SvgLabel; onClick: () => void }) {
  return (
    <text
      className="roof-section__link"
      x={label.x}
      y={label.y}
      textAnchor={label.anchor}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter') onClick(); }}
    >{label.text}</text>
  );
}

export function RoofSection({ input, onEdit }: { input: RoofSectionInput; onEdit?: (field: 'pitch' | RoomField) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState(narrowOpen);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const cs = getComputedStyle(el);
      setWidth(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const view = roofSectionView(input);
  const summary = roofSectionSummary(input);
  const summaryLine = <><strong>Section</strong> · {summary}</>;
  const inline = width >= INLINE_MIN_PX;

  let body;
  if (!view) {
    body = <p className="roof-section__summary">{summaryLine}</p>;
  } else {
    const drawing = (
      <svg className="roof-section__svg" viewBox={`0 0 ${view.width} ${view.height}`} role="img" aria-label={`Section across the ridge: ${summary}`}>
        <path className={`roof-section__roof${view.room ? ' roof-section__roof--void' : ''}`} d={view.outline} />
        {view.room ? <path className="roof-section__room" d={view.room.outline} /> : null}
        {view.room?.lines.map((l) => <line key={`${l.x1} ${l.y2}`} className="roof-section__wall" {...l} />)}
        <line className="roof-section__eaves" {...view.eavesLine} />
        {view.ticks.map((t) => <line key={t.x} className="roof-section__eaves" x1={t.x} x2={t.x} y1={t.y1} y2={t.y2} />)}
        <Label label={view.labels.ridge} />
        <Label label={view.labels.eaves} />
        <Label label={view.labels.fill} className="roof-section__fill" />
        {input.pitch.editable && onEdit ? <Link label={view.labels.pitch} onClick={() => onEdit('pitch')} /> : <Label label={view.labels.pitch} />}
        {view.room?.links.map(({ label, field }) => (onEdit ? <Link key={field} label={label} onClick={() => onEdit(field)} /> : <Label key={field} label={label} />))}
      </svg>
    );
    body = inline ? <div className="roof-section__box">{drawing}</div> : (
      <>
        <button type="button" className="roof-section__summary roof-section__toggle" aria-expanded={open} onClick={() => { narrowOpen = !open; setOpen(!open); }}>
          <span>{summaryLine}</span><span aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>
        {open ? <div className="roof-section__box">{drawing}</div> : null}
      </>
    );
  }
  return <div ref={ref} className="roof-section">{body}</div>;
}

/**
 * The section along the ridge under Room position: the roof from end to end, each end named, and
 * the room where it is. `input.preview`: the room where a pointed-at choice would put it, dashed.
 */
export function RoofLongSection({ input, label }: { input: RoofLongSectionInput; label: string }) {
  const view = roofLongSectionView(input);
  return (
    <div className="roof-section__box">
      <svg className="roof-section__svg" viewBox={`0 0 ${view.width} ${view.height}`} role="img" aria-label={label}>
        <path className="roof-section__roof roof-section__roof--void" d={view.outline} />
        {view.room ? <rect className="roof-section__room" {...view.room} /> : null}
        {view.preview ? <rect className="roof-section__preview" data-testid="room-position-preview" {...view.preview} /> : null}
        <line className="roof-section__eaves" {...view.floorLine} />
        {view.ends.map((l) => <Label key={`${l.x} ${l.y}`} label={l} />)}
        <Label label={view.title} />
      </svg>
    </div>
  );
}
