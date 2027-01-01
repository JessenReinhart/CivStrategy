import { CONTROL_SECTIONS, type ControlSection } from './controlsHelpContent';

/** Returns the sections shown by the field manual for the active category chip. */
export function resolveVisibleControlSections(activeTitle: string | null): ControlSection[] {
  if (!activeTitle) return CONTROL_SECTIONS;
  const matched = CONTROL_SECTIONS.filter((section) => section.title === activeTitle);
  return matched.length > 0 ? matched : CONTROL_SECTIONS;
}
