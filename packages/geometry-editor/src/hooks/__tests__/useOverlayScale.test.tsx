// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { useLayoutEffect, useRef } from 'react';
import { useStore } from 'zustand';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';

/** A file's page as a picture: page 3 is A1, the others A3, as a PNG states its size in bytes 16 to 24. */
const pagePng = (file: string, page: number) => {
  const bytes = new Uint8Array(40).fill(page, 24);
  bytes.set(new TextEncoder().encode(file), 25);
  new DataView(bytes.buffer).setUint32(16, page === 3 ? 4768 : 2384);
  new DataView(bytes.buffer).setUint32(20, page === 3 ? 3370 : 1684);
  return bytes;
};
// jsdom does not run pdf.js: the page picture is the one part the test makes.
vi.mock('../../lib/overlayPdfImport', () => ({
  openOverlayPdfDocument: async (file: File) => ({ file, pdf: await file.text(), numPages: 4 }),
  renderOverlayPdfPageToBlob: async () => new Blob(['preview']),
  renderOverlayPdfPageToFile: async (pdf: string, page: number, name: string) => new File([pagePng(pdf, page)], name, { type: 'image/png' }),
  readOverlayPdfPlan: async () => ({ lines: new Float64Array(), pictureShare: 0 }),
  findOverlayPlanCorners: async () => new Float32Array(),
}));

import { OverlayPanel } from '../../components/canvas/OverlayPanel';
import { isFloorDrawn } from '../../lib/planReader/drawPlan';
import { drawFromPlanOff } from '../useDrawFromPlan';
import { createGeometryStore } from '../../stores/geometryStore';
import { useOverlay } from '../useOverlay';

type Overlay = ReturnType<typeof useOverlay>;
let store: ReturnType<typeof createGeometryStore>;
let files: Map<string, Blob>;
let overlay: Overlay;
/** Holds each write to the workspace until it resolves. */
let writes: Promise<void>;
const noop = () => undefined;

const workspaceResourcePort = {
  ...unavailableGeometryWorkspaceResourcePort,
  availability: 'available' as const,
  readFile: async (path: string) => {
    const file = files.get(path);
    if (!file) throw new Error(`No file ${path}`);
    return file as File;
  },
  writeBytes: async (path: string, content: Blob | BufferSource) => { await writes; files.set(path, content as Blob); },
  ensureDirectory: async () => undefined,
};
const VIEW = { scale: 1, panOffset: { x: 0, y: 0 }, canvasCenter: { x: 0, y: 0 }, stageSize: { width: 1000, height: 800 } };

const startBox = vi.fn();

/** The hook, the panel and the store, wired as GeometryCanvas wires them. */
function Harness() {
  const state = useStore(store);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = useOverlay({
    workspaceResourcePort, ...VIEW,
    currentFloorZ: state.currentFloorZ,
    guideOverlay: state.guideOverlay,
    guideOverlayByFloor: state.guideOverlayByFloor, guideOverlaySourceByFloor: state.guideOverlaySourceByFloor,
    setGuideOverlay: state.setGuideOverlay, setGuideOverlaySource: state.setGuideOverlaySource,
    updateGuideOverlay: state.updateGuideOverlay, scaleGuideOverlays: state.scaleGuideOverlays,
  });
  useLayoutEffect(() => { overlay = current; });
  return (
    <OverlayPanel
      {...current}
      guideOverlay={state.guideOverlay} guideOverlaySource={current.planSource}
      guideOverlayByFloor={state.guideOverlayByFloor} currentFloorZ={state.currentFloorZ}
      updateGuideOverlay={state.updateGuideOverlay} clearGuideOverlay={state.clearGuideOverlay}
      drawFromPlan={{ step: 'off', off: drawFromPlanOff(state.guideOverlay, true, isFloorDrawn(state.elementsById, state.currentFloorZ), state.currentFloorZ), startBox, stop: noop }}
      overlayFileInputRef={fileInput} onResetDrawingState={noop} setPanOffset={noop} {...VIEW}
    />
  );
}

