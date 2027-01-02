import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, X } from 'lucide-react';
import { CONTROLS_HELP_EVENT } from '../utils/controlsHelpEvent';
import { CONTROLS_SHEET_TEST_ID, resolveControlsHelpKeyAction } from '../utils/controlsHelpHotkey';
import { installControlsSheetKeyboardGuard } from '../utils/controlsSheetKeyboardGuard';
import { CONTROL_SECTIONS } from './controlsHelpContent';
import { resolveVisibleControlSections } from './controlsHelpFilters';

const dispatchControlsHelpToggle = () => {
  window.dispatchEvent(new CustomEvent(CONTROLS_HELP_EVENT));
};

export const ControlsHelpPanel: React.FC<{ onClose: () => void }> = React.memo(({ onClose }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const visibleSections = resolveVisibleControlSections(activeSection);

  // The sheet sits over a live match whose keyboard listeners live on window.
  // Consume keys in the capture phase while the sheet is open so the match
  // behind it does not pause, pan, demolish or toggle panels.
  useEffect(() => installControlsSheetKeyboardGuard({
    getDialog: () => dialogRef.current,
    onClose,
  }), [onClose]);

  return (
  <div
    className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-sm p-6"
    onClick={onClose}
  >
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Controls"
      data-testid={CONTROLS_SHEET_TEST_ID}
      className="hud-surface max-h-[85vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-white/10 bg-[#0b0b0b]/97 p-5 text-stone-200 shadow-2xl"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-amber-300">
            <Keyboard size={16} />
            <h2 className="hud-kicker text-amber-300">Controls</h2>
          </div>
          <p className="mt-1 text-xs text-stone-400">
            Ancient Realms field manual — press <kbd className="rounded border border-white/15 px-1 font-mono">F4</kbd> or
            <kbd className="ml-1 rounded border border-white/15 px-1 font-mono">Esc</kbd> to close.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close controls"
          title="Close controls"
          className="rounded p-1 text-stone-400 transition-colors hover:bg-white/10 hover:text-white"
        >
          <X size={16} />
        </button>
      </div>

      <div
        role="group"
        aria-label="Filter controls by category"
        className="mb-4 flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          data-testid="controls-section-filter-all"
          aria-pressed={activeSection === null}
          onClick={() => setActiveSection(null)}
          className={`rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-wide transition-colors ${
            activeSection === null
              ? 'border-amber-400/50 bg-amber-400/20 text-amber-200'
              : 'border-white/10 bg-white/5 text-stone-400 hover:border-white/20 hover:text-stone-200'
          }`}
        >
          All
        </button>
        {CONTROL_SECTIONS.map((section) => {
          const active = activeSection === section.title;
          return (
            <button
              key={section.title}
              type="button"
              data-testid="controls-section-filter"
              aria-pressed={active}
              onClick={() => setActiveSection(active ? null : section.title)}
              className={`rounded-full border px-2.5 py-1 text-[10px] uppercase tracking-wide transition-colors ${
                active
                  ? 'border-amber-400/50 bg-amber-400/20 text-amber-200'
                  : 'border-white/10 bg-white/5 text-stone-400 hover:border-white/20 hover:text-stone-200'
              }`}
            >
              {section.title}
            </button>
          );
        })}
      </div>

      <div className={activeSection ? 'grid gap-5' : 'grid gap-5 sm:grid-cols-2'}>
        {visibleSections.map((section) => (
          <section key={section.title} className="min-w-0">
            <h3 className="hud-kicker mb-2 text-stone-400">{section.title}</h3>
            <dl className="flex flex-col gap-1.5">
              {section.entries.map((entry) => (
                <div key={`${entry.keys}-${entry.action}`} className="flex items-baseline gap-2 text-xs leading-snug">
                  <dt className="shrink-0 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
                    {entry.keys}
                  </dt>
                  <dd className="min-w-0 text-stone-300">{entry.action}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  </div>
  );
});
ControlsHelpPanel.displayName = 'ControlsHelpPanel';

/**
 * Rendered for the whole match. F4 is handled here rather than in the Phaser
 * keyboard plugin so the sheet still opens while the scene is slow to boot.
 */
export const ControlsHelp: React.FC = React.memo(() => {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, []);

  useEffect(() => {
    const toggle = () => setOpen((previous) => !previous);
    window.addEventListener(CONTROLS_HELP_EVENT, toggle);
    return () => window.removeEventListener(CONTROLS_HELP_EVENT, toggle);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveControlsHelpKeyAction(event, openRef.current);
      if (action === 'toggle') {
        event.preventDefault();
        setOpen((previous) => !previous);
      } else if (action === 'close') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <button
        type="button"
        data-testid="controls-help-button"
        aria-label="Controls"
        title="Controls (F4)"
        onClick={dispatchControlsHelpToggle}
        className="hud-surface fixed right-2.5 top-2.5 z-40 flex h-8 items-center gap-1.5 rounded-md border border-white/10 px-2 text-[10px] uppercase tracking-wide text-stone-300 transition-colors hover:border-amber-400/60 hover:text-amber-200"
      >
        <Keyboard size={13} />
        <span className="font-mono">F4</span>
      </button>
      {open && <ControlsHelpPanel onClose={handleClose} />}
    </>
  );
});
ControlsHelp.displayName = 'ControlsHelp';
