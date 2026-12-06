import { describe, expect, it } from 'vitest';
import { CORE_VERSION, FIXED_DT, coreInfo } from '../src/index.js';

describe('@reefrunner/core scaffold', () => {
  it('exposes a stable package surface', () => {
    const info = coreInfo();
    expect(info.name).toBe('@reefrunner/core');
    expect(info.version).toBe(CORE_VERSION);
    expect(info.fixedDt).toBe(FIXED_DT);
  });

  it('is deterministic: repeated calls return equal values', () => {
    expect(coreInfo()).toEqual(coreInfo());
  });
});