beforeEach(() => {
  files = new Map();
  writes = Promise.resolve();
  store = createGeometryStore({ defaultDefaultsPath: null });
  store.getState().seedHistory('open');
  vi.stubGlobal('Image', class { width = 2384; height = 1684; decode = async () => undefined; });
  // jsdom's own have no arrayBuffer.
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
  vi.spyOn(console, 'warn');
  URL.createObjectURL = () => 'blob:plan';
  URL.revokeObjectURL = noop;
  render(<Harness />);
});
afterEach(() => {
  cleanup();
  expect(console.warn).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
const onFloor = (z: number) => act(async () => { store.getState().setCurrentFloorZ(z); });
const record = (z: number) => store.getState().guideOverlayByFloor[z]!;
const move = (x: number, y: number) => act(async () => { store.getState().updateGuideOverlay({ pos_m: { x, y } }); });

async function importFile(text: string, page?: number, name = page ? 'plans.pdf' : 'plan.png') {
  await act(async () => {
    await overlay.handleOverlayFileChosen(new File([text], name, { type: page ? 'application/pdf' : 'image/png' }));
  });
  if (page) {
    act(() => { overlay.setOverlayPdfImportPage(page); });
    await act(async () => { await overlay.confirmOverlayPdfImport(); });
  }
  await settle();
}

/** Two clicks on the plan `distPx` picture pixels apart, then the length and Apply. */
async function calibrate(distPx: number, realM: string) {
  if (!overlay.overlayCalibrateMode) fireEvent.click(screen.getByRole('button', { name: /alibrate$/ }));
  act(() => {
    const point = { canvas: { x: 0, y: 0 }, world: { x: 0, y: 0 }, imgPx: { x: 0, y: 0 } };
    overlay.overlayCalFirstRef.current = point;
    overlay.overlayCalSecondRef.current = point;
    overlay.overlayCalDistPxRef.current = distPx;
    overlay.setOverlayCalStep(2);
    overlay.setOverlayCalRealM(realM);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
  await waitFor(() => expect(overlay.overlayCalibrateMode).toBe(false));
  await settle();
}

it.each([
  ['another PDF of the same name and page size', () => importFile('plan B', 1)],
  ['a page of another size of the same PDF', () => importFile('plan A', 3)],
  ['a picture', () => importFile('picture')],
])('%s has no scale and opens Calibrate', async (_, replace) => {
  await importFile('plan A', 1);
  expect(overlay.overlayCalibrateMode).toBe(true);
  await calibrate(300, '3');
  expect(record(0).pxPerM).toBe(100);

  await replace();
  expect([record(0).pxPerM, record(0).calibration]).toEqual([undefined, undefined]);
  expect([overlay.showOverlayPanel, overlay.overlayCalibrateMode, overlay.overlayCalFirstRef.current]).toEqual([true, true, null]);
});

it.each([
  ['another page of the same PDF and size', () => importFile('plan A', 1), () => importFile('plan A', 2)],
  ['the same PDF page again, under a new name', () => importFile('plan A', 1), () => importFile('plan A', 1, 'renamed.pdf')],
  ['the same picture again', () => importFile('picture'), () => importFile('picture')],
])('%s keeps its scale and does not ask', async (_, first, again) => {
  await first();
  await calibrate(300, '3');
  await again();
  expect(record(0)).toMatchObject({ pxPerM: 100, calibration: { real_m: 3 } });
  expect(overlay.overlayCalibrateMode).toBe(false);
});

it('a plan takes the scale it has on another floor', async () => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await onFloor(1);
  await importFile('plan B', 1);
  await calibrate(150, '3');
  await importFile('plan A', 2);
  expect(record(1).pxPerM).toBe(100);
});

it('a recalibration reaches each floor with the same page, in one undo step, and the floors stay lined up', async () => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await move(0, 0);
  await onFloor(1); // Its own copy of the page, moved: its picture point (1000, 400) is over the floor below's corner.
  await move(-10, 4);
  await onFloor(2); // The same page from a second import, at another position.
  await importFile('plan A', 1);
  await move(-4, 1);
  await onFloor(3); // Another page, another file and another page size.
  await importFile('plan A', 2);
  await onFloor(4);
  await importFile('plan B', 1);
  await calibrate(150, '3');
  await onFloor(5);
  await importFile('plan A', 3);
  await calibrate(600, '3');
  const others = [record(3), record(4), record(5)];
  store.getState().saveToHistory('set up');
  const before = store.getState().guideOverlayByFloor;
  const steps = store.getState().history.length;

  await onFloor(0);
  await calibrate(300, '6');
  expect([0, 1, 2].map((z) => [record(z).pxPerM, record(z).pos_m])).toEqual([
    [50, { x: 0, y: 0 }], [50, { x: -20, y: 8 }], [50, { x: -8, y: 2 }],
  ]);
  const at = (z: number, px: number, py: number) => [record(z).pos_m.x + px / record(z).pxPerM!, record(z).pos_m.y - py / record(z).pxPerM!];
  expect(at(1, 1000, 400)).toEqual(at(0, 0, 0));
  expect([record(3), record(4), record(5)]).toEqual(others);

  store.getState().saveToHistory('recalibrate');
  expect(store.getState().history).toHaveLength(steps + 1);
  act(() => { store.getState().undo(); });
  expect(store.getState().guideOverlayByFloor).toEqual(before);
});

it('two pages of one PDF hold two scales; a third page then asks, and a page again takes its own', async () => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await move(0, 0);
  await onFloor(1);
  await importFile('plan A', 2);
  expect(record(1).pxPerM).toBe(100);
  await calibrate(300, '6');
  expect([record(0).pxPerM, record(0).pos_m, record(1).pxPerM]).toEqual([100, { x: 0, y: 0 }, 50]);

  await onFloor(2);
  await importFile('plan A', 4);
  expect([record(2).pxPerM, overlay.overlayCalibrateMode]).toEqual([undefined, true]);
  await importFile('plan A', 2);
  expect([record(2).pxPerM, overlay.overlayCalibrateMode]).toEqual([50, false]);
});

it('a recalibration reaches the same page when its stored PDF is gone: the pictures are the same', async () => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await onFloor(1);
  await importFile('plan A', 1);
  files.delete(store.getState().guideOverlaySourceByFloor[1]!.source_path);
  await calibrate(300, '6');
  expect([record(0).pxPerM, record(1).pxPerM]).toEqual([50, 50]);
});

