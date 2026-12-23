import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('is-electron', () => ({ default: () => true }));
vi.mock('/@/renderer/store/settings.store', () => ({ usePlaybackType: () => 'local' }));
vi.mock('/@/shared/components/toast/toast', () => ({ toast: { error: vi.fn() } }));
const setWebAudio = vi.hoisted(() => vi.fn());
vi.mock('/@/renderer/features/player/hooks/use-webaudio', () => ({
    useWebAudio: () => ({ setWebAudio, webAudio: undefined }),
}));

import { useVisualizerSystemAudio } from './use-visualizer-system-audio';

const track = { stop: vi.fn() };
const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
let grant: () => void;

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
        'AudioContext',
        class {
            state = 'running';
            close = async () => {};
            createMediaStreamSource = () => ({ disconnect: () => {} });
            resume = async () => {};
        },
    );
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getDisplayMedia: () => new Promise((r) => (grant = () => r(stream))) },
    });
});

const start = () =>
    renderHook(
        ({ shouldAttemptConnection }) => useVisualizerSystemAudio({ shouldAttemptConnection }),
        { initialProps: { shouldAttemptConnection: true } },
    );

describe('useVisualizerSystemAudio', () => {
    it('stops the capture when it unmounts', async () => {
        const { unmount } = start();
        await act(async () => grant());
        expect(track.stop).not.toHaveBeenCalled();
        unmount();
        expect(track.stop).toHaveBeenCalled();
    });

    it('stops a capture granted after the visualizer was closed', async () => {
        const { rerender } = start();
        rerender({ shouldAttemptConnection: false });
        await act(async () => grant());
        expect(track.stop).toHaveBeenCalled();
        expect(setWebAudio).not.toHaveBeenCalled();
    });
});
