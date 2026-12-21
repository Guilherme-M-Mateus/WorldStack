// packages/ui/src/drag.ts
import type { DragEvent as ReactDragEvent } from 'react';
/** Entity drag and drop. Any element with data-entity and draggable starts a drag; drop targets read the id here. */
export const ENTITY = 'application/worldstack';

type DragLike = { dataTransfer: DataTransfer | null };
/** True while an entity is dragged over a target (the id itself is only readable on drop). */
export const carries = (e: DragLike) => !!e.dataTransfer?.types.includes(ENTITY);
/** The dropped entity id ('' for other drops, such as files); run tabs ("run:<id>") give the entity id. */
export const dropped = (e: DragLike) => (e.dataTransfer?.getData(ENTITY) ?? '').replace(/^run:/, '');

/** Starts entity drags for the whole app: a name chip follows the pointer and body.dragging lights up drop targets. */
export function installEntityDrag() {
  let chip: HTMLElement | undefined;
  const end = () => {
    document.body.classList.remove('dragging');
    document.querySelectorAll('.drop-over').forEach((n) => n.classList.remove('drop-over'));
    chip?.remove();
    chip = undefined;
  };
  const start = (e: DragEvent) => {
    const source = (e.target as Element | null)?.closest?.<HTMLElement>('[data-entity][draggable=true]');
    const id = source?.dataset.entity;
    if (!source || !id || !e.dataTransfer) return;
    // Nav rows hold the name in a span next to badges like "🔒 Secret".
    const name = (source.dataset.name ?? source.querySelector(':scope > span')?.textContent ?? source.textContent ?? '').trim();
    if (!e.dataTransfer.types.includes(ENTITY)) e.dataTransfer.setData(ENTITY, id);
    e.dataTransfer.setData('text/plain', name);
    e.dataTransfer.effectAllowed = 'copyLink';
    chip = document.createElement('div');
    chip.className = 'drag-chip';
    chip.textContent = name;
    document.body.append(chip);
    e.dataTransfer.setDragImage(chip, 14, 18);
    // The class goes on after the browser has captured the drag image, so styles do not flash into it.
    requestAnimationFrame(() => document.body.classList.add('dragging'));
  };
  window.addEventListener('dragstart', start);
  window.addEventListener('dragend', end);
  window.addEventListener('drop', end);
  return () => {
    window.removeEventListener('dragstart', start);
    window.removeEventListener('dragend', end);
    window.removeEventListener('drop', end);
    end();
  };
}

/** Props for a drop target: highlights while an entity hovers it and hands the id to `drop` with the pointer event. */
export function dropTarget(drop: (id: string, e: ReactDragEvent) => void, accepts: () => boolean = () => true) {
  return {
    onDragOver(e: ReactDragEvent) {
      if (!carries(e) || !accepts()) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      // Only the innermost target under the pointer lights up (a field inside the drawer, not both).
      document.querySelectorAll('.drop-over').forEach((n) => n !== e.currentTarget && n.classList.remove('drop-over'));
      e.currentTarget.classList.add('drop-over');
    },
    onDragLeave(e: ReactDragEvent) {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('drop-over');
    },
    onDrop(e: ReactDragEvent) {
      if (e.defaultPrevented) return; // a nested target (the page editor) already took it
      const id = dropped(e);
      e.currentTarget.classList.remove('drop-over');
      if (!id || !accepts()) return;
      e.preventDefault();
      e.stopPropagation();
      drop(id, e);
    },
  };
}
