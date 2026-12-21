import { generateCity, renderCity, type CityEdit, type CityParams, type Site } from '@worldstack/core';

self.onmessage = ({ data }: MessageEvent<{ seed: number; params: CityParams; site: Site; edits: CityEdit[] }>) => {
  try {
    const city = generateCity(data.seed, data.params, data.site, data.edits);
    self.postMessage({ city, layers: renderCity(city) }, { transfer: [city.ground.buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
