import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('/@/shared/components/toast/toast', () => ({ toast: { error: vi.fn() } }));

import { useAckedAction } from './use-acked-action';

describe('useAckedAction', () => {
    it('ignores the ack of an action whose sheet was dismissed', async () => {
        let ack = () => {};
        const promise = new Promise<void>((resolve) => (ack = resolve));
        const onSuccess = vi.fn();
        const { result } = renderHook(() => useAckedAction());

        act(() => result.current.run('now', promise, onSuccess));
        expect(result.current.pendingKey).toBe('now');

        // The next item's sheet must start out enabled, and stay open.
        act(() => result.current.reset());
        expect(result.current.pendingKey).toBeNull();
        await act(async () => ack());
        expect(onSuccess).not.toHaveBeenCalled();
    });
});
