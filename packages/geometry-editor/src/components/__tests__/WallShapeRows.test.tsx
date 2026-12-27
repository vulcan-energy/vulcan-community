// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// @vitest-environment jsdom
import React, { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { WallShapeRows, type WallShapeCommit } from '../WallShapeRows';
import { openingInHost, type ProfileLineFace, type ProfilePoint } from '../../lib/profileLineFace';
import type { WallRoofEdge } from '../../lib/wallEdgeFromRoofs';

// Stands in for the store: commits become the next props, as they do in ElementCreator.
function Harness({ roof, onCommit }: { roof: { current: ProfilePoint[] | null }; onCommit: (c: WallShapeCommit) => void }) {
  const [state, setState] = useState<{ face: ProfileLineFace | null; height: number }>({ face: null, height: 2.5 });
  const fitRoof = (edge: 'top' | 'bottom'): WallRoofEdge | null =>
    edge === 'bottom' && roof.current ? { profile: roof.current, roofNames: ['Rear roof'] } : null;
  return (
    <WallShapeRows
      widthM={4}
      face={state.face}
      height={state.height}
      roofModes
      fitRoof={fitRoof}
      onCommit={(c) => {
        onCommit(c);
        setState((s) => ('face' in c ? { ...s, face: c.face } : { face: null, height: c.flatHeight }));
      }}
    >
      <input aria-label="Height" readOnly value={state.height} />
    </WallShapeRows>
  );
}

const lastFace = (spy: ReturnType<typeof vi.fn>): ProfileLineFace => {
  const c = spy.mock.calls.at(-1)![0] as WallShapeCommit;
  if (!('face' in c)) throw new Error('expected a face commit');
  return c.face;
};
const edge = (name: 'top' | 'bottom') => within(screen.getByTestId(`wall-shape-${name}`));

describe('WallShapeRows', () => {
  it('adds a point without changing the shape and removes a chosen middle point', () => {
    const onCommit = vi.fn();
    render(<Harness roof={{ current: null }} onCommit={onCommit} />);

    expect(screen.getByLabelText('Height')).toBeTruthy();
    fireEvent.click(edge('top').getByRole('button', { name: 'Custom' }));
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '+ Add point' }));
    // Still flat at 2.5 m, now with three points: stored as a face so the point stays.
    expect(lastFace(onCommit).top_profile).toEqual([{ t: 0, h: 2.5 }, { t: 0.5, h: 2.5 }, { t: 1, h: 2.5 }]);

    fireEvent.click(screen.getByRole('button', { name: '+ Add point' }));
    fireEvent.change(screen.getByLabelText('Top point 3 height above base (m)'), { target: { value: '3' } });
    expect(lastFace(onCommit).top_profile.map((p) => p.h)).toEqual([2.5, 2.5, 3, 2.5]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove top point 2' }));
    expect(lastFace(onCommit).top_profile).toEqual([{ t: 0, h: 2.5 }, { t: 0.5, h: 3 }, { t: 1, h: 2.5 }]);
  });

  it('keeps each row\'s typed text on its own point when a middle point goes', () => {
    render(<Harness roof={{ current: null }} onCommit={vi.fn()} />);
    fireEvent.click(edge('top').getByRole('button', { name: 'Custom' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add point' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Add point' }));
    // Text that is not a number stays in its field and is not stored.
    fireEvent.change(screen.getByLabelText('Top point 3 height above base (m)'), { target: { value: 'x' } });

    fireEvent.click(screen.getByRole('button', { name: 'Remove top point 2' }));
    expect((screen.getByLabelText('Top point 2 height above base (m)') as HTMLInputElement).value).toBe('x');
    expect((screen.getByLabelText('Top point 3 height above base (m)') as HTMLInputElement).value).not.toBe('x');
  });

  it('seeds a custom bottom from the roof line and shows Refit when the roof moves', () => {
    const onCommit = vi.fn();
    const roof = { current: [{ t: 0, h: 0 }, { t: 1, h: 1 }] as ProfilePoint[] | null };
    const { rerender } = render(<Harness roof={roof} onCommit={onCommit} />);

    fireEvent.click(edge('bottom').getByRole('button', { name: 'On roof' }));
    expect(lastFace(onCommit)).toMatchObject({ bottom_profile: roof.current, bottom_mode: 'roof' });
    expect(edge('bottom').getByText('Rear roof')).toBeTruthy();
    expect(screen.queryByText('Roof changed')).toBeNull();

    roof.current = [{ t: 0, h: 0 }, { t: 1, h: 1.4 }];
    rerender(<Harness roof={roof} onCommit={onCommit} />);
    expect(screen.getByText('Roof changed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refit' }));
    expect(lastFace(onCommit).bottom_profile).toEqual(roof.current);
    expect(screen.queryByText('Roof changed')).toBeNull();

    fireEvent.click(edge('bottom').getByRole('button', { name: 'Custom' }));
    const face = lastFace(onCommit);
    expect(face.bottom_profile).toEqual(roof.current);
    expect(face.bottom_mode).toBeUndefined();
    expect((screen.getByLabelText('Bottom point 2 height above base (m)') as HTMLInputElement).value).toBe('1.4');
  });

  it('shows a roof fit that runs through the top in the sketch, with its error, and does not commit it', () => {
    const onCommit = vi.fn();
    render(<Harness roof={{ current: [{ t: 0, h: 1.25 }, { t: 0.62, h: 2.6 }, { t: 1, h: 3.43 }] }} onCommit={onCommit} />);
    fireEvent.click(edge('bottom').getByRole('button', { name: 'On roof' }));

    expect(screen.getByRole('alert').textContent).toBe('Top must be above bottom (from 2.48 m to 4.00 m). Raise the top or lower the bottom there.');
    expect(onCommit).not.toHaveBeenCalled();
    expect(document.querySelector('.wall-shape-sketch-wall.is-invalid')).not.toBeNull();
    // The sketch marks the stretch the message names: 2.48 m to 4.00 m of the 4 m wall.
    const band = screen.getByTestId('wall-shape-overlap');
    const sx = (m: number) => 20 + (m / 4) * 260;
    expect(Number(band.getAttribute('x'))).toBeCloseTo(sx(2.48), 0);
    expect(Number(band.getAttribute('width'))).toBeCloseTo(sx(4) - sx(2.48), 0);
  });

  it('gives a window a Bottom row of Flat or Custom, with no roof modes', () => {
    const onCommit = vi.fn();
    render(
      <WallShapeRows widthM={1} face={null} height={1.2} roofModes={false} fitRoof={() => null} onCommit={onCommit}>
        <input aria-label="Height" readOnly value={1.2} />
      </WallShapeRows>,
    );
    expect(edge('bottom').getAllByRole('button').map((b) => b.textContent)).toEqual(['Flat', 'Custom']);
    fireEvent.click(edge('bottom').getByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('Bottom point 2 height above base (m)'), { target: { value: '1' } });
    expect(lastFace(onCommit).bottom_profile).toEqual([{ t: 0, h: 0 }, { t: 1, h: 1 }]);
  });

  it('draws a window as a window in its wall: legend Window, Wall and Sill, never Base', () => {
    const host = { widthM: 4, offsetM: 1, baseM: 1, reversed: false, top: [{ t: 0, h: 2.5 }, { t: 1, h: 2.5 }], bottom: [{ t: 0, h: 0 }, { t: 1, h: 0 }] };
    render(
      <WallShapeRows widthM={1.2} face={null} height={1.3} roofModes={false} fitRoof={() => null} onCommit={vi.fn()}
        opening={{ label: 'Window', baseLabel: 'Sill', host }}>
        {null}
      </WallShapeRows>,
    );
    const legend = document.querySelector('.wall-shape-legend')!;
    expect([...legend.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['Window', 'Wall', 'Sill']);
    expect(screen.getByRole('img', { name: 'Window in its wall, seen face-on' })).toBeTruthy();
    // The wall is drawn faint behind the window, and the sill line sits at the window's base.
    expect(document.querySelector('.wall-shape-sketch-host')).not.toBeNull();
    const sill = document.querySelector('.wall-shape-sketch-sill')!;
    const window = document.querySelector('.wall-shape-sketch-wall')!;
    const ys = window.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[1]));
    expect(Number(sill.getAttribute('y1'))).toBeCloseTo(Math.max(...ys), 5);
  });

  it('places an opening drawn against its wall the right way round, and inside the wall', () => {
    const wall = { coordinates: [{ x: 0, y: 0 }, { x: 4, y: 0 }], height: 2.5, base_height: 0 };
    // Drawn right to left, 1 m to 2.2 m along the wall.
    const against = openingInHost({ coordinates: [{ x: 2.2, y: 0 }, { x: 1, y: 0 }], base_height: 1 }, wall)!;
    expect(against).toMatchObject({ widthM: 4, reversed: true, baseM: 1 });
    expect(against.offsetM).toBeCloseTo(1, 6);
    expect(openingInHost({ coordinates: [{ x: 1, y: 0 }, { x: 2.2, y: 0 }] }, wall)!.reversed).toBe(false);
    // Overhanging the wall's end: drawn ending at the end.
    expect(openingInHost({ coordinates: [{ x: 3.5, y: 0 }, { x: 4.7, y: 0 }] }, wall)!.offsetM).toBeCloseTo(2.8, 6);

    render(
      <WallShapeRows widthM={1.2} face={null} height={1.3} roofModes={false} fitRoof={() => null} onCommit={vi.fn()}
        opening={{ label: 'Window', baseLabel: 'Sill', host: against }}>
        {null}
      </WallShapeRows>,
    );
    // Its first end (0 m) is the wall's far one.
    const x = (text: string) => Number(screen.getByText(text).getAttribute('x'));
    expect(x('0 m')).toBeGreaterThan(x('1.20 m'));
  });

  it('names a door with no wall a door, on its base line, with no wall drawn', () => {
    render(
      <WallShapeRows widthM={1} face={null} height={2} roofModes={false} fitRoof={() => null} onCommit={vi.fn()}
        opening={{ label: 'Door', baseLabel: 'Base', host: null }}>
        {null}
      </WallShapeRows>,
    );
    const legend = document.querySelector('.wall-shape-legend')!;
    expect([...legend.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['Door', 'Base']);
    expect(document.querySelector('.wall-shape-sketch-host')).toBeNull();
    // The flat top's height is the size row's Height: the Top row adds no second input.
    expect(edge('top').queryByRole('textbox')).toBeNull();
  });

  it('shows an invalid edit and does not commit it', () => {
    const onCommit = vi.fn();
    render(<Harness roof={{ current: null }} onCommit={onCommit} />);
    fireEvent.click(edge('bottom').getByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('Bottom point 2 height above base (m)'), { target: { value: '3' } });

    expect(screen.getByRole('alert').textContent).toBe('Top must be above bottom (at 4.00 m). Raise the top or lower the bottom there.');
    expect(onCommit).not.toHaveBeenCalled();
    expect(edge('bottom').getByRole('button', { name: 'On roof' })).toHaveAccessibleDescription('No pitched roof is under this wall between its base and its top. Pick Custom to set the bottom by hand.');
  });

  it('follows a face replaced outside the rows (undo), never writing a stale Under roof', () => {
    const onCommit = vi.fn();
    const roofTop = { kind: 'profiled-line-face' as const, top_profile: [{ t: 0, h: 2 }, { t: 0.5, h: 3 }, { t: 1, h: 2 }], bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }], top_mode: 'roof' as const };
    const fitRoof = (e: 'top' | 'bottom'): WallRoofEdge | null => (e === 'top' ? { profile: roofTop.top_profile, roofNames: ['Roof'] } : null);
    const rows = (face: ProfileLineFace) => (
      <WallShapeRows widthM={4} face={face} height={2.5} roofModes fitRoof={fitRoof} onCommit={onCommit}>
        <input aria-label="Height" readOnly value={2.5} />
      </WallShapeRows>
    );
    const { rerender } = render(rows(roofTop));
    expect(edge('top').getByRole('button', { name: 'Under roof' }).getAttribute('aria-pressed')).toBe('true');

    const custom: ProfileLineFace = { kind: 'profiled-line-face', top_profile: [{ t: 0, h: 2 }, { t: 0.5, h: 2.8 }, { t: 1, h: 2 }], bottom_profile: roofTop.bottom_profile };
    rerender(rows(custom));
    expect(edge('top').getByRole('button', { name: 'Custom' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(edge('bottom').getByRole('button', { name: 'Custom' }));
    fireEvent.click(screen.getAllByRole('button', { name: '+ Add point' }).at(-1)!);
    expect(lastFace(onCommit).top_mode).toBeUndefined();
    expect(lastFace(onCommit).top_profile).toEqual(custom.top_profile);
  });
});
