// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { useEffect, useRef } from 'react';
import { useGeometryStore } from '../../stores/geometryStore';
import type { CanvasViewMode } from './DrawToolbar';
import { Tooltip } from '../Tooltip';
import { noSnapKeyName } from '../../lib/noSnapKey';

type LabelVisibility = 'always' | 'selected';

type ControlsGuideProps = {
  /** The gestures and settings listed are the ones this view takes. */
  viewMode: CanvasViewMode;
  onClose: () => void;
  labelVisibility: LabelVisibility;
  setLabelVisibility: (value: LabelVisibility) => void;
  showLineDimensions: boolean;
  setShowLineDimensions: (value: boolean) => void;
};

const checkboxRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, width: '100%' };

/** The Controls dialog: the canvas's keys, gestures and display settings for the view on show. */
export function ControlsGuide({
  viewMode,
  onClose,
  labelVisibility,
  setLabelVisibility,
  showLineDimensions,
  setShowLineDimensions,
}: ControlsGuideProps) {
  const snapCorners = useGeometryStore((s) => s.snapCorners);
  const setSnapCorners = useGeometryStore((s) => s.setSnapCorners);
  const snapAngles = useGeometryStore((s) => s.snapAngles);
  const setSnapAngles = useGeometryStore((s) => s.setSnapAngles);
  const snapPlan = useGeometryStore((s) => s.snapPlan);
  const setSnapPlan = useGeometryStore((s) => s.setSnapPlan);
  const vertexSnapMode = useGeometryStore((s) => s.vertexSnapMode);
  const setVertexSnapMode = useGeometryStore((s) => s.setVertexSnapMode);
  const in3D = viewMode === '3d';

  // Read through a ref: the host passes a new onClose on each render.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  // Capture phase, stopped there: the Escape that closes the dialog does not also cancel a draft
  // or clear the selection (the canvas's own Escape, useKeyboardShortcuts).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div className="glass-panel shortcuts-guide">
      <div className="shortcuts-guide-header">
        <h3>Controls and shortcuts</h3>
        <Tooltip tier="hint">
          <button type="button"
            className="shortcuts-close"
            onClick={onClose}
            aria-label="Close guide"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path d="M18 6L6 18M6 6l12 12" stroke="currentColor" strokeWidth="2"/>
            </svg>
          </button>
        </Tooltip>
      </div>
      <div className="shortcuts-content">
        {!in3D && (
          <div className="shortcuts-section">
            <h4>Drawing</h4>
            <div className="shortcut-item">
              <kbd>L</kbd> <span>Draw line</span>
            </div>
            <div className="shortcut-item">
              <kbd>P</kbd> <span>Draw polygon</span>
            </div>
            <div className="shortcut-item">
              <kbd>O</kbd> <span>Draw object</span>
            </div>
            <div className="shortcut-item">
              <kbd>S</kbd> <span>Add point to polygon</span>
            </div>
            <div className="shortcut-item">
              <kbd>Shift</kbd> <span>Hold to lock drawing or calibration horizontally/vertically</span>
            </div>
            <div className="shortcut-item">
              <kbd>{noSnapKeyName()}</kbd> <span>Hold to draw or move without snaps</span>
            </div>
            <div className="shortcut-item">
              <kbd>Alt</kbd> / <kbd>Option</kbd> <span>Hold while placing to keep drawing</span>
            </div>
            <div className="shortcut-item">
              <kbd>Space</kbd> <span>Hold to pan while drawing</span>
            </div>
            <div className="shortcut-item">
              <kbd>C</kbd> <span>Conservatory: switch the next wall between straight and curved</span>
            </div>
            <div className="shortcut-item">
              <kbd>2</kbd>–<kbd>9</kbd> <span>Conservatory: set the facets of a curved wall</span>
            </div>
            <div className="shortcut-item">
              <kbd>C</kbd> <span>Bay: switch between box, canted and bow</span>
            </div>
            <div className="shortcut-item">
              <kbd>3</kbd> <kbd>5</kbd> <kbd>7</kbd> <kbd>9</kbd> <span>Bay: set the facets of a bow</span>
            </div>
          </div>
        )}
        <div className="shortcuts-section">
          <h4>Navigation</h4>
          {!in3D && (
            <>
              <div className="shortcut-item">
                <kbd>+</kbd> <span>Zoom in</span>
              </div>
              <div className="shortcut-item">
                <kbd>-</kbd> <span>Zoom out</span>
              </div>
              <div className="shortcut-item">
                <kbd>0</kbd> <span>Fit the model in view</span>
              </div>
            </>
          )}
          <div className="shortcut-item">
            <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> <span>Move element</span>
          </div>
        </div>
        <div className="shortcuts-section">
          <h4>Actions</h4>
          <div className="shortcut-item">
            <kbd>Ctrl</kbd> + <kbd>Z</kbd> <span>Undo</span>
          </div>
          <div className="shortcut-item">
            <kbd>Ctrl</kbd> + <kbd>Y</kbd> <span>Redo</span>
          </div>
          <div className="shortcut-item">
            <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> <span>Redo (alternative)</span>
          </div>
          {in3D ? (
            <>
              <div className="shortcut-item">
                <kbd>Delete</kbd> or <kbd>Backspace</kbd> <span>Delete selected element</span>
              </div>
              <div className="shortcut-item">
                <kbd>Escape</kbd> <span>Clear selection</span>
              </div>
            </>
          ) : (
            <>
              <div className="shortcut-item">
                <kbd>Backspace</kbd> <span>Remove last point while drawing; or remove selected polygon vertex</span>
              </div>
              <div className="shortcut-item">
                <kbd>Delete</kbd> <span>Delete selected element; or remove selected polygon vertex</span>
              </div>
              <div className="shortcut-item">
                <kbd>Escape</kbd> <span>Cancel drawing / Clear selection</span>
              </div>
            </>
          )}
          <div className="shortcut-item">
            <kbd>Z</kbd> <span>Toggle zen mode</span>
          </div>
          <div className="shortcut-item">
            <kbd>W</kbd> <kbd>D</kbd> <span>Add a window or door to the selected wall</span>
          </div>
          <div className="shortcut-item">
            <kbd>F1</kbd> <span>Open the help for the box you are in</span>
          </div>
        </div>
        <div className="shortcuts-section">
          <h4>Snap options</h4>
          {/* 3D edit handles snap to corners only. */}
          <div className="shortcut-item">
            <label style={checkboxRowStyle}>
              <input
                type="checkbox"
                checked={!!snapCorners}
                onChange={(e) => setSnapCorners(e.target.checked)}
              />
              <span>Snap to corners</span>
            </label>
          </div>
          {!in3D && (
            <>
              <div className="shortcut-item">
                <label style={checkboxRowStyle}>
                  <input
                    type="checkbox"
                    checked={!!snapAngles}
                    onChange={(e) => setSnapAngles(e.target.checked)}
                  />
                  <span>Snap to right angles</span>
                </label>
              </div>
              <div className="shortcut-item">
                <label style={checkboxRowStyle}>
                  <input
                    type="checkbox"
                    checked={snapPlan}
                    onChange={(e) => setSnapPlan(e.target.checked)}
                  />
                  <span>Snap to plan</span>
                </label>
              </div>
              <div className="shortcut-item">
                <label style={checkboxRowStyle}>
                  <input
                    type="checkbox"
                    checked={vertexSnapMode}
                    onChange={(e) => setVertexSnapMode(e.target.checked)}
                  />
                  <span>Vertex snap mode</span>
                </label>
              </div>
            </>
          )}
        </div>
        {/* Labels and line dimensions are drawn only in 2D. */}
        {!in3D && (
          <>
            <div className="shortcuts-section">
              <h4>Label visibility</h4>
              <div className="shortcut-item">
                <label style={{ display: 'flex', gap: 8, width: '100%', flexDirection: 'column', alignItems: 'flex-start' }}>
                  {/* eslint-disable-next-line vulcan/design-system-controls -- the canvas toolbar's label setting */}
                  <select
                    value={labelVisibility}
                    onChange={(e) => setLabelVisibility(e.target.value as LabelVisibility)}
                    style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid rgba(255,255,255,0.2)', backgroundColor: 'rgba(0,0,0,0.3)', color: 'var(--semantic-on-color)', width: '100%' }}
                  >
                    <option value="always">Always show labels</option>
                    <option value="selected">Show selected + hover</option>
                  </select>
                </label>
              </div>
            </div>
            <div className="shortcuts-section">
              <h4>Display</h4>
              <div className="shortcut-item">
                <label style={checkboxRowStyle}>
                  <input
                    type="checkbox"
                    checked={showLineDimensions}
                    onChange={(e) => setShowLineDimensions(e.target.checked)}
                  />
                  <span>Show line dimensions</span>
                </label>
              </div>
            </div>
          </>
        )}
        <div className="shortcuts-section">
          <h4>Mouse controls</h4>
          {in3D ? (
            <>
              <div className="shortcut-item">
                <span>Drag</span> <span>Turn the view</span>
              </div>
              <div className="shortcut-item">
                <span>Right-drag</span> <span>Pan the view</span>
              </div>
              <div className="shortcut-item">
                <span>Shift, Ctrl or Cmd + drag</span> <span>Pan the view</span>
              </div>
              <div className="shortcut-item">
                <span>Scroll / Middle-drag</span> <span>Zoom in or out</span>
              </div>
              <div className="shortcut-item">
                <span>Click</span> <span>Select an element</span>
              </div>
              <div className="shortcut-item">
                <span>Shift + Click</span> <span>Add an element to the selection or remove it</span>
              </div>
              <div className="shortcut-item">
                <span>Double-click in the Elements panel</span> <span>Show the element in the centre of the view</span>
              </div>
            </>
          ) : (
            <>
              <div className="shortcut-item">
                <span>Space + Drag</span> <span>Pan canvas while drawing</span>
              </div>
              <div className="shortcut-item">
                <span>Middle mouse + Drag</span> <span>Pan canvas</span>
              </div>
              <div className="shortcut-item">
                <span>Scroll / Two-finger swipe</span> <span>Pan canvas</span>
              </div>
              <div className="shortcut-item">
                <span>Ctrl/Cmd + Scroll</span> <span>Zoom around cursor</span>
              </div>
              <div className="shortcut-item">
                <span>Click + Drag (not drawing)</span> <span>Marquee select</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
