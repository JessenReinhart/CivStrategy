export interface ControlEntry {
  keys: string;
  action: string;
}

export interface ControlSection {
  title: string;
  entries: ControlEntry[];
}

/**
 * The controls sheet is the only place a player can learn the hotkey set: every
 * command here is bound in InputManager / GameUI / Living City HUD panels, so
 * keep the wording in step with those handlers instead of treating this list as
 * static documentation.
 */
export const CONTROL_SECTIONS: ControlSection[] = [
  {
    title: 'Selection',
    entries: [
      { keys: 'Left-click / drag', action: 'Pick a unit or building, or box-select units' },
      { keys: 'Double-click a unit', action: 'Select every unit of that type on screen' },
      { keys: 'Shift + click / drag', action: 'Add units to the selection, or remove an already selected unit' },
      { keys: 'F1', action: 'Select all your soldiers on screen' },
      { keys: 'F2', action: 'Select your whole army (press again to jump the camera to it)' },
      { keys: '2', action: 'Find the next idle villager (until group 2 is bound)' },
      { keys: 'Esc', action: 'Clear the selection and cancel the current mode' },
    ],
  },
  {
    title: 'Commands',
    entries: [
      { keys: 'Right-click / double right-click', action: 'Move, attack, or double-click to run / charge' },
      { keys: 'Right-drag', action: 'Drag a tactical formation line, depth, and facing direction' },
      { keys: 'Alt + right-drag', action: 'Draw a freehand waypoint path for flanking maneuvers' },
      { keys: 'Shift + right-click', action: 'Queue the order behind the current one' },
      { keys: 'Barracks + right-click', action: 'Set the rally point for newly trained units' },
      { keys: 'F, then left-click', action: 'Attack-move: advance while engaging what you meet' },
      { keys: 'X / H', action: 'Stop, or hold position and fight without chasing' },
      { keys: 'R / G / K / L', action: 'Toggle Run pace, Guard mode, Skirmish kiting, or Formation Lock' },
      { keys: 'Castle + right-click', action: 'Garrison the selected units inside' },
      { keys: 'Q', action: 'Use the selected units\u2019 ability' },
      { keys: 'Delete', action: 'Demolish the selected building' },
    ],
  },
  {
    title: 'Living City & Realm',
    entries: [
      { keys: 'V', action: 'Open or close Workforce management (workplace slots & rations)' },
      { keys: 'N', action: 'Open or close Realm & Districts (emergent districts, satellites & supply routes)' },
      { keys: 'B', action: 'Open or close the build menu' },
    ],
  },
  {
    title: 'Groups, camera & game',
    entries: [
      { keys: 'Ctrl + 1\u20139', action: 'Bind the selection to a control group' },
      { keys: '1\u20139', action: 'Recall a group (press the same key twice to jump the camera)' },
      { keys: 'Shift + 1\u20139', action: 'Add the selection to a control group' },
      { keys: 'Arrow keys / WASD', action: 'Pan the camera \u00b7 Mouse wheel zooms' },
      { keys: 'Backspace', action: 'Jump to the latest \u201cunder attack\u201d alert' },
      { keys: 'Space', action: 'Pause or resume' },
      { keys: '+ / \u2212', action: 'Change the game speed' },
      { keys: 'Ctrl+S', action: 'Save the game' },
      { keys: 'F4', action: 'Open or close this controls sheet' },
    ],
  },
];
