// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import ReactDOM from 'react-dom';
import { ask } from '../lib/question';
import { useGeometryWorkspaceResourcePort } from '../../../geometry-editor-host/src/editorServicePorts';
import { isRecord } from '../lib/jsonTypes';
import { presetFailureReason } from '../geometry/parameterLibraryCatalog';
import { useGeometryStoreApi } from '../stores/geometryStore';
import { FabricDefaultsEditorPanel } from './FabricDefaultsEditor';
import type { GlobalSettingsDefaultsCompatibility } from './GlobalSettingsModal';
import { ModalHeader } from './ModalHeader';
import { useKeyedState } from '../hooks/useKeyedState';
import { closeOnBackdropClick, notePressOnBackdrop } from '../lib/keyActivation';

export type DefaultsEditorModalProps = Readonly<{
  isOpen: boolean;
  filePath: string;
  onClose(): void;
  defaultsCompatibility?: GlobalSettingsDefaultsCompatibility;
  inspectCompatibility?: (
    content: string,
  ) => GlobalSettingsDefaultsCompatibility;
  onCommitted?: (
    merged: unknown,
    compatibility: GlobalSettingsDefaultsCompatibility | undefined,
  ) => void;
  /** Optional host reuse of an existing full-JSON surface; Community uses the public fallback. */
  renderFullEditor?: (
    context: Readonly<{
      filePath: string;
      onClose(): void;
      compatibility: GlobalSettingsDefaultsCompatibility | undefined;
    }>,
  ) => ReactNode;
}>;

type EditorMode = 'fabric' | 'raw';
type SaveFormat = 'fabric' | 'raw';

function parseDefaultsText(text: string): {
  root: unknown | null;
  error: string | null;
} {
  try {
    const root: unknown = JSON.parse(text);
    if (!isRecord(root)) {
      return { root: null, error: 'Defaults JSON must have an object at its root.' };
    }
    return { root, error: null };
  } catch {
    return { root: null, error: 'Invalid JSON: check the commas, brackets and quotes.' };
  }
}

/**
 * The canonical Community defaults session. Structured and raw views share one
 * file load, discard confirmation, and persistence boundary.
 */
