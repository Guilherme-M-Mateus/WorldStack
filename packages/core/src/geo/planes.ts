// Ready-made planes of existence: a starting point the GM (or the assistant) then edits freely.
import type { Shape } from '../terrain.js';
import type { Template } from './heightmap.js';
import { biomeId, biomes, defaultPlane, type Climate, type Plane } from './types.js';

/** Generation hints are applied only when making a new world. */
export type PlanePreset = { plane: Plane; climate: Climate; template?: Template; sea?: number; shape?: Shape };

const mix = (a: string, b: string, t: number) =>
  '#' + [1, 3, 5].map((k) => Math.round(parseInt(a.slice(k, k + 2), 16) * (1 - t) + parseInt(b.slice(k, k + 2), 16) * t).toString(16).padStart(2, '0')).join('');
const tint = (to: string, t: number) => biomes.map((b, biome) => ({ biome, color: mix(b.color, to, t) }));
const forests = ['Boreal forest', 'Temperate coniferous forest', 'Temperate deciduous forest', 'Temperate rainforest', 'Tropical dry forest', 'Tropical rainforest', 'Cloud forest'].map(biomeId);
const dry = ['Hot desert', 'Cold desert', 'Dunes', 'Steppe', 'Salt flat'].map(biomeId);

export const planePresets: PlanePreset[] = [
  { plane: defaultPlane, climate: { temperature: 0, humidity: 0 } },
  {
    plane: {
      ...defaultPlane, name: 'Feywild', sea: 'Glimmering sea', seaColor: '#8fd3c7', lake: 'Moonwell', lakeColor: '#a8e6da', riverColor: '#3fb0c9',
      seasons: 40, rivers: 150, landmarks: 250,
      looks: [
        { biome: biomeId('Temperate deciduous forest'), name: 'Faerie wood', color: '#4f9e3a' },
        { biome: biomeId('Grassland'), name: 'Bloom meadow', color: '#a6d061' },
        { biome: biomeId('Temperate rainforest'), name: 'Eldergrove', color: '#2f7a52' },
        { biome: biomeId('Boreal forest'), name: 'Twilight pines', color: '#3e6b6a' },
        { biome: biomeId('Steppe'), name: 'Thistle downs', color: '#c3b57a' },
      ],
      custom: [{
        name: 'Mushroom grove', color: '#8e6aa8', texture: 'forest', density: 1.6,
        icons: [['d-giantTree', 0.4], ['k-treeRound', 2], ['d-reeds', 1]],
        temp: [6, 30], rain: [1400, 20000], height: [100, 1800], replaces: forests,
      }],
    },
    climate: { temperature: 4, humidity: 30 },
  },
  {
    plane: {
      ...defaultPlane, name: 'Shadowfell', sea: 'Grey sea', seaColor: '#60676a', lake: 'Still water', lakeColor: '#727a7c', riverColor: '#45575e',
      seasons: 30, rivers: 70, landmarks: 150, looks: tint('#5f5f5f', 0.6),
      custom: [
        { name: 'Gloomwood', color: '#3b423c', texture: 'forest', density: 1.8, icons: [['d-treeDead', 4], ['k-pineThin', 1]], replaces: forests },
        { name: 'Bone fields', color: '#8b8579', texture: 'dry', density: 0.25, icons: [['k-skull', 1], ['k-stones', 1], ['d-treeDead', 1]], replaces: dry },
      ],
    },
    climate: { temperature: -6, humidity: -10 },
  },
  {
    plane: {
      ...defaultPlane, name: 'Plane of Fire', sea: 'Magma sea', seaColor: '#c2461f', lake: 'Lava lake', lakeColor: '#e3662a', riverColor: '#ff7a2f',
      seasons: 20, rivers: 30, landmarks: 200,
      custom: [
        { name: 'Ash waste', color: '#5d5552', texture: 'dry', density: 0.3, icons: [['k-rocksB', 2], ['d-treeDead', 1]] },
        { name: 'Cinder dunes', color: '#7a4a37', texture: 'dunes', density: 0.3, icons: [['d-dunes', 1]], rain: [0, 150] },
        { name: 'Obsidian peaks', color: '#2f2a2c', texture: 'rock', density: 0.4, icons: [['k-volcano', 0.3], ['k-rocksA', 1]], height: [1500, 9000] },
      ],
    },
    climate: { temperature: 40, humidity: -60 },
    template: 'Pangea', sea: 35, shape: { peaks: 160, rough: 40, erosion: 50 },
  },
  {
    plane: {
      ...defaultPlane, name: 'Astral plane', sea: 'Silver void', seaColor: '#1e1c36', lake: 'Starpool', lakeColor: '#3b3b70', riverColor: '#a3abff',
      seasons: 0, rivers: 40, landmarks: 150, looks: tint('#b9b4e6', 0.55),
      custom: [
        { name: 'Drifting stone', color: '#8f8aab', texture: 'rock', density: 0.3, icons: [['k-stones', 2], ['k-rocksB', 1]], rain: [0, 600] },
        { name: 'Crystal spires', color: '#c4c0f0', texture: 'snow', density: 0.5, icons: [['k-peaks', 1], ['k-stones', 1]], height: [1200, 9000] },
      ],
    },
    climate: { temperature: -10, humidity: -40 },
    template: 'Shattered', sea: 70,
  },
];
