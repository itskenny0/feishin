import { act, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlayerStatus } from '/@/shared/types/types';

type SlotProps = { id: string; onError: (event: { target: EventTarget }) => void };
const mocks = vi.hoisted(() => ({
    elements: {} as Record<string, HTMLAudioElement>,
    props: {} as Record<string, SlotProps>,
}));

vi.mock('react-player', async () => {
    const { useImperativeHandle } = await import('react');
    const FakeReactPlayer = ({ ref, ...props }: SlotProps & { ref: React.Ref<unknown> }) => {
        mocks.elements[props.id] ??= new Audio();
        mocks.props[props.id] = props;
        useImperativeHandle(ref, () => ({
            getInternalPlayer: () => mocks.elements[props.id],
        }));
        return null;
    };
    return { default: FakeReactPlayer };
});

import { WebPlayerEngine } from '/@/renderer/features/player/audio-player/engine/web-player-engine';

const noop = () => {};
const engine = (src1: string) => (
    <WebPlayerEngine
        isMuted={false}
        isTransitioning={false}
        loopPlayer1={false}
        loopPlayer2={false}
        onEndedPlayer1={noop}
        onEndedPlayer2={noop}
        onErrorPause={noop}
        onProgressPlayer1={noop}
        onProgressPlayer2={noop}
        onStartedPlayer1={noop}
        onStartedPlayer2={noop}
        playerNum={1}
        playerRef={createRef()}
        playerStatus={PlayerStatus.PLAYING}
        preservesPitch
        src1={src1}
        src2={undefined}
        volume={50}
    />
);

describe('WebPlayerEngine network retry', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('MediaError', { MEDIA_ERR_NETWORK: 2 });
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('resumes the failed song at its position but starts the next one at 0', async () => {
        const { rerender } = render(engine('/a.mp3'));
        await act(() => vi.dynamicImportSettled());

        // An element without metadata: load() rewinds it, a position set after that sticks.
        const audio = mocks.elements['web-player-1'];
        let currentTime = 60;
        Object.defineProperties(audio, {
            currentTime: { get: () => currentTime, set: (value) => (currentTime = value) },
            error: { value: { code: 2 } },
            load: { value: vi.fn(() => (currentTime = 0)) },
            pause: { value: noop },
            play: { value: () => Promise.reject(new Error('still offline')) },
        });

        mocks.props['web-player-1'].onError({ target: audio });
        await act(() => vi.advanceTimersByTimeAsync(2000));
        expect(audio.load).toHaveBeenCalledOnce();
        expect(audio.currentTime).toBe(60);

        rerender(engine('/b.mp3'));
        expect(audio.currentTime).toBe(0);
    });
});
