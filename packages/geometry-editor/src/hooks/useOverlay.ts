// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { shownErrorText } from '../lib/jsonTypes';
import { showNotice } from '../lib/undoToast';
import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import type { GeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/workspaceResourcePort';
import type { GeometryCanvasOverlayEvidenceRequest } from '../../../geometry-editor-host/src/canvasEvidenceContribution';
import {
  findOverlayPlanCorners,
  openOverlayPdfDocument,
  readOverlayPdfPlan,
  renderOverlayPdfPageToBlob,
  renderOverlayPdfPageToFile,
  type OverlayPdfDocumentHandle,
} from '../lib/overlayPdfImport';
import { PLAN_CORNER_SIZE, UNCALIBRATED_OVERLAY_PX_PER_M, type PlanCorners } from '../lib/planCorners';
import { canvasToWorld } from '../lib/shapeUtils';
import { DEFAULT_OVERLAY_PDF_PAGE } from '../lib/overlayPdfPage';
import type { GuideOverlay, GuideOverlayScale, GuideOverlaySource } from '../geometry/guideOverlay';
import {
  allOverlayPaths,
  guideOverlaySourceOfPicture,
  resolveGuideOverlayForFloor,
  type GuideOverlayByFloor,
  type GuideOverlaySourceByFloor,
} from '../geometry/guideOverlayByFloor';

export interface UseOverlayDeps {
  workspaceResourcePort: GeometryWorkspaceResourcePort;
  guideOverlay: GuideOverlay | null;
  /** Every floor's overlay record. */
  guideOverlayByFloor?: GuideOverlayByFloor;
  guideOverlaySourceByFloor?: GuideOverlaySourceByFloor;
  setGuideOverlay: (overlay: GuideOverlay | null, floorZ?: number) => void;
  setGuideOverlaySource?: (source: GuideOverlaySource | null, floorZ?: number) => void;
  updateGuideOverlay: (updates: Partial<GuideOverlay>, floorZ?: number) => void;
  scaleGuideOverlays: (paths: readonly string[], corner_m: GuideOverlay['pos_m'], scale: GuideOverlayScale) => void;
  currentFloorZ: number;
  scale: number;
  panOffset: { x: number; y: number };
  canvasCenter: { x: number; y: number };
  stageSize: { width: number; height: number };
  uploadOverlayEvidence?: (
    request: GeometryCanvasOverlayEvidenceRequest,
  ) => Promise<void>;
  /** Called before auto-entering calibrate mode on first overlay upload (e.g. reset drawing state). */
  onBeforeEnterCalibrateMode?: () => void;
}

type OverlayPdfImportState = {
  file: File;
  document: OverlayPdfDocumentHandle;
  page: number;
  /** The floor on show when the file was chosen: the plan is for it. */
  floorZ: number;
};

type OverlayImageCacheEntry = {
  image: HTMLImageElement;
  objectUrl: string | null;
};

const OVERLAY_IMAGE_CACHE_LIMIT = 8;
const overlayImageCache = new Map<string, OverlayImageCacheEntry>();

function evictOverlayImageCacheEntry(path: string) {
  const entry = overlayImageCache.get(path);
  if (!entry) return;
  overlayImageCache.delete(path);
  if (entry.objectUrl) {
    try { URL.revokeObjectURL(entry.objectUrl); } catch { /* no-op */ }
  }
}

function rememberOverlayImage(path: string, entry: OverlayImageCacheEntry) {
  evictOverlayImageCacheEntry(path);
  overlayImageCache.set(path, entry);

  while (overlayImageCache.size > OVERLAY_IMAGE_CACHE_LIMIT) {
    const oldestPath = overlayImageCache.keys().next().value;
    if (!oldestPath) break;
    evictOverlayImageCacheEntry(oldestPath);
  }
}

/** Why the plan gives no corners: an image or a scan, a PDF Vulcan cannot read, or a drawing without any. */
export type PlanCornersProblem = 'picture' | 'unreadable' | 'none';
type PlanCornersState = { key: string; corners: PlanCorners | null; problem: PlanCornersProblem | null };

/** A scan with a drawn frame or title still has a few corners; a drawn plan has hundreds. */
const SCAN_MAX_CORNERS = 20;

type PlanPage = Awaited<ReturnType<typeof readOverlayPdfPlan>>;
const planPageCache = new Map<string, Promise<PlanPage>>();

/** The page's lines, read once for every floor and scale that shows it. */
function readPlanPage(port: GeometryWorkspaceResourcePort, path: string, page: number): Promise<PlanPage> {
  const key = `${path}#${page}`;
  const cached = planPageCache.get(key);
  if (cached) return cached;
  const reading = port.readFile(path).then((file) => readOverlayPdfPlan(file, page));
  planPageCache.set(key, reading);
  if (planPageCache.size > OVERLAY_IMAGE_CACHE_LIMIT) planPageCache.delete(planPageCache.keys().next().value!);
  // A PDF put back into the workspace is read on the next open.
  reading.catch(() => planPageCache.delete(key));
  return reading;
}

/** The picture the canvas shows, the PDF page it is of, and the file the assessor chose (the PDF, or the picture itself). */
type Plan = { picture: Blob; page?: number; file: () => Promise<Blob> };

async function sameBytes(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size) return false;
  const [x, y] = (await Promise.all([a.arrayBuffer(), b.arrayBuffer()])).map((buffer) => new Uint8Array(buffer));
  return x!.every((byte, index) => byte === y![index]);
}