it.each([['picture', undefined], ['plan B', 1]])('%s lands on the floor where its import started, and asks for its scale when that floor shows', async (text, page) => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await move(3, 3);
  await onFloor(1);
  await importFile('plan C', 1);
  await calibrate(300, '3');
  await move(4, 4);
  await onFloor(0);
  const upper = record(1);
  const old = record(0).path;

  let finish: () => void = noop;
  act(() => {
    writes = new Promise((resolve) => { finish = () => resolve(); });
  });
  let importing: Promise<void>;
  if (page) {
    await act(async () => { await overlay.handleOverlayFileChosen(new File([text], 'b.pdf', { type: 'application/pdf' })); });
    await onFloor(1);
    await act(async () => { importing = overlay.confirmOverlayPdfImport(); });
  } else {
    await act(async () => { importing = overlay.handleOverlayFileChosen(new File([text], 'b.png', { type: 'image/png' })); });
    await onFloor(1);
  }
  await act(async () => { finish(); await importing; });
  await settle();
  expect([record(1), overlay.overlayCalibrateMode]).toEqual([upper, false]);
  expect([record(0).path === old, record(0).pxPerM, record(0).opacity01]).toEqual([false, undefined, 0.5]);

  await onFloor(0);
  await settle();
  expect([overlay.showOverlayPanel, overlay.overlayCalibrateMode]).toEqual([true, true]);
  expect(record(1)).toEqual(upper);
});

