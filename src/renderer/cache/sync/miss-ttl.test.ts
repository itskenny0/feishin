import { describe, expect, it } from 'vitest';

import { missTtlMs } from './miss-ttl';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('missTtlMs', () => {
    it('re-checks a first 404 soon and backs off with every further one', () => {
        expect(missTtlMs(undefined)).toBe(30 * 60 * 1000);
        expect(missTtlMs(1)).toBe(30 * 60 * 1000);
        expect(missTtlMs(2)).toBe(7 * DAY_MS);
        expect(missTtlMs(3)).toBe(14 * DAY_MS);
        expect(missTtlMs(4)).toBe(28 * DAY_MS);
        expect(missTtlMs(5)).toBe(30 * DAY_MS);
        expect(missTtlMs(500)).toBe(30 * DAY_MS);
    });
});