/**
 * Whether two plans are pages of one size from one file. Each import stores its own copy under a new path, so
 * the contents decide. A PNG states its width and height in bytes 16 to 24. Equal pictures settle it without
 * the PDF, which can be missing.
 */
const sameFileAndSize = async (a: Plan, b: Plan) =>
  await sameBytes(a.picture.slice(16, 24), b.picture.slice(16, 24))
  && (await sameBytes(a.picture, b.picture) || await sameBytes(await a.file(), await b.file()));

export function useOverlay(deps: UseOverlayDeps) {
  const {
    workspaceResourcePort,
    guideOverlay,
    guideOverlayByFloor,
    guideOverlaySourceByFloor,
    setGuideOverlay,
    setGuideOverlaySource,
    updateGuideOverlay,
    scaleGuideOverlays,
    currentFloorZ,
    scale,
    panOffset,
    canvasCenter,
    uploadOverlayEvidence,
    onBeforeEnterCalibrateMode,
  } = deps;

  // Latest by-floor snapshots — used inside callbacks to avoid stale-closure deletes.
  const guideOverlayByFloorRef = useRef<GuideOverlayByFloor>(guideOverlayByFloor ?? {});
  const guideOverlaySourceByFloorRef = useRef<GuideOverlaySourceByFloor>(guideOverlaySourceByFloor ?? {});
  const guideOverlayPxPerMRef = useRef<number | undefined>(guideOverlay?.pxPerM);

  useEffect(() => {
    guideOverlayByFloorRef.current = guideOverlayByFloor ?? {};
    guideOverlaySourceByFloorRef.current = guideOverlaySourceByFloor ?? {};
    guideOverlayPxPerMRef.current = guideOverlay?.pxPerM;
  }, [guideOverlay?.pxPerM, guideOverlayByFloor, guideOverlaySourceByFloor]);

  const [showOverlayPanel, setShowOverlayPanelState] = useState(false);
  const [overlayMoveMode, setOverlayMoveMode] = useState(false);
  const [overlayCalibrateMode, setOverlayCalibrateMode] = useState(false);
  const [overlayImg, setOverlayImg] = useState<HTMLImageElement | null>(null);
  const overlayObjectUrlRef = useRef<string | null>(null);
  const overlayMoveRAFRef = useRef<number | null>(null);
  /** The floor of each plan imported but not yet shown, by its picture: when it shows, it is centred, and asks for a scale if it has none. */
  const newPlansRef = useRef(new Map<string, number>());
  const [overlayIsDragging, setOverlayIsDragging] = useState(false);
  const [overlayHintCanvasPos, setOverlayHintCanvasPos] = useState<{ x: number; y: number } | null>(null);
  const overlayCalFirstRef = useRef<{
    canvas: { x: number; y: number };
    world: { x: number; y: number };
    imgPx: { x: number; y: number };
  } | null>(null);
  const [overlayCalSecondCanvas, setOverlayCalSecondCanvas] = useState<{ x: number; y: number } | null>(null);
  const [overlayCalHoverCanvas, setOverlayCalHoverCanvas] = useState<{ x: number; y: number } | null>(null);
  const overlayCalSecondRef = useRef<{
    canvas: { x: number; y: number };
    world: { x: number; y: number };
    imgPx: { x: number; y: number };
  } | null>(null);
  const overlayCalDistPxRef = useRef<number | null>(null);
  const [overlayCalRealM, setOverlayCalRealM] = useState<string>('3.0');
  const [overlayCalStep, setOverlayCalStep] = useState<0 | 1 | 2>(0);
  const [overlayPdfImport, setOverlayPdfImport] = useState<OverlayPdfImportState | null>(null);
  const [overlayPdfPreviewUrl, setOverlayPdfPreviewUrl] = useState<string | null>(null);
  const [overlayPdfPreviewLoading, setOverlayPdfPreviewLoading] = useState(false);
  const [overlayPdfImporting, setOverlayPdfImporting] = useState(false);
  const [overlayPdfError, setOverlayPdfError] = useState<string | null>(null);

  const planSource = guideOverlay ? guideOverlaySourceOfPicture(guideOverlaySourceByFloor ?? {}, guideOverlay.path) : undefined;
  const planPath = planSource?.source_path;
  const planPage = planSource?.page;
  const planPxPerM = guideOverlay?.pxPerM ?? UNCALIBRATED_OVERLAY_PX_PER_M;
  const planKey = `${planPath}#${planPage}@${planPxPerM}`;
  const [planCornersState, setPlanCornersState] = useState<PlanCornersState | null>(null);
  useEffect(() => {
    if (!planPath || !planPage) return undefined;
    const stop = new AbortController();
    const read = async (): Promise<PlanCornersState> => {
      try {
        const { lines, pictureShare } = await readPlanPage(workspaceResourcePort, planPath, planPage);
        const corners = await findOverlayPlanCorners(lines, planPxPerM, stop.signal);
        const count = corners.length / PLAN_CORNER_SIZE;
        const problem = pictureShare >= 0.5 && count < SCAN_MAX_CORNERS ? 'picture' : count === 0 ? 'none' : null;
        return { key: planKey, corners: problem ? null : corners, problem };
      } catch (error) {
        if (!stop.signal.aborted) console.warn('[GuideOverlay] Failed to read the plan PDF:', planPath, error);
        return { key: planKey, corners: null, problem: 'unreadable' };
      }
    };
    void read().then((next) => { if (!stop.signal.aborted) setPlanCornersState(next); });
    return () => stop.abort();
  }, [planKey, planPage, planPath, planPxPerM, workspaceResourcePort]);
  const planState = planCornersState?.key === planKey ? planCornersState : null;

  const cancelCalibration = useCallback(() => {
    setOverlayHintCanvasPos(null);
    setOverlayCalibrateMode(false);
    overlayCalFirstRef.current = null;
    overlayCalSecondRef.current = null;
    overlayCalDistPxRef.current = null;
    setOverlayCalSecondCanvas(null);
    setOverlayCalHoverCanvas(null);
    setOverlayCalStep(0);
  }, []);

  const resetOverlayInteraction = useCallback(() => {
    setOverlayMoveMode(false);
    setOverlayIsDragging(false);
    cancelCalibration();
  }, [cancelCalibration]);

  const setShowOverlayPanel = useCallback((show: boolean) => {
    setShowOverlayPanelState(show);
    if (!show) resetOverlayInteraction();
  }, [resetOverlayInteraction]);

  /** Latest view transform for auto-center only — must NOT trigger overlay reload on pan/zoom. */
  const overlayViewRef = useRef({ scale, panOffset, canvasCenter });

  useEffect(() => {
    overlayViewRef.current = { scale, panOffset, canvasCenter };
  }, [canvasCenter, panOffset, scale]);

  const overlayHintText = useMemo(() => {
    if (overlayMoveMode) return overlayIsDragging ? 'Release to place' : 'Drag to move overlay';
    if (overlayCalibrateMode) {
      if (overlayCalStep === 0) return 'Click first point';
      if (overlayCalStep === 1) return 'Click second point';
      return 'Enter length, then Apply';
    }
    return null;
  }, [overlayMoveMode, overlayIsDragging, overlayCalibrateMode, overlayCalStep]);

  const sanitizeFilenameComponent = useCallback((s: string) =>
    (s || '')
      .replace(/\s+/g, '_')
      .replace(/[^a-zA-Z0-9._-]+/g, '')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, ''),
  []);

  const getOverlayTargetPath = useCallback((file: File) => {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const original = sanitizeFilenameComponent(file.name || 'overlay');
    const base = original.replace(/\.(png|jpg|jpeg)$/i, '') || 'overlay';
    const ext = (file.type === 'image/png')
      ? 'png'
      : (file.type === 'image/jpeg')
        ? 'jpg'
        : (() => {
          const m = (file.name || '').match(/\.(png|jpg|jpeg)$/i);
          return m ? (m[1]!.toLowerCase() === 'jpeg' ? 'jpg' : m[1]!.toLowerCase()) : 'png';
        })();
    return `input/overlays/${ts}_${base}.${ext}`;
  }, [sanitizeFilenameComponent]);

  const getOverlaySourcePath = useCallback((file: File) => {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const original = sanitizeFilenameComponent(file.name || 'overlay-source');
    const base = original.replace(/\.(pdf)$/i, '') || 'overlay-source';
    return `input/overlay-sources/${ts}_${base}.pdf`;
  }, [sanitizeFilenameComponent]);

  const getPdfDerivedOverlayTargetPath = useCallback((file: File, page: number) => {
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const original = sanitizeFilenameComponent(file.name || 'overlay');
    const base = original.replace(/\.(pdf)$/i, '') || 'overlay';
    return `input/overlays/${ts}_${base}_p${page}.png`;
  }, [sanitizeFilenameComponent]);

  const planOf = useCallback(async (path: string): Promise<Plan> => {
    const source = guideOverlaySourceOfPicture(guideOverlaySourceByFloorRef.current, path);
    const picture = await workspaceResourcePort.readFile(path);
    return { picture, page: source?.page, file: async () => source ? workspaceResourcePort.readFile(source.source_path) : picture };
  }, [workspaceResourcePort]);

  /** The pictures among `paths` that are of the same file and page size, each with its page. One Vulcan cannot read is left out. */
  const picturesOfFile = useCallback(async (paths: Iterable<string>, plan: () => Promise<Plan>) => {
    const same: { path: string; page?: number }[] = [];
    for (const path of new Set(paths)) {
      try {
        const other = await planOf(path);
        if (await sameFileAndSize(await plan(), other)) same.push({ path, page: other.page });
      } catch (error) {
        console.warn('[GuideOverlay] Failed to compare two plans:', path, error);
      }
    }
    return same;
  }, [planOf]);

  const applyOverlayScale = useCallback(async (scale: GuideOverlayScale) => {
    if (!guideOverlay) return;
    const { path, pos_m } = guideOverlay;
    const others = allOverlayPaths(guideOverlayByFloorRef.current).filter((other) => other !== path);
    const same = (await picturesOfFile(others, () => planOf(path))).filter(({ page }) => page === planPage);
    scaleGuideOverlays([path, ...same.map((other) => other.path)], pos_m, scale);
  }, [guideOverlay, picturesOfFile, planOf, planPage, scaleGuideOverlays]);

  /** The one scale the floors give this plan's page, else the file's pages of its size. */
  const scaleFromFloors = useCallback(async (plan: Plan) => {
    const scaled = Object.values(guideOverlayByFloorRef.current).filter((overlay) => overlay.pxPerM);
    const same = await picturesOfFile(scaled.map((overlay) => overlay.path), async () => plan);
    const samePage = same.filter(({ page }) => page === plan.page);
    const paths = (samePage.length > 0 ? samePage : same).map(({ path }) => path);
    const [first, ...rest] = scaled.filter((overlay) => paths.includes(overlay.path));
    return first && rest.every((overlay) => overlay.pxPerM === first.pxPerM) ? first : null;
  }, [picturesOfFile]);

  const applyOverlayImport = useCallback(async ({
    runtimeFile,
    runtimePath,
    source,
    sourceFile,
    floorZ,
  }: {
    runtimeFile: File;
    runtimePath: string;
    source?: GuideOverlaySource | null;
    sourceFile?: File;
    floorZ: number;
  }) => {
    const kept = await scaleFromFloors({ picture: runtimeFile, page: source?.page, file: async () => sourceFile ?? runtimeFile });
    const prev = resolveGuideOverlayForFloor(guideOverlayByFloorRef.current, floorZ).value;
    newPlansRef.current.set(runtimePath, floorZ);
    setGuideOverlay({
      path: runtimePath,
      opacity01: prev?.opacity01 ?? 0.5,
      pos_m: prev?.pos_m ?? { x: 0, y: 0 },
      pxPerM: kept?.pxPerM,
      calibration: kept?.calibration,
    }, floorZ);
    setGuideOverlaySource?.(source ?? null, floorZ);

    if (!uploadOverlayEvidence) return;

    try {
      await uploadOverlayEvidence({
        runtimeFile,
        runtimePath,
        ...(source && sourceFile
          ? { sourceFile, sourcePath: source.source_path }
          : {}),
      });
    } catch (err) {
      console.warn('[Evidence] Failed to auto-upload overlay as evidence:', err);
    }
  }, [
    scaleFromFloors,
    setGuideOverlay,
    setGuideOverlaySource,
    uploadOverlayEvidence,
  ]);

  const cancelOverlayPdfImport = useCallback(() => {
    setOverlayPdfPreviewUrl((current) => {
      if (current) {
        try { URL.revokeObjectURL(current); } catch { /* no-op */ }
      }
      return null;
    });
    setOverlayPdfImport(null);
    setOverlayPdfError(null);
    setOverlayPdfImporting(false);
    setOverlayPdfPreviewLoading(false);
  }, []);

  const setOverlayPdfImportPage = useCallback((page: number) => {
    if (!overlayPdfImport) return;
    const nextPage = Math.max(
      1,
      Math.min(overlayPdfImport.document.numPages, Math.floor(page || DEFAULT_OVERLAY_PDF_PAGE)),
    );
    if (nextPage === overlayPdfImport.page) return;
    setOverlayPdfPreviewLoading(true);
    setOverlayPdfError(null);
    setOverlayPdfImport({ ...overlayPdfImport, page: nextPage });
  }, [overlayPdfImport]);

  const confirmOverlayPdfImport = useCallback(async () => {
    if (!overlayPdfImport) return;

    try {
      setOverlayPdfImporting(true);
      setOverlayPdfError(null);
      const { file, document, page, floorZ } = overlayPdfImport;
      const sourcePath = getOverlaySourcePath(file);
      const targetPath = getPdfDerivedOverlayTargetPath(file, page);
      const renderedFile = await renderOverlayPdfPageToFile(
        document.pdf,
        page,
        targetPath.split('/').pop() || 'overlay.png',
      );

      await workspaceResourcePort.ensureDirectory('input/overlay-sources');
      await workspaceResourcePort.writeBytes(sourcePath, file);
      await workspaceResourcePort.ensureDirectory('input/overlays');
      await workspaceResourcePort.writeBytes(targetPath, renderedFile);

      await applyOverlayImport({
        runtimeFile: renderedFile,
        runtimePath: targetPath,
        source: {
          kind: 'pdf',
          source_path: sourcePath,
          source_filename: file.name || sourcePath.split('/').pop() || 'overlay.pdf',
          page,
          derived_overlay_path: targetPath,
        },
        sourceFile: file,
        floorZ,
      });

      cancelOverlayPdfImport();
    } catch (e) {
      console.error(e);
      setOverlayPdfError(shownErrorText(e, 'Vulcan could not add the PDF page as the overlay. Try again.'));
    } finally {
      setOverlayPdfImporting(false);
    }
  }, [
    applyOverlayImport,
    cancelOverlayPdfImport,
    getOverlaySourcePath,
    getPdfDerivedOverlayTargetPath,
    overlayPdfImport,
    workspaceResourcePort,
  ]);

  const handleOverlayFileChosen = useCallback(async (file: File) => {
    const isImage = file.type === 'image/png' || file.type === 'image/jpeg';
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');

    if (!(isImage || isPdf)) {
      showNotice('Choose a PNG, JPG or PDF file.', { error: true });
      return;
    }
    const maxBytes = 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      showNotice(`The ${isPdf ? 'PDF' : 'image'} is too large. Choose a file of 10 MB or less.`, { error: true });
      return;
    }

    try {
      if (isPdf) {
        setOverlayPdfError(null);
        setOverlayPdfPreviewUrl((current) => {
          if (current) {
            try { URL.revokeObjectURL(current); } catch { /* no-op */ }
          }
          return null;
        });
        setOverlayPdfPreviewLoading(true);
        const document = await openOverlayPdfDocument(file);
        setOverlayPdfImport({ file, document, page: 1, floorZ: currentFloorZ });
        return;
      }

      const targetPath = getOverlayTargetPath(file);
      await workspaceResourcePort.ensureDirectory('input/overlays');
      await workspaceResourcePort.writeBytes(targetPath, file);
      await applyOverlayImport({
        runtimeFile: file,
        runtimePath: targetPath,
        source: null,
        floorZ: currentFloorZ,
      });
    } catch (e: unknown) {
      console.error(e);
      showNotice(shownErrorText(e, 'Vulcan could not open the file. Try again.'), { error: true });
      setOverlayPdfPreviewLoading(false);
    }
  }, [
    applyOverlayImport,
    currentFloorZ,
    getOverlayTargetPath,
    setOverlayPdfError,
    workspaceResourcePort,
  ]);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;

    const cleanup = () => {
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch { /* no-op */ }
        objectUrl = null;
      }
    };

    if (!overlayPdfImport) {
      return () => {};
    }

    renderOverlayPdfPageToBlob(overlayPdfImport.document.pdf, overlayPdfImport.page)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setOverlayPdfPreviewUrl((current) => {
          if (current) {
            try { URL.revokeObjectURL(current); } catch { /* no-op */ }
          }
          return objectUrl;
        });
      })
      .catch((e) => {
        if (cancelled) return;
        console.error(e);
        setOverlayPdfError(shownErrorText(e, 'Vulcan could not show the PDF page. Try again.'));
        setOverlayPdfPreviewUrl((current) => {
          if (current) {
            try { URL.revokeObjectURL(current); } catch { /* no-op */ }
          }
          return null;
        });
      })
      .finally(() => {
        if (!cancelled) setOverlayPdfPreviewLoading(false);
      });

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [overlayPdfImport]);

  // The active floor can change outside this hook, so another picture is an external store
  // transition. A calibration point is on the picture it was clicked on.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the reset also clears calibration refs, which render must not write.
    if (guideOverlay?.path) cancelCalibration();
    else resetOverlayInteraction();
  }, [cancelCalibration, guideOverlay?.path, resetOverlayInteraction]);

  const openCalibrate = useCallback(() => {
    resetOverlayInteraction();
    setShowOverlayPanelState(true);
    onBeforeEnterCalibrateMode?.();
    setOverlayCalibrateMode(true);
  }, [onBeforeEnterCalibrateMode, resetOverlayInteraction]);
  const openCalibrateRef = useRef(openCalibrate);
  useEffect(() => { openCalibrateRef.current = openCalibrate; }, [openCalibrate]);

  // Escape cancels calibration
  useEffect(() => {
    if (!overlayCalibrateMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      cancelCalibration();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true } as AddEventListenerOptions);
  }, [cancelCalibration, overlayCalibrateMode]);

  // Load overlay image from workspace when a path is present
  useEffect(() => {
    let cancelled = false;
    let uncachedObjectUrl: string | null = null;

    const blobToDataUrl = (blob: Blob) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Failed to read overlay image bytes'));
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });

    const loadHtmlImage = async (src: string) => {
      const img = new window.Image();
      img.decoding = 'async';
      img.src = src;
      if ((img as HTMLImageElement & { decode?: () => Promise<void> }).decode) {
        await (img as HTMLImageElement & { decode: () => Promise<void> }).decode();
      } else {
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Failed to load overlay image'));
        });
      }
      return img;
    };

    const placeNewPlan = (img: HTMLImageElement) => {
      const path = guideOverlay?.path ?? '';
      const floorZ = newPlansRef.current.get(path);
      if (floorZ === undefined) return;
      newPlansRef.current.delete(path);

      const { scale: s, panOffset: pan, canvasCenter: cc } = overlayViewRef.current;
      const pxPerM =
        (typeof guideOverlayPxPerMRef.current === 'number' &&
          Number.isFinite(guideOverlayPxPerMRef.current) &&
          guideOverlayPxPerMRef.current > 0)
          ? guideOverlayPxPerMRef.current
          : UNCALIBRATED_OVERLAY_PX_PER_M;
      const width_m = img.width / pxPerM;
      const height_m = img.height / pxPerM;
      const centerWorld = canvasToWorld(
        { x: cc.x, y: cc.y },
        s,
        pan,
        cc,
      );

      updateGuideOverlay({
        pos_m: {
          x: centerWorld.x - (width_m / 2),
          y: centerWorld.y + (height_m / 2),
        },
      }, floorZ);
      setOverlayMoveMode(false);
      if (!guideOverlayPxPerMRef.current) openCalibrateRef.current();
    };

    const cleanup = () => {
      if (uncachedObjectUrl) {
        try { URL.revokeObjectURL(uncachedObjectUrl); } catch { /* no-op */ }
        if (overlayObjectUrlRef.current === uncachedObjectUrl) {
          overlayObjectUrlRef.current = null;
        }
        uncachedObjectUrl = null;
      }
      setOverlayImg(null);
    };

    const run = async () => {
      const path = guideOverlay?.path;
      if (!path) {
        cleanup();
        return;
      }

      try {
        const cached = overlayImageCache.get(path);
        if (cached) {
          overlayObjectUrlRef.current = cached.objectUrl;
          placeNewPlan(cached.image);
          setOverlayImg(cached.image);
          return;
        }

        const file = await workspaceResourcePort.readFile(path);
        if (cancelled) return;

        const lower = path.toLowerCase();
        const inferredType =
          lower.endsWith('.png')
            ? 'image/png'
            : (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
              ? 'image/jpeg'
              : '';
        const typedBlob =
          (file.type && file.type !== '')
            ? file
            : (inferredType ? file.slice(0, file.size, inferredType) : file);

        const url = URL.createObjectURL(typedBlob);
        uncachedObjectUrl = url;
        overlayObjectUrlRef.current = url;

        let img: HTMLImageElement;
        let cachedObjectUrl: string | null = url;
        try {
          img = await loadHtmlImage(url);
        } catch {
          try { URL.revokeObjectURL(url); } catch { /* no-op */ }
          if (overlayObjectUrlRef.current === url) {
            overlayObjectUrlRef.current = null;
          }
          uncachedObjectUrl = null;
          cachedObjectUrl = null;
          const dataUrl = await blobToDataUrl(typedBlob);
          img = await loadHtmlImage(dataUrl);
        }

        if (cancelled) {
          if (cachedObjectUrl) {
            try { URL.revokeObjectURL(cachedObjectUrl); } catch { /* no-op */ }
            if (overlayObjectUrlRef.current === cachedObjectUrl) {
              overlayObjectUrlRef.current = null;
            }
          }
          return;
        }

        rememberOverlayImage(path, { image: img, objectUrl: cachedObjectUrl });
        uncachedObjectUrl = null;
        overlayObjectUrlRef.current = cachedObjectUrl;
        placeNewPlan(img);
        setOverlayImg(img);
      } catch (e) {
        console.warn('[GuideOverlay] Failed to load overlay image:', { error: e, path: guideOverlay?.path });
        if (guideOverlay?.path) {
          window.dispatchEvent(
            new CustomEvent('guide-overlay-error', {
              detail: { path: guideOverlay.path, error: e },
            })
          );
        }
        cleanup();
      }
    };

    run();
    return () => {
      cancelled = true;
      cleanup();
    };
    // Reload bitmap only when the workspace file path changes. Including pan/zoom/pxPerM here
    // cleared overlayImg on every view or calibration change (slow re-read + decode for large PDF exports).
  }, [guideOverlay?.path, updateGuideOverlay, workspaceResourcePort]);

  return {
    /** The plan's corners at the overlay's scale, once read. */
    planCorners: planState?.corners ?? null,
    planSource,
    planCornersProblem: guideOverlay && !planPath ? 'picture' as const : planState?.problem ?? null,
    showOverlayPanel,
    setShowOverlayPanel,
    overlayMoveMode,
    setOverlayMoveMode,
    overlayCalibrateMode,
    setOverlayCalibrateMode,
    overlayImg,
    overlayObjectUrlRef,
    overlayMoveRAFRef,
    overlayIsDragging,
    setOverlayIsDragging,
    overlayHintCanvasPos,
    setOverlayHintCanvasPos,
    overlayCalFirstRef,
    overlayCalSecondCanvas,
    setOverlayCalSecondCanvas,
    overlayCalHoverCanvas,
    setOverlayCalHoverCanvas,
    overlayCalSecondRef,
    overlayCalDistPxRef,
    overlayCalRealM,
    setOverlayCalRealM,
    overlayCalStep,
    setOverlayCalStep,
    overlayHintText,
    handleOverlayFileChosen,
    overlayPdfImportState: overlayPdfImport
      ? {
          isOpen: true,
          fileName: overlayPdfImport.file.name,
          page: overlayPdfImport.page,
          numPages: overlayPdfImport.document.numPages,
          previewUrl: overlayPdfPreviewUrl,
          isPreviewLoading: overlayPdfPreviewLoading,
          isImporting: overlayPdfImporting,
          error: overlayPdfError,
        }
      : {
          isOpen: false,
          fileName: null,
          page: 1,
          numPages: 1,
          previewUrl: null,
          isPreviewLoading: false,
          isImporting: false,
          error: null,
        },
    setOverlayPdfImportPage,
    cancelOverlayPdfImport,
    confirmOverlayPdfImport,
    applyOverlayScale,
  };
}
