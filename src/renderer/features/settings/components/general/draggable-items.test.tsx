import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DraggableItems } from '/@/renderer/features/settings/components/general/draggable-items';

describe('DraggableItems move arrows', () => {
    afterEach(cleanup);

    it('moves past pinned rows in one tap', () => {
        const setItems = vi.fn();
        render(
            <MantineProvider>
                <DraggableItems
                    description="description"
                    itemLabels={[
                        ['a', 'a'],
                        ['pinned', 'pinned'],
                        ['b', 'b'],
                    ]}
                    items={[
                        { disabled: false, id: 'a' },
                        { disabled: false, id: 'pinned' },
                        { disabled: false, id: 'b' },
                    ]}
                    nonReorderableItemIds={['pinned']}
                    setItems={setItems}
                    title="title"
                />
            </MantineProvider>,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
        const up = screen.getAllByRole('button', { name: 'Move up' });
        fireEvent.click(up[up.length - 1]);
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));

        expect(setItems.mock.calls[0][0].map((i: { id: string }) => i.id)).toEqual([
            'b',
            'a',
            'pinned',
        ]);
    });
});
