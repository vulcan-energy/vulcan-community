// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { FieldLabelWords } from '../FieldSource';
import { HOVER_OPEN_MS, LOCK_MS, PanelTitleHelp, Tooltip } from '../Tooltip';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const later = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const reducedMotion = (on: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: on && query.includes('reduce'), media: query }));

/** A field as `renderFieldLabel` draws it: the words, with help, inside the `<label htmlFor>` of the control. */
function Field({ type = 'text' }: { type?: 'text' | 'checkbox' }) {
  return (
    <div>
      <FieldLabelWords htmlFor="u-value">
        <Tooltip tier="field" label="U-value" text="The U-value of the whole window."
          guide="/docs/build-geometry-section-guide#edit-one-element" />
      </FieldLabelWords>
      <input id="u-value" type={type} />
      <button type="button">Next</button>
    </div>
  );
}

const withGuides = (node: ReactNode) => (
  <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
    guideUrl={(path) => `https://guides.test${path}`}>
    {node}
  </GeometryEditorServicePortsProvider>
);

describe('field help', () => {
  it('opens 0.5 s after the pointer rests on the label, with a ring, and closes when it leaves', () => {
    reducedMotion(false);
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Help: U-value' });
    fireEvent.mouseEnter(trigger);
    later(HOVER_OPEN_MS - 1);
    expect(screen.queryByRole('dialog')).toBeNull();
    later(1);
    expect(screen.getByRole('dialog')).toHaveTextContent('The U-value of the whole window.');
    expect(screen.getByTestId('help-ring')).not.toHaveClass('help-tip__ring--still');
    expect(screen.queryByRole('button', { name: 'Close help' })).toBeNull();
    fireEvent.mouseLeave(trigger);
    later(200);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('locks after the 2 s ring: the ring turns into ×, and the tip stays when the pointer leaves', () => {
    reducedMotion(false);
    render(withGuides(<Field />));
    const trigger = screen.getByRole('button', { name: 'Help: U-value' });
    fireEvent.mouseEnter(trigger);
    later(HOVER_OPEN_MS);
    later(LOCK_MS - 1);
    expect(screen.queryByRole('button', { name: 'Close help' })).toBeNull();
    later(1);
    expect(screen.getByRole('button', { name: 'Close help' })).toBeInTheDocument();
    expect(screen.queryByTestId('help-ring')).toBeNull();
    fireEvent.mouseLeave(trigger);
    later(1000);
    expect(screen.getByRole('link', { name: /Read more in the guide/ })).toHaveAttribute('href', 'https://guides.test/docs/build-geometry-section-guide#edit-one-element');
  });

  it('keeps the ring still with reduced motion, and still shows × at 2 s', () => {
    reducedMotion(true);
    render(<Field />);
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Help: U-value' }));
    later(HOVER_OPEN_MS);
    expect(screen.getByTestId('help-ring')).toHaveClass('help-tip__ring--still');
    later(LOCK_MS);
    expect(screen.getByRole('button', { name: 'Close help' })).toBeInTheDocument();
  });

  it('locks at once on a click, Enter or Space, without focusing the control; × and Esc close it and give the control the focus', () => {
    reducedMotion(false);
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Help: U-value' });
    const input = screen.getByRole('textbox', { name: 'U-value' });
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Close help' })).toBeInTheDocument();
    expect(document.activeElement).not.toBe(input);
    fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(input);

    for (const key of ['Enter', ' ']) {
      act(() => trigger.focus());
      fireEvent.keyDown(trigger, { key });
      expect(screen.getByRole('button', { name: 'Close help' })).toBeInTheDocument();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(document.activeElement).toBe(input);
    }
  });

  it('moves Tab from a locked trigger into the tip, and from its last item on to the control', () => {
    reducedMotion(false);
    render(withGuides(<Field />));
    const trigger = screen.getByRole('button', { name: 'Help: U-value' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.keyDown(trigger, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: /Read more in the guide/ }));
    // The browser moves Tab between the tip's own items; jsdom does not, so the test moves to × itself.
    const close = screen.getByRole('button', { name: 'Close help' });
    act(() => close.focus());
    fireEvent.keyDown(close, { key: 'Tab' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'U-value' }));
  });

  it('names the trigger "Help:" and the words, and the control by the words alone, a checkbox too', () => {
    for (const type of ['text', 'checkbox'] as const) {
      render(<Field type={type} />);
      expect(screen.getByRole('button', { name: 'Help: U-value' })).toBeInTheDocument();
      expect(screen.getByRole(type === 'text' ? 'textbox' : 'checkbox', { name: 'U-value' })).toBeInTheDocument();
      expect(screen.queryAllByRole('button', { name: 'U-value' })).toHaveLength(0);
      cleanup();
    }
    render(withGuides(<h2><PanelTitleHelp id="element-editor" title="Edit" /></h2>));
    expect(screen.getByRole('heading', { name: 'Edit' })).toBeInTheDocument();    cleanup();
    // A group named by a node that holds the words.
    render(<>
      <span id="door-words"><Tooltip tier="field" label="External door" text="A door to the outside." /></span>
      <div role="group" aria-labelledby="door-words"><button type="button">Yes</button></div>
    </>);
    expect(screen.getByRole('group', { name: 'External door' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Help: External door' })).toBeInTheDocument();
    cleanup();
    // Wrappers named by their content: a fieldset by its legend, a table by its caption, a figure by its figcaption.
    render(<>
      <fieldset><legend><Tooltip tier="field" label="Gas smart meter" text="A smart meter." /></legend><input type="radio" /></fieldset>
      <table><caption><Tooltip tier="field" label="Rooms" text="The rooms." /></caption><tbody><tr><td>1</td></tr></tbody></table>
      <figure><figcaption><Tooltip tier="field" label="Plan" text="The plan." /></figcaption></figure>
      <details><summary><h3><Tooltip tier="field" label="Vents" text="The vents." /></h3></summary></details>
    </>);
    // jsdom reads a legend or caption as text and skips the trigger's "Help:" label, as Chrome does not: check the
    // wrapper points at the words alone.
    for (const [element, words] of [[document.querySelector('fieldset'), 'Gas smart meter'], [document.querySelector('table'), 'Rooms'], [document.querySelector('figure'), 'Plan'], [document.querySelector('summary'), 'Vents'], [document.querySelector('h3'), 'Vents']] as const) {
      expect(document.getElementById(element!.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(words);
    }
  });

  it('keeps the control named by the label words alone, and describes it by the open tip', () => {
    reducedMotion(false);
    render(withGuides(<Field />));
    const input = screen.getByRole('textbox', { name: 'U-value' });
    expect(input).not.toHaveAttribute('aria-describedby');
    fireEvent.click(screen.getByRole('button', { name: 'Help: U-value' }));
    // Only the words describe it: not the link and not ×.
    expect(input).toHaveAccessibleDescription('The U-value of the whole window.');
    expect(screen.getByRole('dialog', { name: 'Help' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Help: U-value' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(input).not.toHaveAttribute('aria-describedby');
  });

  it('does not toggle a checkbox when its label words open help; the box itself still takes a click', () => {
    reducedMotion(false);
    render(<Field type="checkbox" />);
    const box = screen.getByRole('checkbox', { name: 'U-value' });
    fireEvent.click(screen.getByRole('button', { name: 'Help: U-value' }));
    expect(box).not.toBeChecked();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(box);
    expect(box).toBeChecked();
  });

  it('is no Tab stop, so a number typed after Tab goes into the next box', async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    render(<><input aria-label="Width" /><Field /></>);
    await user.type(screen.getByRole('textbox', { name: 'Width' }), '2.4');
    await user.tab();
    await user.keyboard('0.8');
    expect(screen.getByRole('textbox', { name: 'U-value' })).toHaveValue('0.8');
  });

  it('opens on F1 while its box keeps the focus, F1 again goes into it, and closing it goes back to the box', () => {
    reducedMotion(false);
    const shortcut = vi.fn();
    window.addEventListener('keydown', shortcut);
    render(withGuides(<Field />));
    const box = screen.getByRole('textbox', { name: 'U-value' });
    const label = screen.getByRole('button', { name: 'Help: U-value' });
    const f1 = () => fireEvent.keyDown(document.activeElement!, { key: 'F1' });
    act(() => box.focus());
    expect(f1()).toBe(false);
    expect(screen.getByRole('dialog')).toHaveTextContent('The U-value of the whole window.');
    expect(box).toHaveFocus();
    f1();
    expect(screen.getByRole('link', { name: /Read more/ })).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(box).toHaveFocus();
    // Opened and closed by a press on the label.
    act(() => label.focus());
    fireEvent.click(label);
    fireEvent.click(label);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(box).toHaveFocus();
    shortcut.mockClear();
    fireEvent.keyDown(label, { key: 'Backspace' });
    expect(shortcut).not.toHaveBeenCalled();
    window.removeEventListener('keydown', shortcut);
  });

  it("a panel heading's help is for no box: closing it leaves the focus on the heading, and F1 in the panel does not open it", () => {
    reducedMotion(false);
    render(<div><Tooltip tier="panel" label="Elements" text="Every element." /><input aria-label="Search" /></div>);
    const heading = screen.getByRole('button', { name: 'Help: Elements' });
    act(() => heading.focus());
    fireEvent.click(heading);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(heading).toHaveFocus();
    act(() => screen.getByRole('textbox', { name: 'Search' }).focus());
    fireEvent.keyDown(document.activeElement!, { key: 'F1' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is for the boxes of its own row where it names none, and stays a Tab stop where it has none', () => {
    reducedMotion(false);
    const help = (label: string) => <Tooltip tier="field" label={label} text={`${label} help`} />;
    render(<div>
      <div><span>{help('Row')}</span><button type="button">Yes</button><button type="button">No</button></div>
      <div><span>Plain</span><input aria-label="Plain" /></div>
      <div><FieldLabelWords htmlFor="area">{help('Area')}</FieldLabelWords><output id="area">12</output></div>
      <div><span>{help('From')}</span><span>{help('To')}</span><input aria-label="From 1" /><input aria-label="To 1" /></div>
    </div>);
    expect(screen.getAllByRole('button', { name: /^Help/ }).map((label) => label.tabIndex)).toEqual([-1, 0, 0, 0]);
    for (const [box, words] of [['No', 'Row help'], ['Plain', null], ['To 1', null]] as const) {
      act(() => (screen.queryByRole('textbox', { name: box }) ?? screen.getByRole('button', { name: box })).focus());
      fireEvent.keyDown(document.activeElement!, { key: 'F1' });
      if (words) expect(screen.getByRole('dialog')).toHaveTextContent(words);
      else expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.keyDown(window, { key: 'Escape' });
    }
  });

  it('shows one help tip at a time', () => {
    reducedMotion(false);
    render(<>
      <Tooltip tier="field" label="Width" text="Width help." />
      <Tooltip tier="field" label="Height" text="Height help." />
    </>);
    fireEvent.click(screen.getByRole('button', { name: 'Help: Width' }));
    fireEvent.click(screen.getByRole('button', { name: 'Help: Height' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toHaveTextContent('Height help.');
  });

  it('closes a locked tip on a press outside it, and keeps it on a press inside', () => {
    reducedMotion(false);
    render(withGuides(<Field />));
    fireEvent.click(screen.getByRole('button', { name: 'Help: U-value' }));
    fireEvent.pointerDown(screen.getByRole('link', { name: /Read more in the guide/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays open while the pointer crosses from the label into the tip', () => {
    reducedMotion(false);
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Help: U-value' });
    fireEvent.mouseEnter(trigger);
    later(HOVER_OPEN_MS);
    fireEvent.mouseLeave(trigger);
    fireEvent.mouseEnter(screen.getByRole('dialog'));
    later(1000);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows no guide link where the host has no website', () => {
    reducedMotion(false);
    render(<Field />);
    fireEvent.click(screen.getByRole('button', { name: 'Help: U-value' }));
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('panel help', () => {
  it('opens from the panel title with its text and guide link', () => {
    reducedMotion(false);
    render(withGuides(<h2><PanelTitleHelp id="element-editor" title="Edit" /></h2>));
    expect(screen.getByRole('heading', { name: 'Edit' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Help: Edit' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Change the selected element.');
    expect(screen.getByRole('link', { name: /Read more in the guide/ })).toHaveAttribute('href', 'https://guides.test/docs/build-geometry-section-guide#edit-one-element');
  });
});

describe('hint', () => {
  it('shows the control\'s own name on hover after 0.5 s and at once on focus, and Esc hides it', () => {
    render(<Tooltip tier="hint"><button type="button" aria-label="Use the automatic name">↺</button></Tooltip>);
    const button = screen.getByRole('button', { name: 'Use the automatic name' });
    fireEvent.mouseEnter(button);
    later(HOVER_OPEN_MS - 1);
    expect(screen.queryByRole('tooltip')).toBeNull();
    later(1);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Use the automatic name');
    expect(screen.queryByTestId('help-ring')).toBeNull();
    // The hint repeats the name: it does not describe the button a second time.
    expect(button).not.toHaveAttribute('aria-describedby');
    // Esc hides it and still reaches the menu or modal the control is in.
    const passed = vi.fn();
    window.addEventListener('keydown', passed);
    fireEvent.keyDown(window, { key: 'Escape' });
    window.removeEventListener('keydown', passed);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(passed).toHaveBeenCalledTimes(1);
    act(() => button.focus());
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
  });

  it('stays closed on focus a click gives or a closing menu hands back, which is not :focus-visible', () => {
    render(<Tooltip tier="hint" text="Choose a storey first."><button type="button">Wall</button></Tooltip>);
    const button = screen.getByRole('button', { name: 'Wall' });
    const matches = button.matches.bind(button);
    vi.spyOn(button, 'matches').mockImplementation((selector: string) => selector === ':focus-visible' ? false : matches(selector));
    act(() => button.focus());
    expect(button).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('closes, or does not open, when its control is pressed, and stays on a control that is off', () => {
    const hint = (off: boolean) => <Tooltip tier="hint" text="Saved values"><button type="button" aria-disabled={off}>Presets</button></Tooltip>;
    const { rerender } = render(hint(false));
    const button = screen.getByRole('button', { name: 'Presets' });
    fireEvent.mouseEnter(button);
    later(HOVER_OPEN_MS);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    fireEvent.click(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.mouseEnter(button);
    fireEvent.click(button);
    later(HOVER_OPEN_MS);
    expect(screen.queryByRole('tooltip')).toBeNull();
    rerender(hint(true));
    fireEvent.mouseEnter(button);
    later(HOVER_OPEN_MS);
    fireEvent.click(button);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
  });

  it('describes a control with visible words by its hint at all times, with no hover or focus', () => {
    render(<Tooltip tier="hint" text="4 runs failed: A, B, C, D"><button type="button">4 runs failed: A, B, C +1 more</button></Tooltip>);
    expect(screen.getByRole('button')).toHaveAccessibleDescription('4 runs failed: A, B, C, D');
    expect(screen.queryByRole('tooltip')).toBeNull();
    // The words are not the button's text, nor its row's.
    expect(screen.getByRole('button').parentElement).toHaveTextContent(/^4 runs failed: A, B, C \+1 more$/);
  });

  it('gives a control that is aria-disabled its reason, and lets it take focus to show it', () => {
    render(<Tooltip tier="hint" text="The form view is not available for this category.">
      <button type="button" aria-disabled="true">Form</button>
    </Tooltip>);
    const button = screen.getByRole('button', { name: 'Form' });
    expect(button).toHaveAccessibleDescription('The form view is not available for this category.');
    act(() => button.focus());
    expect(button).toHaveFocus();
    expect(screen.getByRole('tooltip')).toHaveTextContent('The form view is not available for this category.');
  });

  it('stays while focus holds it, after the pointer passes over and leaves', () => {
    render(<Tooltip tier="hint"><button type="button" aria-label="Use the automatic name">↺</button></Tooltip>);
    const button = screen.getByRole('button', { name: 'Use the automatic name' });
    act(() => button.focus());
    fireEvent.mouseEnter(button);
    fireEvent.mouseLeave(button);
    later(1000);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    // Through the tip and out: focus still holds it. Then focus leaves, and it closes.
    fireEvent.mouseEnter(button);
    fireEvent.mouseLeave(button, { relatedTarget: screen.getByRole('tooltip') });
    fireEvent.mouseEnter(screen.getByRole('tooltip'));
    fireEvent.mouseLeave(screen.getByRole('tooltip'));
    later(1000);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    act(() => button.blur());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps the same control when a reason comes and goes, and shows nothing while there is none', () => {
    const Save = ({ reason }: { reason: string | null }) => (
      <Tooltip tier="hint" text={reason}><button type="button" aria-disabled={reason ? true : undefined}>Save</button></Tooltip>
    );
    const { rerender } = render(<Save reason={null} />);
    const button = screen.getByRole('button', { name: 'Save' });
    act(() => button.focus());
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(button).not.toHaveAttribute('aria-describedby');
    rerender(<Save reason="Give the model a name first." />);
    expect(screen.getByRole('button', { name: 'Save' })).toBe(button);
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleDescription('Give the model a name first.');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Give the model a name first.');
  });

  it('shows a label cut short in full, and does not read it twice', () => {
    render(<Tooltip tier="hint" text="Space heating energy demand"><button type="button">Space heating energy demand</button></Tooltip>);
    const button = screen.getByRole('button', { name: 'Space heating energy demand' });
    expect(button).not.toHaveAttribute('aria-describedby');
    act(() => button.focus());
    expect(screen.getByRole('tooltip')).toHaveTextContent('Space heating energy demand');
  });

  it('describes a link by its hint', () => {
    render(<Tooltip tier="hint" text="Opens in a new tab."><a href="/docs">Guide</a></Tooltip>);
    expect(screen.getByRole('link', { name: 'Guide' })).toHaveAccessibleDescription('Opens in a new tab.');
  });

  it('adds no element around its control and keeps the control\'s own ref', () => {
    const ref = { current: null as HTMLButtonElement | null };
    const { container } = render(<div className="row"><Tooltip tier="hint" text="Go to this input"><button ref={ref} type="button">Area</button></Tooltip></div>);
    // The row's selectors (`.row > button`, `button + button`, `:last-child`) still reach the control.
    expect(container.querySelector('.row > button')).toBe(screen.getByRole('button', { name: 'Area' }));
    expect(container.querySelector('.row')!.children).toHaveLength(1);
    expect(ref.current).toBe(screen.getByRole('button', { name: 'Area' }));
  });

  it('refuses a control that does not take its ref', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const NoRef = () => <button type="button" aria-label="Zoom in">+</button>;
    render(<Tooltip tier="hint"><NoRef aria-label="Zoom in" /></Tooltip>);
    expect(() => later(0)).toThrow(/must take its ref/);
  });

  it('refuses a hint with no words', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Tooltip tier="hint"><button type="button">x</button></Tooltip>)).toThrow(/needs words/);
  });
});
