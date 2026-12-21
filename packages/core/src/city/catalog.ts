import { eras, type BuildingKind, type Category, type Era, type WardKind } from './types.js';

export const goods = (
  'grain wool cloth fish salt iron timber wine ale leather stone pottery glass books spices horses arms silver ' +
  'ore copper coal lead cheese hides oil sailcloth furs paper candles wax flour bread meat hay livestock tools silk gold dyes relics'
).split(' ').map(key => ({ key, name: key[0]!.toUpperCase() + key.slice(1) }));

export const catalog: BuildingKind[] = [];
const later: Era[] = ['medieval', 'renaissance', 'industrial'];
const modern: Era[] = ['industrial'];
const classical: Era[] = ['ancient', 'renaissance'];
const historic: Era[] = ['medieval', 'renaissance'];
const hall: Partial<BuildingKind> = { size: [150, 600], notable: true };
const grounds: Partial<BuildingKind> = { size: [800, 4000], storeys: [1, 1], notable: true };

type Row = [string, string, number | string, Partial<BuildingKind>?];
function group(category: Category, wards: WardKind[], rows: Row[]) {
  for (const [key, name, scale, options] of rows) {
    catalog.push({ key, name, category, wards, eras: [...eras], size: [30, 90], storeys: [1, 3],
      ...(typeof scale === 'number' ? { support: scale } : { rule: scale }), ...options });
  }
}

