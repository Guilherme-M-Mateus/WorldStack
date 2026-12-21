// packages/ui/src/vision.ts
import * as C from '@worldstack/core';
import type { FetchImage, ImagePart, ImagePort, RenderRequest, Rendered } from '@worldstack/ai';
import type { WorldStore } from '@worldstack/storage';
import { terrainBitmap } from './terrain.js';

/** Anthropic's recommended long edge; larger images cost more and are scaled down by the provider anyway. */
export const MAX_EDGE = 1568;
const MAX_ENCODED = 5 * 1024 * 1024;
export const MAX_PASTE_BYTES = 16 * 1024 * 1024;
export const PASTE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function format(bytes: Uint8Array): string {
  const s = String.fromCharCode(...bytes.slice(0, 12));
  if (s.startsWith('\x89PNG')) return 'PNG';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'JPEG';
  if (s.startsWith('GIF8')) return 'GIF';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'WebP';
  if (s.includes('<svg') || s.startsWith('<?xml')) return 'SVG, which is not supported';
  return 'unknown format';
}
async function decode(bytes: Uint8Array): Promise<ImageBitmap> {
  try {
    // Animated GIFs decode to their first frame.
    return await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  } catch {
    throw new Error(`Could not read this image (${format(bytes)}).`);
  }
}
async function asset(world: WorldStore, hash: string): Promise<Uint8Array> {
  try {
    return await world.readAsset(hash);
  } catch {
    throw new Error("This image isn't available on this computer.");
  }
}
function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function transparent(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number): boolean {
  const data = ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < data.length; i += 4 * 7) if (data[i]! < 255) return true;
  return false;
}
async function encode(canvas: OffscreenCanvas, alpha: boolean): Promise<ImagePart> {
  const mediaType = alpha ? 'image/png' : 'image/jpeg';
  const blob = await canvas.convertToBlob({ type: mediaType, quality: 0.85 });
  if (blob.size > MAX_ENCODED) throw new Error('The image is too large to send, even after scaling it down.');
  return { type: 'image', mediaType, data: base64(await blob.arrayBuffer()) };
}
function canvasFor(w: number, h: number, scale: number) {
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const canvas = new OffscreenCanvas(width, height);
  return { canvas, ctx: canvas.getContext('2d')!, width, height };
}
const fit = (w: number, h: number, extra = 1) => Math.min(1, MAX_EDGE / Math.max(w, h)) * extra;

function label(ctx: OffscreenCanvasRenderingContext2D, text: string, x: number, y: number) {
  ctx.lineWidth = Math.max(2, ctx.lineWidth);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = '#111';
  ctx.fillText(text, x, y);
}

