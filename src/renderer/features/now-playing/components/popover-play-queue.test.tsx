import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PopoverPlayQueue } from '/@/renderer/features/now-playing/components/popover-play-queue';

// Stands in for the queue's menus and modals: React children of the popover,
// but portalled to <body>.
vi.mock('/@/renderer/features/now-playing/components/play-queue', () => ({
    PlayQueue: () => createPortal(<input aria-label="in-dialog" />, document.body),
}));
vi.mock('/@/renderer/features/now-playing/components/play-queue-list-controls', () => ({
    PlayQueueListControls: () => <input aria-label="in-queue" />,
}));

const renderOpen = () => {
    const root = document.body.appendChild(document.createElement('div'));
    root.id = 'root';
    const onClose = vi.fn();
    render(
        <MantineProvider>
            <MemoryRouter>
                <PopoverPlayQueue onClose={onClose} opened />
            </MemoryRouter>
        </MantineProvider>,
        { container: root },
    );
    onClose.mockClear();
    return { onClose, root };
};

afterEach(() => {
    cleanup();
    document.getElementById('root')?.remove();
});

describe('PopoverPlayQueue dismissal', () => {
    it('closes on a press or Escape in the app, and on Escape inside the queue', () => {
        const { onClose, root } = renderOpen();

        fireEvent.pointerDown(root);
        fireEvent.keyDown(document.body, { key: 'Escape' });
        fireEvent.keyDown(screen.getByLabelText('in-queue'), { key: 'Escape' });

        expect(onClose).toHaveBeenCalledTimes(3);
    });

    it('stays open for its portalled dialogs and for presses inside itself', () => {
        const { onClose } = renderOpen();

        fireEvent.pointerDown(screen.getByLabelText('in-dialog'));
        fireEvent.keyDown(screen.getByLabelText('in-dialog'), { key: 'Escape' });
        fireEvent.pointerDown(screen.getByLabelText('in-queue'));
        fireEvent.pointerDown(screen.getByRole('button'));

        expect(onClose).not.toHaveBeenCalled();
    });
});
