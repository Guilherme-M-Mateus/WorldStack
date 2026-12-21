import { rng } from '../geo/types.js';
import { kindName, kindOf } from './catalog.js';
import type { Era } from './types.js';

/** One deterministic sequence per city, in descending footprint order. */
export function buildingNames(seed: number, era: Era, used = new Set<string>()) {
  const random = rng(seed);
  const pick = (words: string) => {
    const choices = words.split(' ');
    return choices[Math.floor(random() * choices.length)]!;
  };
  return (key: string) => {
    const kind = kindName(key, era);
    const patron = pick('Aldric Elian Mira Brigid Oswin Agnes Cora Leofric');
    const place = pick('Highgate Redstone Willow Greyhaven Northgate Ashford Raven Hillcrest Dawn Westbrook');
    const base = key === 'inn' || key === 'tavern'
      ? 'The ' + pick('Gilded Silver Dancing Merry Scarlet') + ' ' + pick('Goose Hart Swan Fox Hare')
      : kindOf(key)?.category === 'religious' && era !== 'ancient' ? "St. " + patron + "'s " + kind
      : place + ' ' + kind;
    let name = base;
    for (let i = 2; used.has(name); i++) name = base + ' ' + i;
    used.add(name);
    return name;
  };
}