it('a recalibration on a floor that shows the plan of the floor below changes that plan and copies nothing', async () => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await onFloor(1);
  await calibrate(300, '6');
  expect(record(0).pxPerM).toBe(50);
  expect(record(1)).toBeUndefined();
});

it.each([
  ['Replace', () => importFile('picture')],
  ['Delete', async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete overlay' })); }],
])('Undo after %s brings the plan back with its picture and PDF', async (_, change) => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  store.getState().saveToHistory('plan');
  const { guideOverlay, guideOverlaySource } = store.getState();
  await change();
  await settle();
  store.getState().saveToHistory('changed');
  expect(store.getState().guideOverlay?.path).not.toBe(guideOverlay!.path);
  act(() => { store.getState().undo(); });
  await settle();
  expect(store.getState()).toMatchObject({ guideOverlay, guideOverlaySource });
  expect([overlay.overlayImg !== null, files.has(guideOverlaySource!.source_path), overlay.overlayCalibrateMode]).toEqual([true, true, false]);
});

it('a moved copy keeps its PDF when the floor between or the floor it came from takes a new plan', async () => {
  await importFile('plan A', 2);
  await calibrate(300, '3');
  await onFloor(2);
  await move(5, 5);
  await onFloor(1);
  await importFile('plan B', 1);
  await onFloor(2);
  expect(overlay.planSource?.derived_overlay_path).toBe(record(2).path);

  await onFloor(0);
  await importFile('plan B', 1);
  expect(store.getState().guideOverlaySourceByFloor[2]).toMatchObject({ page: 2, derived_overlay_path: record(2).path });
});

it('Calibrate is the primary button while the plan has no scale', async () => {
  await importFile('plan A', 1);
  act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
  const primary = () => screen.getByRole('button', { name: /alibrate$/ }).classList.contains('overlay-primary-button');
  expect(primary()).toBe(true);
  await calibrate(300, '3');
  expect(primary()).toBe(false);
});

it('two plans whose imports finish on another floor each ask for a scale when their floor shows', async () => {
  let finish: () => void = noop;
  writes = new Promise((resolve) => { finish = () => resolve(); });
  const imports: Promise<void>[] = [];
  for (const z of [0, 1]) {
    await onFloor(z);
    await act(async () => { imports.push(overlay.handleOverlayFileChosen(new File([`picture ${z}`], `${z}.png`, { type: 'image/png' }))); });
  }
  files.set('other.png', new Blob(['other']));
  await onFloor(2);
  await act(async () => { store.getState().setGuideOverlay({ path: 'other.png', opacity01: 0.5, pos_m: { x: 0, y: 0 }, pxPerM: 100 }); });
  await act(async () => { finish(); await Promise.all(imports); });
  for (const z of [0, 1]) {
    await onFloor(z);
    await settle();
    expect(overlay.overlayCalibrateMode).toBe(true);
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
  }
});

it('Calibrate stays open until every floor has the new scale', async () => {
  await importFile('plan A', 1);
  await calibrate(300, '3');
  await onFloor(1);
  await importFile('plan A', 1);
  const states: [boolean, number | undefined][] = [];
  const stop = store.subscribe(() => { states.push([overlay.overlayCalibrateMode, record(0).pxPerM]); });
  await calibrate(300, '6');
  stop();
  expect(states[0]).toEqual([true, 50]);
});

it('Draw F1 from plan waits for the scale, and is off where the floor is drawn', async () => {
  const button = () => screen.getByRole('button', { name: /^Draw F\d from plan$/ });
  await importFile('plan A', 1);
  act(() => { fireEvent.keyDown(window, { key: 'Escape' }); });
  expect(button()).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(button());
  expect(startBox).not.toHaveBeenCalled();
  act(() => { store.getState().updateGuideOverlay({ pxPerM: 100 }); });
  fireEvent.click(button());
  expect(startBox).toHaveBeenCalledOnce();
  act(() => { store.getState().addElement({ type: 'BuildingElementOpaque', name: 'W', zoneId: 'z', pitch: 90, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as never); });
  expect(button()).toHaveAttribute('aria-disabled', 'true');
});