export function DefaultsEditorModal({
  isOpen,
  filePath,
  onClose,
  defaultsCompatibility,
  inspectCompatibility,
  onCommitted,
  renderFullEditor,
}: DefaultsEditorModalProps): React.ReactElement | null {
  const geometryStore = useGeometryStoreApi();
  const workspaceResourcePort = useGeometryWorkspaceResourcePort();
  const hasFilePath = filePath.trim().length > 0;
  const canLoad = isOpen && hasFilePath && workspaceResourcePort.availability === 'available';
  const loadKey = [isOpen ? 'open' : 'closed', filePath, workspaceResourcePort.availability].join('\0');
  const compatibilityKey = [loadKey, JSON.stringify(defaultsCompatibility ?? null)].join('\0');
  const [mode, setMode] = useKeyedState<EditorMode>(loadKey, 'fabric');
  const [text, setText] = useKeyedState(loadKey, '');
  const [baselineText, setBaselineText] = useKeyedState(loadKey, '');
  const [defaultsRoot, setDefaultsRoot] = useKeyedState<unknown | null>(loadKey, null);
  const [loading, setLoading] = useKeyedState(loadKey, canLoad);
  const [saving, setSaving] = useKeyedState(loadKey, false);
  const [loadError, setLoadError] = useKeyedState<string | null>(
    loadKey,
    !hasFilePath
      ? 'No defaults file selected.'
      : isOpen && workspaceResourcePort.availability !== 'available'
        ? 'Workspace resource access is unavailable.'
        : null,
  );
  const [saveError, setSaveError] = useKeyedState<string | null>(loadKey, null);
  const [fabricDirty, setFabricDirty] = useKeyedState(loadKey, false);
  const [sessionRevision, setSessionRevision] = useKeyedState(loadKey, 0);
  const [compatibility, setCompatibility] = useKeyedState(
    compatibilityKey,
    defaultsCompatibility,
  );
  const workspaceResourcePortRef = useRef(workspaceResourcePort);

  useEffect(() => {
    workspaceResourcePortRef.current = workspaceResourcePort;
  }, [workspaceResourcePort]);

  useEffect(() => {
    if (!canLoad) return undefined;

    let cancelled = false;
    void workspaceResourcePortRef.current.readText(filePath).then((content) => {
      if (cancelled) return;
      const parsed = parseDefaultsText(content);
      setText(content);
      setBaselineText(content);
      setDefaultsRoot(parsed.root);
      setLoadError(parsed.error);
      setSessionRevision((current) => current + 1);
    }).catch((error: unknown) => {
      if (!cancelled) setLoadError(`The defaults file did not open: ${presetFailureReason(error, 'Vulcan could not read it. Try again')}.`);
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [
    canLoad,
    filePath,
    setBaselineText,
    setDefaultsRoot,
    setLoadError,
    setLoading,
    setSessionRevision,
    setText,
  ]);

  const rawParseResult = useMemo(() => parseDefaultsText(text), [text]);
  const rawCompatibility = useMemo(() => {
    if (rawParseResult.error || !inspectCompatibility) return compatibility;
    try {
      return inspectCompatibility(text);
    } catch (error: unknown) {
      console.error('[Defaults] Compatibility check:', error);
      return {
        warnings: ['Vulcan could not check the defaults. Try again.'],
        foundTypes: [],
        hasRequiredRootSections: false,
      };
    }
  }, [compatibility, inspectCompatibility, rawParseResult.error, text]);
  const dirty = mode === 'fabric' ? fabricDirty : text !== baselineText;

  const confirmDiscard = useCallback(async (): Promise<boolean> => (
    !dirty
    || ask({ title: 'Discard changes', message: 'Discard the changes to the defaults that are not saved?', answer: 'Discard', danger: true })
  ), [dirty]);

  const resetToBaseline = useCallback(() => {
    const parsed = parseDefaultsText(baselineText);
    setText(baselineText);
    setDefaultsRoot(parsed.root);
    setLoadError(parsed.error);
    setSaveError(null);
    setFabricDirty(false);
    setSessionRevision((current) => current + 1);
  }, [
    baselineText,
    setDefaultsRoot,
    setFabricDirty,
    setLoadError,
    setSaveError,
    setSessionRevision,
    setText,
  ]);

  const changeMode = useCallback(async (nextMode: EditorMode) => {
    if (nextMode === mode) return;
    if (!await confirmDiscard()) return;
    if (dirty) resetToBaseline();
    setSaveError(null);
    setMode(nextMode);
  }, [confirmDiscard, dirty, mode, resetToBaseline, setMode, setSaveError]);

  const persist = useCallback(async (merged: unknown, format: SaveFormat) => {
    setSaving(true);
    setSaveError(null);
    try {
      // Saves target the host's current resource port; the initial read stays session-stable.
      if (workspaceResourcePort.availability !== 'available') {
        throw new Error('Workspace resource access is unavailable.');
      }
      const formatted = format === 'raw'
        ? `${JSON.stringify(merged, null, 2)}\n`
        : JSON.stringify(merged, null, 2);
      const nextCompatibility = inspectCompatibility
        ? inspectCompatibility(formatted)
        : compatibility;
      await workspaceResourcePort.writeText(filePath, formatted);
      const state = geometryStore.getState();
      if ((state.defaultsPath || '').trim() === filePath.trim()) {
        state.setDefaultsJson(merged);
      }
      setText(formatted);
      setBaselineText(formatted);
      setDefaultsRoot(merged);
      setLoadError(null);
      setCompatibility(nextCompatibility);
      setFabricDirty(false);
      setSessionRevision((current) => current + 1);
      onCommitted?.(merged, nextCompatibility);
    } catch (error: unknown) {
      setSaveError(`The defaults file was not saved: ${presetFailureReason(error, 'Vulcan could not write the file. Try again')}.`);
      throw error;
    } finally {
      setSaving(false);
    }
  }, [
    compatibility,
    filePath,
    geometryStore,
    inspectCompatibility,
    onCommitted,
    setBaselineText,
    setCompatibility,
    setDefaultsRoot,
    setFabricDirty,
    setLoadError,
    setSaveError,
    setSaving,
    setSessionRevision,
    setText,
    workspaceResourcePort,
  ]);

  const handleRawSave = useCallback(async () => {
    if (!isRecord(rawParseResult.root) || rawParseResult.error) return;
    try {
      await persist(rawParseResult.root, 'raw');
    } catch {
      // The session-level save error is rendered below the raw editor.
    }
  }, [persist, rawParseResult.error, rawParseResult.root]);

  const handleClose = useCallback(async () => {
    if (await confirmDiscard()) onClose();
  }, [confirmDiscard, onClose]);

  if (!isOpen || typeof window === 'undefined') return null;

  // Official retains its established editor surface. Community always uses the
  // shared session below, so its structured and raw paths cannot double-load.
  if (mode === 'raw' && renderFullEditor) {
    return <>{renderFullEditor({ filePath, onClose: handleClose, compatibility })}</>;
  }

  const baseName = filePath.split('/').pop()?.replace(/\.json$/i, '') || filePath;
  const warnings = (mode === 'raw' ? rawCompatibility : compatibility)?.warnings ?? [];

  return ReactDOM.createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={notePressOnBackdrop} onClick={(event) => closeOnBackdropClick(event, handleClose)}
      role="presentation"
    >
      <div
        className="modal-container large"
        role="dialog"
        aria-modal="true"
        aria-label={`Defaults — ${baseName}`}
        style={{
          display: 'flex',
          flexDirection: 'column',
          maxHeight: 'min(88vh, 920px)',
          width: mode === 'raw' ? 'min(920px, 96vw)' : 'min(760px, 94vw)',
        }}
      >
        <ModalHeader
          title={`${mode === 'fabric' ? 'Fabric defaults' : 'Full defaults JSON'} — ${baseName}`}
          onClose={handleClose}
        />
        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            aria-pressed={mode === 'fabric'}
            onClick={() => changeMode('fabric')}
          >
            Fabric defaults
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            aria-pressed={mode === 'raw'}
            onClick={() => changeMode('raw')}
          >
            Edit full JSON <span style={{ opacity: 0.85 }}>(Advanced)</span>
          </button>
        </div>
        {warnings.length > 0 ? (
          <div role="status" style={{ color: 'var(--warning-text)', fontSize: 12 }}>
            <strong>Template coverage (advisory)</strong>
            <ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          </div>
        ) : null}
        {mode === 'fabric' ? (
          <>
            {loadError && !defaultsRoot && !loading ? (
              <p className="error-text">
                Use <strong>Edit full JSON</strong> to repair the defaults file.
              </p>
            ) : null}
            <FabricDefaultsEditorPanel
              filePath={filePath}
              defaultsRoot={defaultsRoot}
              loading={loading}
              loadError={loadError}
              sessionRevision={sessionRevision}
              onSave={(merged) => persist(merged, 'fabric')}
              onDirtyChange={setFabricDirty}
            />
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <div style={{ fontFamily: 'monospace', fontSize: 11, wordBreak: 'break-all' }}>
              {filePath}
            </div>
            {loadError ? <p className="error-text">{loadError}</p> : null}
            {saveError ? <p className="error-text">{saveError}</p> : null}
            {!loading && !loadError && rawParseResult.error ? <p className="error-text">{rawParseResult.error}</p> : null}
            <textarea
              aria-label="Defaults JSON"
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={loading || saving}
              spellCheck={false}
              style={{
                flex: 1,
                minHeight: 420,
                resize: 'vertical',
                fontFamily: 'monospace',
                fontSize: 12,
                lineHeight: 1.5,
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginTop: 12 }}>
              <button type="button" className="btn btn-ghost" onClick={() => changeMode('fabric')}>
                Back to fabric defaults
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!dirty || !!rawParseResult.error || loading || saving}
                onClick={() => void handleRawSave()}
              >
                {saving ? 'Saving…' : 'Save full defaults'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
