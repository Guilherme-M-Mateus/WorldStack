// packages/ui/src/keys.ts
/** Every app-wide shortcut, shown in Settings → Shortcuts. Workspace handles them; the editor keeps its own undo. */
export const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: 'Ctrl Z', action: 'Undo' },
  { keys: 'Ctrl Shift Z  ·  Ctrl Y', action: 'Redo' },
  { keys: 'Ctrl K', action: 'Search entities' },
  { keys: 'Ctrl N', action: 'New entity' },
  { keys: 'Ctrl Shift N', action: 'Quick NPC while running a session' },
  { keys: 'Ctrl Space', action: 'Open the assistant' },
  { keys: 'Ctrl S', action: 'Save now' },
  { keys: 'Ctrl W', action: 'Close the current tab' },
  { keys: 'Ctrl B', action: 'Show or hide the navigator' },
  { keys: 'Ctrl ,', action: 'Settings' },
  { keys: 'Ctrl 1 · 2 · 3', action: 'Layout: Normal, Spread, Compact' },
  { keys: 'Esc', action: 'Close the panel or menu' },
  { keys: 'Right click', action: 'Actions for anything you point at' },
];
