import { act, renderHook } from '@testing-library/react';
import { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';

import { useItemListScrollPersist } from '/@/renderer/components/item-list/helpers/use-item-list-scroll-persist';

it('keeps the offset of a scoped list apart from the pixel offset of the same page', () => {
    // The first render of a MemoryRouter counts as a POP navigation.
    const { rerender, result } = renderHook(
        ({ scope }: { scope?: string }) => useItemListScrollPersist({ enabled: true, scope }),
        {
            initialProps: {},
            wrapper: ({ children }: { children: ReactNode }) => (
                <MemoryRouter>{children}</MemoryRouter>
            ),
        },
    );
    act(() => result.current.handleOnScrollEnd(1500));

    rerender({ scope: 'detail' });
    expect(result.current.scrollOffset).toBeUndefined();
    act(() => result.current.handleOnScrollEnd(7));

    rerender({});
    expect(result.current.scrollOffset).toBe(1500);
    rerender({ scope: 'detail' });
    expect(result.current.scrollOffset).toBe(7);
});