/** The map with a labelled coordinate grid (full-map fractions) and its pins. */
function drawMap(img: ImageBitmap, req: Extract<RenderRequest, { kind: 'map' }>, extra: number) {
  const r = req.region ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
  const sw = (r.x1 - r.x0) * img.width;
  const sh = (r.y1 - r.y0) * img.height;
  const { canvas, ctx, width, height } = canvasFor(sw, sh, fit(sw, sh, extra));
  ctx.drawImage(img, r.x0 * img.width, r.y0 * img.height, sw, sh, 0, 0, width, height);
  const px = (x: number) => ((x - r.x0) / (r.x1 - r.x0)) * width;
  const py = (y: number) => ((y - r.y0) / (r.y1 - r.y0)) * height;
  const font = Math.max(12, Math.round(Math.max(width, height) / 80));
  ctx.font = `600 ${font}px sans-serif`;
  ctx.textBaseline = 'top';
  for (let i = 0; i <= 20; i++) {
    const v = i / 20;
    const major = i % 2 === 0;
    ctx.strokeStyle = major ? 'rgba(0,0,0,0.45)' : 'rgba(0,0,0,0.2)';
    ctx.lineWidth = major ? 1.5 : 1;
    ctx.setLineDash(major ? [] : [4, 4]);
    if (v >= r.x0 && v <= r.x1) {
      ctx.beginPath();
      ctx.moveTo(px(v), 0);
      ctx.lineTo(px(v), height);
      ctx.stroke();
      if (major) label(ctx, v.toFixed(1), px(v) + 3, 2);
    }
    if (v >= r.y0 && v <= r.y1) {
      ctx.beginPath();
      ctx.moveTo(0, py(v));
      ctx.lineTo(width, py(v));
      ctx.stroke();
      if (major) label(ctx, v.toFixed(1), 2, py(v) + 2);
    }
  }
  ctx.setLineDash([]);
  ctx.textBaseline = 'middle';
  const trace = (points: [number, number][], close: boolean) => {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(px(x), py(y)) : ctx.moveTo(px(x), py(y))));
    if (close) ctx.closePath();
  };
  const fog = req.shapes?.filter((s) => s.type === 'Fog') ?? [];
  for (const s of req.shapes ?? []) {
    if (s.type === 'Fog') continue;
    if (s.type === 'Label') {
      ctx.fillStyle = s.color;
      label(ctx, s.text ?? '', px(s.points[0]![0]), py(s.points[0]![1]));
      continue;
    }
    trace(s.points, s.type === 'Polygon');
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 3;
    if (s.type === 'Polygon') {
      ctx.globalAlpha = 0.2;
      ctx.fillStyle = s.color;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (s.territory) ctx.setLineDash([7, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const pin of req.pins) {
    if (pin.x < r.x0 || pin.x > r.x1 || pin.y < r.y0 || pin.y > r.y1) continue;
    const [x, y] = [px(pin.x), py(pin.y)];
    ctx.beginPath();
    ctx.arc(x, y, font * 0.45, 0, Math.PI * 2);
    ctx.fillStyle = '#c0392b';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    if (pin.name) label(ctx, pin.name, x + font * 0.7, y);
  }
  // Drawn last: for players fog hides everything beneath it, as on their screen.
  for (const s of fog) {
    trace(s.points, true);
    ctx.fillStyle = req.opaqueFog ? '#6b6b6b' : 'rgba(110,110,110,0.45)';
    ctx.fill();
  }
  return { canvas, width, height };
}

async function drawBattle(world: WorldStore, img: ImageBitmap, req: Extract<RenderRequest, { kind: 'battlemap' }>, extra: number) {
  const faces = new Map<string, ImageBitmap | undefined>();
  for (const h of new Set(req.tokens.flatMap((t) => (t.image ? [t.image] : []))))
    faces.set(h, await decode(await asset(world, h)).catch(() => undefined)); // a missing face falls back to the disc
  const s = fit(img.width, img.height, extra);
  const { canvas, ctx, width, height } = canvasFor(img.width, img.height, s);
  ctx.drawImage(img, 0, 0, width, height);
  ctx.scale(s, s);
  if (req.grid) {
    ctx.strokeStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 1 / s;
    ctx.stroke(new Path2D(C.gridPath(req.grid, img.width, img.height)));
  }
  const cell = req.grid?.size ?? 50;
  ctx.font = `600 ${Math.max(12 / s, cell * 0.3)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const t of req.tokens) {
    ctx.beginPath();
    ctx.arc(t.x, t.y, (t.cells * cell) / 2 - cell * 0.06, 0, Math.PI * 2);
    ctx.fillStyle = t.color;
    ctx.fill();
    const face = t.image ? faces.get(t.image) : undefined;
    if (face) {
      const r = (t.cells * cell) / 2 - cell * 0.06;
      ctx.save();
      ctx.clip();
      const k = Math.max((2 * r) / face.width, (2 * r) / face.height);
      ctx.drawImage(face, t.x - (face.width * k) / 2, t.y - (face.height * k) / 2, face.width * k, face.height * k);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(t.x, t.y, r, 0, Math.PI * 2);
    }
    ctx.lineWidth = 2 / s;
    ctx.strokeStyle = face ? t.color : '#fff';
    ctx.stroke();
    // The assistant needs names even when a face covers the disc.
    label(ctx, t.label, t.x, face ? t.y + (t.cells * cell) / 2 + cell * 0.15 : t.y);
  }
  for (const f of faces.values()) f?.close();
  return { canvas, width, height };
}

/** Numbered thumbnails in a 3-column grid. A thumbnail that fails to load shows as a grey tile. */
async function drawSheet(fetch: FetchImage | undefined, req: Extract<RenderRequest, { kind: 'sheet' }>, extra: number, signal?: AbortSignal) {
  if (!fetch) throw new Error('Asset-bank images cannot be downloaded here.');
  const thumbs = await Promise.all(req.items.map((i) => fetch(i.url).then(decode).catch(() => undefined)));
  signal?.throwIfAborted();
  const tile = Math.round(300 * extra), pad = Math.round(28 * extra), cols = Math.min(3, req.items.length);
  const rows = Math.ceil(req.items.length / cols);
  const { canvas, ctx, width, height } = canvasFor(cols * tile, rows * (tile + pad), 1);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.font = `600 ${Math.round(14 * extra)}px sans-serif`;
  ctx.textBaseline = 'middle';
  req.items.forEach((item, i) => {
    const x = (i % cols) * tile, y = Math.floor(i / cols) * (tile + pad), img = thumbs[i];
    if (img) {
      const k = Math.min((tile - 8) / img.width, (tile - 8) / img.height);
      ctx.drawImage(img, x + (tile - img.width * k) / 2, y + (tile - img.height * k) / 2, img.width * k, img.height * k);
      img.close();
    } else {
      ctx.fillStyle = '#ccc';
      ctx.fillRect(x + 4, y + 4, tile - 8, tile - 8);
    }
    label(ctx, item.label + (img ? '' : ' (unavailable)'), x + 6, y + tile + pad / 2);
  });
  return { image: await encode(canvas, false), width, height };
}

async function draw(world: WorldStore, req: RenderRequest, extra: number, signal?: AbortSignal, fetch?: FetchImage): Promise<Rendered> {
  if (req.kind === 'sheet') return drawSheet(fetch, req, extra, signal);
  const img = req.kind === 'map' && 'terrain' in req
    ? await terrainBitmap(req.terrain, await asset(world, req.terrain.base.hash))
    : await decode(await asset(world, req.hash));
  signal?.throwIfAborted();
  try {
    if (req.kind === 'map') {
      const { canvas, width, height } = drawMap(img, req, extra);
      return { image: await encode(canvas, false), width, height };
    }
    if (req.kind === 'battlemap') {
      const { canvas, width, height } = await drawBattle(world, img, req, extra);
      return { image: await encode(canvas, false), width, height };
    }
    const { canvas, ctx, width, height } = canvasFor(img.width, img.height, fit(img.width, img.height, extra));
    ctx.drawImage(img, 0, 0, width, height);
    return { image: await encode(canvas, transparent(ctx, width, height)), width, height };
  } finally {
    img.close();
  }
}

/** Draws what the assistant asked to see. A too-large result is retried once at half size. */
export function imagePort(world: WorldStore, fetch?: FetchImage): ImagePort {
  return {
    async render(req, signal) {
      try {
        return await draw(world, req, 1, signal, fetch);
      } catch (e) {
        if (!(e instanceof Error) || !e.message.startsWith('The image is too large')) throw e;
        return draw(world, req, 0.5, signal, fetch);
      }
    },
  };
}

/** Re-encodes an image at half size, for providers that reject a request as too large. */
export async function shrink(image: ImagePart): Promise<ImagePart> {
  const bytes = Uint8Array.from(atob(image.data), (c) => c.charCodeAt(0));
  const img = await decode(bytes);
  const { canvas, ctx, width, height } = canvasFor(img.width, img.height, 0.5);
  ctx.drawImage(img, 0, 0, width, height);
  img.close();
  return encode(canvas, image.mediaType === 'image/png' && transparent(ctx, width, height));
}

/** A pasted or dropped file, checked and scaled for sending. Throws a message for the chat box. */
export async function attachment(file: File): Promise<ImagePart & { name: string }> {
  if (!PASTE_TYPES.includes(file.type)) throw new Error(`${file.name || 'That file'} is not a PNG, JPEG, WebP or GIF image.`);
  if (file.size > MAX_PASTE_BYTES) throw new Error(`${file.name || 'That image'} is larger than 16 MiB.`);
  const img = await decode(new Uint8Array(await file.arrayBuffer()));
  const { canvas, ctx, width, height } = canvasFor(img.width, img.height, fit(img.width, img.height));
  ctx.drawImage(img, 0, 0, width, height);
  img.close();
  return { ...(await encode(canvas, transparent(ctx, width, height))), name: file.name || 'pasted image' };
}
