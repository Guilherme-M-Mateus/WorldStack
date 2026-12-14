import { describe, expect, it } from 'vitest';
import { join } from '../src/index.js';

describe('join', () => {
  it('collapses repeated slashes', () => {
    expect(join('a/', '/b', 'c')).toBe('a/b/c');
    expect(join('/home/x', '.worldstack')).toBe('/home/x/.worldstack');
  });
  it('keeps the leading double slash of a UNC path', () => {
    expect(join('//server/share', 'World', '.worldstack')).toBe('//server/share/World/.worldstack');
  });
  it('keeps a leading double slash only when the first part has one', () => {
    expect(join('/', 'x')).toBe('/x');
    expect(join('/', '/x', 'y')).toBe('/x/y');
    expect(join('', 'x')).toBe('/x');
  });
});
