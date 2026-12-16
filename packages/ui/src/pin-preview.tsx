// packages/ui/src/pin-preview.tsx
import { useEffect, useRef, useState } from 'react';
import type { OpPreview } from '@worldstack/ai';
import type { Context } from './workspace.js';

type MapPreview = NonNullable<OpPreview['map']>;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** A map with a pins operation drawn on it: existing pins dimmed, proposed ones highlighted and, with `move`, draggable. */
export function PinPreview({ ctx, map, move }: { ctx: Context; map: MapPreview; move?: ((pin: string, x: number, y: number) => void) | undefined }) {
  const [url, setUrl] = useState<string | null>();
  const [drag, setDrag] = useState<{ pin: string; x: number; y: number }>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!map.hash) return;
    let live = true;
    let made = '';
    setUrl(undefined);
    ctx.world
      .readAsset(map.hash)
      .then((bytes) => {
        made = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
        if (live) setUrl(made);
        else URL.revokeObjectURL(made);
      })
      // Not downloaded yet, or no access: the pins still show on a blank area.
      .catch(() => live && setUrl(null));
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [map.hash]);
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };
  const drop = () => {
    if (drag) move?.(drag.pin, drag.x, drag.y);
    setDrag(undefined);
  };
  const shown = (p: MapPreview['pins'][number]) => (drag?.pin === p.pin ? drag : p);
  return (
    <div
      className={'pin-preview' + (url ? '' : ' blank')}
      ref={box}
      onPointerMove={(e) => drag && setDrag({ pin: drag.pin, ...at(e) })}
      onPointerUp={drop}
      onPointerCancel={() => setDrag(undefined)}
    >
      {url && <img src={url} alt="" draggable={false} />}
      {!map.hash && <p>This map has no image.</p>}
      {url === null && <p>The map image isn't available on this computer.</p>}
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        {map.pins.map((p) => p.from && <line key={p.pin} x1={p.from[0]} y1={p.from[1]} x2={shown(p).x} y2={shown(p).y} />)}
      </svg>
      {map.pins.map((p) => {
        const { x, y } = shown(p);
        const movable = !!move && (p.state === 'add' || p.state === 'move');
        return (
          <button
            key={p.pin}
            type="button"
            className={'pin ' + p.state}
            style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
            title={p.name}
            aria-label={`${p.name}: ${{ keep: 'existing pin', add: 'new pin', move: 'moved pin', remove: 'removed pin' }[p.state]}${movable ? ', drag or use the arrow keys to adjust' : ''}`}
            onPointerDown={movable ? (e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ pin: p.pin, x, y });
            } : undefined}
            onKeyDown={movable ? (e) => {
              const step = e.shiftKey ? 0.05 : 0.01;
              const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
              if (!d) return;
              e.preventDefault();
              move!(p.pin, clamp(x + d[0]!), clamp(y + d[1]!));
            } : undefined}
          >
            {p.state !== 'keep' && <span>{p.name}</span>}
          </button>
        );
      })}
    </div>
  );
}
