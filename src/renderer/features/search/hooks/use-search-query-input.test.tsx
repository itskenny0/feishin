import { act, renderHook } from '@testing-library/react';
import { ChangeEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setSearchParams = vi.fn();
vi.mock('react-router', () => ({
    useSearchParams: () => [new URLSearchParams(), setSearchParams],
}));

import { useSearchQueryInput } from '/@/renderer/features/search/hooks/use-search-query-input';

const type = (value: string) => ({ target: { value } }) as ChangeEvent<HTMLInputElement>;

beforeEach(() => {
    vi.useFakeTimers();
    setSearchParams.mockReset();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('useSearchQueryInput', () => {
    it('writes the latest value once typing pauses', () => {
        const { result } = renderHook(() => useSearchQueryInput('nav'));
        act(() => {
            result.current(type('b'));
            result.current(type('be'));
            vi.advanceTimersByTime(200);
        });
        expect(setSearchParams).toHaveBeenCalledTimes(1);
        expect(setSearchParams.mock.calls[0][0]).toEqual({ query: 'be' });
    });

    it('writes nothing after the page is left', () => {
        const { result, unmount } = renderHook(() => useSearchQueryInput('nav'));
        act(() => result.current(type('b')));
        unmount();
        act(() => {
            vi.advanceTimersByTime(500);
        });
        expect(setSearchParams).not.toHaveBeenCalled();
    });
});
