// packages/ui/src/undo.ts
import { UndoManager, type Doc } from 'yjs';

/**
 * App-wide undo across the world index and every entity doc opened this session.
 * Each doc keeps its own Yjs UndoManager (local edits only: storage and sync apply updates with their own origins);
 * a shared stack remembers which doc changed last so Ctrl Z walks back in the order edits were made.
 * The page editor keeps its own undo (Collaboration's), whose transactions this does not track.
 */
export class History {
  private managers = new Map<Doc, UndoManager>();
  private undone: Doc[] = [];
  private redone: Doc[] = [];
  track(doc: Doc) {
    if (this.managers.has(doc)) return;
    const manager = new UndoManager(doc, { captureTimeout: 600 });
    manager.on('stack-item-added', (e: { type: 'undo' | 'redo'; origin: unknown }) => {
      if (e.origin === manager) return; // our own undo/redo; the stacks below are updated by the caller
      if (e.type === 'undo') {
        this.undone.push(doc);
        this.redone = [];
      }
    });
    this.managers.set(doc, manager);
  }
  private step(from: Doc[], to: Doc[], redo: boolean) {
    while (from.length) {
      const doc = from.pop()!;
      const manager = this.managers.get(doc);
      if (manager && (redo ? manager.redo() : manager.undo())) {
        to.push(doc);
        return true;
      }
    }
    return false;
  }
  undo = () => this.step(this.undone, this.redone, false);
  redo = () => this.step(this.redone, this.undone, true);
  destroy() {
    for (const m of this.managers.values()) m.destroy();
    this.managers.clear();
    this.undone = [];
    this.redone = [];
  }
}
