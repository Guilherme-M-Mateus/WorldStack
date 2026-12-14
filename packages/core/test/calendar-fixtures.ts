import { CALENDAR_TEMPLATES } from '../src/index.js';
import type { CalendarDef, WorldDate } from '../src/index.js';

export const earth: CalendarDef = { ...CALENDAR_TEMPLATES[0]!, id: 'earth' };

/** A made-up calendar with an intercalary week, a 1-day festival, a leap month and two eras. */
export const ashfall: CalendarDef = {
  id: 'ash',
  name: 'Ashfall Reckoning',
  segments: [
    { name: 'Frostmonth', days: 30 },
    { name: 'Ashmonth', days: 31 },
    { name: 'Nameless Days', days: 5, intercalary: true },
    { name: 'Bloomtide', days: 30, leap: [{ every: 4, days: 1 }] },
    { name: 'Midsummer', days: 1, intercalary: true },
    { name: 'Harvest', days: 30 },
  ],
  weekdays: ['Moonday', 'Ashday', 'Tideday', 'Restday', 'Starday'],
  eras: [
    { name: 'Before the Sundering', abbr: 'BS', startYear: -100_000, countDown: true },
    { name: 'After the Sundering', abbr: 'AS', startYear: 1 },
  ],
  moons: [{ name: 'Pale', cycle: 30, offset: 10 }],
  epoch: 0,
};

export const longNight: CalendarDef = {
  id: 'night', name: 'Long Night', segments: [], weekdays: [], eras: [], moons: [], epoch: 100, dayLabel: 'Day',
};

export const date = (day: number, precision: WorldDate['precision'] = 'day', circa = false): WorldDate => ({ day, precision, circa });

