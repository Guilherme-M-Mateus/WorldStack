// packages/ai/src/assets/bank.ts
import type { WorldStore } from '@worldstack/storage';

export const collections = ['Artwork', 'Characters', 'Items', 'Locations', 'Battle Maps'] as const;
export type BankAsset = {
  collection: typeof collections[number]; id: string; kind: 'person' | 'creature' | 'animal' | 'place' | 'weather' | 'item' | 'scene' | 'battlemap'; tags: string[];
  gridSize?: number;
  title: string; creator: string; date: string; license: string; source: string; image: string; thumb: string;
};
/** Downloads an image from an asset-bank host. The desktop shell allows only those hosts. */
export type FetchImage = (url: string) => Promise<Uint8Array>;

let catalog: Promise<BankAsset[]> | undefined;
// Keep the generated museum catalog separate from the bundled game assets.
export const loadBank = () => (catalog ??= Promise.all([
  import('./bank.json', { with: { type: 'json' } }), import('./game.js'),
]).then(([art, game]) => [
  ...(art.default.assets as Omit<BankAsset, 'collection'>[]).map(a => ({ ...a, collection: 'Artwork' as const })),
  ...game.assets,
]));

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Best matches first: tags count most, then title words; every query word must match somewhere. */
export function searchBank(assets: BankAsset[], query: string, kind?: string, limit = 12, collection?: string) {
  const terms = words(query);
  const scored: [number, BankAsset][] = [];
  for (const a of assets) {
    if (collection && a.collection !== collection) continue;
    if (kind && a.kind !== kind) continue;
    const tags = new Set(a.tags.flatMap(words)), title = new Set(words(a.title + ' ' + a.creator));
    let score = 0;
    for (const t of terms) {
      const s = tags.has(t) ? 3 : title.has(t) ? 2 : a.kind === t ? 2 : [...tags].some(x => x.startsWith(t)) ? 1 : 0;
      if (!s) { score = 0; break; }
      score += s;
    }
    if (score || !terms.length) scored.push([score, a]);
  }
  // Prefer bundled images on ties because remote artwork may be unavailable.
  return scored.sort(([left, a], [right, b]) => right - left
    || Number(a.collection === 'Artwork') - Number(b.collection === 'Artwork')
    || a.id.localeCompare(b.id)).slice(0, limit).map(([, a]) => a);
}

const EXT: [RegExp, string][] = [[/^\xff\xd8/, 'jpg'], [/^\x89PNG/, 'png'], [/^RIFF....WEBP/s, 'webp'], [/^GIF8/, 'gif']];
/** Copies a bank image into the world's assets and returns its hash. */
export async function importAsset(world: Pick<WorldStore, 'putAsset'>, fetch: FetchImage, asset: BankAsset) {
  const bytes = await fetch(asset.image);
  const head = String.fromCharCode(...bytes.slice(0, 12));
  const ext = EXT.find(([re]) => re.test(head))?.[1];
  if (!ext) throw new Error(`${asset.id} did not download as an image. Try another asset.`);
  return world.putAsset(bytes, ext);
}

export async function bankAsset(id: string) {
  const asset = (await loadBank()).find(a => a.id === id);
  if (!asset) throw new Error(`No asset ${id}. Use find_assets.`);
  return asset;
}
export const credit = (a: BankAsset) => `"${a.title}"${a.creator ? ' by ' + a.creator : ''}${a.date ? ', ' + a.date : ''} (${a.license}, ${a.source})`;
