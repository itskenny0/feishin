import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);

vi.mock('@mantine/modals', () => ({
    closeAllModals: () => calls.push('close'),
    openConfirmModal: vi.fn(),
}));
vi.mock('/@/renderer/cache', () => ({ useOfflineTargetStatus: vi.fn() }));
vi.mock('/@/renderer/features/context-menu/hooks/use-offline-download', () => ({}));
vi.mock('/@/renderer/features/player/context/player-context', () => ({
    useIsPlayerFetching: () => false,
    usePlayer: () => ({ addToQueueByListQuery: () => calls.push('play') }),
}));
vi.mock('/@/renderer/features/shared/components/play-button', () => ({
    DefaultPlayButton: ({ onClick }: any) => <button onClick={onClick}>open</button>,
}));
vi.mock('/@/renderer/features/shared/components/play-button-group', () => ({
    PlayButtonGroupPopover: ({ onPlay }: any) => (
        <button onClick={() => onPlay('now')}>play</button>
    ),
}));
vi.mock('/@/renderer/store', () => ({ useCurrentServerId: () => 's' }));

import { LibraryHeaderBar } from './library-header-bar';

import { LibraryItem } from '/@/shared/types/domain-types';

it('does not close the confirmation that playing a list opens', () => {
    render(<LibraryHeaderBar.PlayButton itemType={LibraryItem.SONG} listQuery={{}} />);
    fireEvent.click(screen.getByText('open'));
    fireEvent.click(screen.getByText('play'));
    expect(calls).toEqual(['close', 'play']);
});
