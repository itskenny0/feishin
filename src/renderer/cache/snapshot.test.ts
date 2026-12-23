import { expect, it, vi } from 'vitest';

import { writeSnapshot } from '/@/renderer/cache/snapshot';

const PERSIST_DEBOUNCE_MS = 500;

it('serializes an unchanged entry once, not on every persist', async () => {
    vi.useFakeTimers();
    let measured = 0;
    // toJSON runs once per stringify: one for the length, one per persist.
    const large = { items: ['kept'], toJSON: () => ((measured += 1), { items: ['kept'] }) };
    writeSnapshot(['snapshot-test', 'large'], large);
    await vi.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS);
    const afterFirst = measured;

    writeSnapshot(['snapshot-test', 'other'], { items: [] });
    await vi.advanceTimersByTimeAsync(PERSIST_DEBOUNCE_MS);

    expect(afterFirst).toBe(2);
    expect(measured).toBe(3);
    vi.useRealTimers();
});