group('house', ['middle', 'poor', 'rich'], [['house', 'House', 'remaining lots']]);
group('craft', ['craft', 'market'], [
  ['shoemaker', 'Shoemaker', 150, { goods: ['leather'] }],
  ['furrier', 'Furrier', 250, { goods: ['furs'] }],
  ['tailor', 'Tailor', 250, { economy: { crafts: .1, government: .2 }, goods: ['cloth'] }],
  ['jeweler', 'Jeweler', 400, { economy: { government: .2 }, goods: ['silver', 'gold'] }],
  ['mason', 'Mason', 500, { economy: { mining: .1 }, goods: ['stone'] }],
  ['carpenter', 'Carpenter', 550, { economy: { mining: .2 }, goods: ['timber'] }],
  ['weaver', 'Weaver', 600, { economy: { crafts: .4 }, goods: ['cloth'] }],
  ['chandler', 'Chandler', 700, { economy: { fishing: .2, religion: .4 }, goods: ['candles'] }],
  ['cooper', 'Cooper', 700, { economy: { fishing: .2 } }],
  ['scabbardMaker', 'Scabbard maker', 850], ['hatmaker', 'Hatmaker', 950],
  ['saddler', 'Saddler', 1000, { economy: { military: .4 } }],
  ['purseMaker', 'Purse maker', 1100], ['buckleMaker', 'Buckle maker', 1400],
  ['plasterer', 'Plasterer', 1400],
  ['blacksmith', 'Blacksmith', 1500, { economy: { mining: .4, military: .2 }, goods: ['tools'] }],
  ['painter', 'Painter', 1500], ['roofer', 'Roofer', 1800], ['locksmith', 'Locksmith', 1900],
  ['ropemaker', 'Ropemaker', 1900, { economy: { fishing: .6 } }],
  ['scribe', 'Copyist', 2000, { economy: { trade: .2, learning: .4, religion: .4, government: .4 } }],
  ['sculptor', 'Sculptor', 2000], ['rugmaker', 'Rugmaker', 2000], ['harnessMaker', 'Harness maker', 2000],
  ['bleacher', 'Bleacher', 2100, { economy: { crafts: .4 } }],
  ['cutler', 'Cutler', 2300], ['glover', 'Glover', 2400], ['woodcarver', 'Woodcarver', 2400],
  ['bookbinder', 'Bookbinder', 3000, { eras: later }], ['illuminator', 'Illuminator', 3900, { eras: historic }],
]);
group('commerce', ['market', 'middle'], [
  ['maidservant', 'Domestic service agency', 250], ['barber', 'Barber', 350],
  ['oldClothes', 'Old-clothes dealer', 400], ['mercer', 'Mercer', 700, { economy: { trade: .2 }, goods: ['silk'] }],
  ['waterCarrier', 'Water carrier', 850], ['spiceMerchant', 'Spice merchant', 1400, { goods: ['spices'] }],
  ['hayMerchant', 'Hay merchant', 2300, { goods: ['hay'] }], ['woodseller', 'Wood seller', 2400, { goods: ['timber'] }],
  ['magicShop', 'Magic shop', 2800], ['bookseller', 'Bookseller', 6300, { economy: { learning: .4 }, goods: ['books'] }],
  ['market', 'Market square', 'market', { ...grounds, min: 500 }],
  ['marketHall', 'Market hall', 6000, { ...hall, min: 3000, economy: { trade: .2 } }],
  ['grainMarket', 'Grain market', 8000, { min: 3000, economy: { farming: .2 }, goods: ['grain'] }],
  ['cattleMarket', 'Cattle market', 10000, { min: 3000, economy: { farming: .2 }, goods: ['livestock'] }],
  ['bank', 'Bank', 20000, { min: 20000, economy: { trade: .4 } }],
]);
group('food', ['market', 'middle'], [
  ['pastrycook', 'Pastrycook', 500], ['baker', 'Baker', 800, { economy: { military: .1 }, goods: ['bread'] }],
  ['wineSeller', 'Wine seller', 900, { goods: ['wine'] }], ['poulterer', 'Chicken butcher', 1000],
  ['butcher', 'Butcher', 1200, { goods: ['meat'] }],
  ['fishmonger', 'Fishmonger', 1200, { economy: { fishing: .6 }, goods: ['fish'] }],
  ['beerSeller', 'Beer seller', 1400, { goods: ['ale'] }],
  ['mill', 'Mill', 'mill', { wards: ['farm', 'industry'], goods: ['flour'] }],
  ['windmill', 'Windmill', 'mill', { eras: later, wards: ['farm'], goods: ['flour'] }],
  ['granary', 'Granary', 3000, { size: [100, 400], goods: ['grain'], economy: { farming: .2, trade: .1 } }],
]);
group('civic', ['government', 'market'], [
  ['townHall', 'Town hall', 'one', { ...hall, min: 2000 }], ['courthouse', 'Courthouse', 'one', { ...hall, min: 2000 }],
  ['jail', 'Jail', 'one', { min: 1500 }], ['mint', 'Mint', 'capital'],
  ['palace', 'Palace', 'government', { ...hall, size: [500, 5000], storeys: [2, 5] }],
]);
group('religious', ['temple', 'middle'], [
  ['shrine', 'Shrine', 'one', { size: [8, 24], storeys: [1, 1] }],
  ['chapel', 'Chapel', 2000, { min: 100, names: { ancient: 'Sanctuary' } }],
  ['parish', 'Parish church', 'parish', { ...hall, spread: true, names: { ancient: 'Temple' } }],
  ['greatTemple', 'Great temple', 'greatTemple', { ...hall, size: [500, 2500], names: { medieval: 'Cathedral', renaissance: 'Cathedral' } }],
  ['monastery', 'Monastery', 6000, { ...hall, min: 3000, wards: ['farm', 'temple'], economy: { religion: .4 } }],
]);
group('security', ['government', 'market'], [
  ['watch', 'Watch house', 'watch', { spread: true, min: 500, names: { industrial: 'Police station' } }],
  ['watchHQ', 'Watch headquarters', 'one', { ...hall, min: 20000, names: { industrial: 'Police headquarters' } }],
]);
group('military', ['citadel', 'government'], [
  ['barracks', 'Barracks', 5000, { size: [200, 900], economy: { military: .4 } }],
  ['armoury', 'Armoury', 8000, { economy: { military: .8 }, goods: ['arms'] }],
  ['citadel', 'Citadel', 'fortress', { ...hall, size: [500, 4000], names: { medieval: 'Castle' } }],
]);
group('entertainment', ['market', 'middle', 'docks'], [
  ['tavern', 'Tavern', 400, { economy: { mining: .2, fishing: .1, military: .2, learning: .2 } }],
  ['inn', 'Inn', 2000, { economy: { trade: .4, religion: .4, learning: .1, farming: -.1 } }],
  ['bathhouse', 'Bathhouse', 1900, { size: [80, 300], economy: { mining: -.1 } }],
  ['brothel', 'Brothel', 4000, { economy: { military: .2 } }], ['gamblingDen', 'Gambling den', 4500],
  ['theatre', 'Theatre', 15000, { ...hall, min: 15000, names: { medieval: 'Playhouse' } }],
  ['stage', 'Inn-yard stage', 6000, { min: 3000, eras: historic }],
  ['amphitheatre', 'Amphitheatre', 10000, { ...grounds, min: 5000, eras: classical }],
  ['tiltingYard', 'Tilting yard', 'fortress', { ...grounds, eras: historic, min: 2000, wards: ['citadel', 'park'] }],
  ['guildhall', 'Guildhall', 3000, { ...hall, min: 2000, economy: { crafts: .3 } }],
  ['festivalGround', 'Festival ground', 'one', { ...grounds, min: 1000, wards: ['park', 'market'] }],
  ['park', 'Park', 4000, { ...grounds, wards: ['park', 'rich'] }],
  ['bowlingGreen', 'Bowling green', 10000, { min: 5000, eras: later, wards: ['park'] }],
]);
group('health', ['middle', 'temple'], [
  ['hospital', 'Hospital', 4000, { ...hall, min: 3000 }], ['almshouse', 'Almshouse', 4000, { min: 2000 }],
  ['leperHouse', 'Leper house', 15000, { min: 3000, wards: ['farm', 'cemetery'], eras: historic }],
  ['apothecary', 'Apothecary', 2000], ['physician', 'Physician', 1700],
]);
group('learning', ['temple', 'rich'], [
  ['school', 'School', 2000, { min: 2000, economy: { learning: .3 } }],
  ['grammarSchool', 'Grammar school', 5000, { min: 5000, eras: later }],
  ['university', 'University', 'university', { ...hall, names: { ancient: 'Academy' } }],
  ['library', 'Library', 10000, { ...hall, min: 3000, economy: { learning: .4 }, goods: ['books'] }],
]);
group('port', ['docks'], [
  ['fishMarket', 'Fish market', 'fishMarket', { goods: ['fish'] }],
  ['warehouse', 'Warehouse', 'warehouse', { size: [100, 500] }],
  ['customsHouse', 'Customs house', 'commercial'], ['shipyard', 'Shipyard', 'shipyard', { ...grounds }],
  ['ropewalk', 'Ropewalk', 'commercial'], ['chandlery', 'Chandlery', 'harbour'],
  ['lighthouse', 'Lighthouse', 'lighthouse', { notable: true, storeys: [3, 8] }],
  ['harbourmaster', 'Harbourmaster', 'harbour'],
]);
group('utility', ['middle', 'market'], [
  ['well', 'Well', 300, { spread: true, size: [4, 12], storeys: [1, 1] }],
  ['fountain', 'Fountain', 3000, { spread: true, size: [10, 40], storeys: [1, 1] }],
  ['cistern', 'Cistern', 4000], ['aqueduct', 'Aqueduct', 'aqueduct', { eras: classical, notable: true }],
]);
group('farm', ['farm'], [
  ['barn', 'Barn', 500, { economy: { farming: .3 }, storeys: [1, 1] }],
  ['farmhouse', 'Farmhouse', 200, { economy: { farming: .3 }, size: [40, 80], storeys: [1, 2] }],
]);
group('industry', ['industry', 'craft'], [
  ['tannery', 'Tannery', 2000, { economy: { crafts: .2 }, goods: ['leather'] }],
  ['dyeWorks', 'Dye works', 3000, { economy: { crafts: .4 }, goods: ['dyes'] }],
  ['smelter', 'Smelter', 6000, { economy: { mining: .4 }, goods: ['iron'] }],
  ['forge', 'Forge', 4000, { economy: { mining: .4 } }], ['kiln', 'Kiln', 3000, { goods: ['pottery'] }],
  ['mine', 'Mine head', 6000, { economy: { mining: .6 }, goods: ['ore'] }],
  ['quarry', 'Quarry', 8000, { economy: { mining: .4 }, goods: ['stone'] }],
  ['glassworks', 'Glassworks', 10000, { economy: { crafts: .3 }, goods: ['glass'] }],
  ['factory', 'Factory', 3000, { ...hall, eras: modern, economy: { crafts: .4 } }],
  ['millWorks', 'Mill works', 5000, { ...hall, eras: modern }],
  ['gasworks', 'Gasworks', 20000, { ...hall, eras: modern, min: 10000 }],
  ['railStation', 'Rail station', 'one', { ...hall, eras: modern, min: 3000 }],
]);

const kinds = new Map(catalog.map(k => [k.key, k]));
export const kindOf = (key: string) => kinds.get(key);
export function kindName(key: string, era: Era) {
  const kind = kindOf(key);
  return kind?.names?.[era] ?? kind?.name ?? key;
}
