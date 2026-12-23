import { act, renderHook } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    CrossfadeImageInputs,
    useCrossfadeImageSlots,
} from '/@/renderer/features/player/hooks/use-crossfade-image-slots';

type RenderInputs = Omit<CrossfadeImageInputs, 'nextSongKey'>;

const render = (initial: RenderInputs) =>
    renderHook(
        (props: RenderInputs) => useCrossfadeImageSlots({ nextSongKey: undefined, ...props }),
        {
            initialProps: initial,
        },
    );

describe('useCrossfadeImageSlots', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('seeds the top slot from the current image and starts on slot 0', () => {
        const { result } = render({
            currentImageUrl: 'blob:current',
            nextImageUrl: 'blob:next',
            songKey: 'song-1',
        });

        expect(result.current.current).toBe(0);
        expect(result.current.topImage).toBe('blob:current');
        expect(result.current.bottomImage).toBe('blob:next');
    });

    // The fullscreen-player bug (device, 2026-06-10): the cover URL resolves
    // asynchronously (Dexie lookup / network fetch), so mounting on an
    // already-playing song captures `undefined` and the old song-change-only
    // effect never adopted the late URL — placeholder forever while the
    // cache layer dutifully fetched bytes nobody displayed.
    it('adopts a late-resolving current image into the active slot (same song)', () => {
        const { rerender, result } = render({
            currentImageUrl: undefined,
            nextImageUrl: undefined,
            songKey: 'song-1',
        });

        expect(result.current.topImage).toBeUndefined();

        rerender({
            currentImageUrl: 'blob:resolved',
            nextImageUrl: undefined,
            songKey: 'song-1',
        });

        expect(result.current.current).toBe(0);
        expect(result.current.topImage).toBe('blob:resolved');
    });

    it('adopts a degraded→upgraded URL swap for the same song', () => {
        const { rerender, result } = render({
            currentImageUrl: 'blob:degraded-table',
            nextImageUrl: undefined,
            songKey: 'song-1',
        });

        rerender({
            currentImageUrl: 'blob:fullscreen-upgrade',
            nextImageUrl: undefined,
            songKey: 'song-1',
        });

        expect(result.current.topImage).toBe('blob:fullscreen-upgrade');
    });

    it('keeps the last painted image when the URL transiently resolves to undefined', () => {
        const { rerender, result } = render({
            currentImageUrl: 'blob:painted',
            nextImageUrl: undefined,
            songKey: 'song-1',
        });

        rerender({
            currentImageUrl: undefined,
            nextImageUrl: undefined,
            songKey: 'song-1',
        });

        expect(result.current.topImage).toBe('blob:painted');
    });

    it('flips slots on song change and shows the new current image', () => {
        const { rerender, result } = render({
            currentImageUrl: 'blob:song1',
            nextImageUrl: 'blob:song2',
            songKey: 'song-1',
        });

        rerender({
            currentImageUrl: 'blob:song2',
            nextImageUrl: 'blob:song3',
            songKey: 'song-2',
        });

        expect(result.current.current).toBe(1);
        expect(result.current.bottomImage).toBe('blob:song2');
        // Inactive slot pre-seeds the upcoming track for the next flip.
        expect(result.current.topImage).toBe('blob:song3');
    });

    // `useCachedItemImageUrl` re-resolves in an effect, so both URLs are one
    // render behind on a song change. These run the hook behind a resolver with
    // that same lag.
    describe('with URLs that lag one render', () => {
        interface Track {
            cover?: string;
            explicit?: boolean;
            key: string;
        }

        const useLaggingUrl = (url: string | undefined) => {
            const [resolved, setResolved] = useState(url);
            useEffect(() => setResolved(url), [url]);
            return resolved;
        };

        const renderQueue = (current: Track, next?: Track) => {
            const frames: Array<string | undefined> = [];
            const hook = renderHook(
                ({ current, next }: { current: Track; next?: Track }) => {
                    const currentImageUrl = useLaggingUrl(current.cover);
                    const nextImageUrl = useLaggingUrl(next?.cover);
                    const slots = useCrossfadeImageSlots({
                        currentExplicit: current.explicit,
                        currentImageUrl,
                        nextExplicit: next?.explicit,
                        nextImageUrl,
                        nextSongKey: next?.key,
                        songKey: current.key,
                    });
                    const active =
                        slots.current === 0
                            ? { explicit: slots.topExplicit, image: slots.topImage }
                            : { explicit: slots.bottomExplicit, image: slots.bottomImage };
                    const suffix = active.explicit ? ' explicit' : '';
                    frames.push(`${slots.current}:${active.image}${suffix}`);
                    return active;
                },
                { initialProps: { current, next } },
            );
            return {
                frames,
                play: (current: Track, next?: Track) => {
                    frames.length = 0;
                    hook.rerender({ current, next });
                },
                result: hook.result,
            };
        };

        const a = { cover: 'blob:A', key: 'a' };
        const b = { cover: 'blob:B', key: 'b' };
        const c = { cover: 'blob:C', key: 'c' };
        const d = { cover: 'blob:D', key: 'd' };
        const noArt = { cover: undefined, key: 'no-art' };

        it('flips straight to the seeded cover on every advance', () => {
            const { frames, play } = renderQueue(a, b);

            play(b, c);
            expect(new Set(frames)).toEqual(new Set(['0:blob:A', '1:blob:B']));

            // The second advance used to flip in the outgoing cover first.
            play(c, d);
            expect(new Set(frames)).toEqual(new Set(['0:blob:C', '1:blob:B']));
        });

        it('shows no cover for a song without one, not the previous cover', () => {
            const { play, result } = renderQueue(a, b);
            play(b, noArt);
            play(noArt, c);
            act(() => void vi.advanceTimersByTime(300));
            expect(result.current.image).toBeUndefined();
        });

        it('shows the cover of a song that was not the seeded next', () => {
            const { frames, play } = renderQueue(b, c);
            play(a, b);
            // Straight from the outgoing cover: no frame without a cover, and
            // none with the seeded cover of `c`.
            expect(new Set(frames)).toEqual(new Set(['0:blob:B', '1:blob:A']));
        });

        it('keeps the explicit flag of the outgoing cover until the flip', () => {
            const { frames, play } = renderQueue({ ...a, explicit: true }, b);
            play(b, c);
            expect(new Set(frames)).toEqual(new Set(['0:blob:A explicit', '1:blob:B']));
        });

        it('takes the explicit flag from the song itself on a jump', () => {
            const { play, result } = renderQueue(a, b);
            play({ ...d, explicit: true });
            expect(result.current).toEqual({ explicit: true, image: 'blob:D' });
        });

        it('keeps the cover on a jump within one album', () => {
            const { play, result } = renderQueue(a, noArt);
            play({ ...a, key: 'a-track-5' }, b);
            expect(result.current.image).toBe('blob:A');
        });
    });

    describe('when the new cover is still loading', () => {
        const skipToUnresolved = () => {
            const hook = render({
                currentImageUrl: 'blob:song1',
                nextImageUrl: undefined,
                songKey: 'song-1',
            });
            hook.rerender({
                currentImageUrl: undefined,
                nextImageUrl: undefined,
                songKey: 'song-2',
            });
            return hook;
        };
        const resolved = {
            currentImageUrl: 'blob:song2-late',
            nextImageUrl: undefined,
            songKey: 'song-2',
        };

        it('holds the outgoing cover and flips when the new one arrives', () => {
            const { rerender, result } = skipToUnresolved();
            act(() => void vi.advanceTimersByTime(100));
            expect(result.current).toMatchObject({ current: 0, topImage: 'blob:song1' });

            rerender(resolved);
            expect(result.current).toMatchObject({ bottomImage: 'blob:song2-late', current: 1 });
        });

        it('flips to no cover after the hold and adopts a later URL', () => {
            const { rerender, result } = skipToUnresolved();
            act(() => void vi.advanceTimersByTime(300));
            expect(result.current).toMatchObject({ bottomImage: undefined, current: 1 });

            rerender(resolved);
            expect(result.current).toMatchObject({ bottomImage: 'blob:song2-late', current: 1 });
        });
    });

    it('tracks explicit flags through flips', () => {
        const { rerender, result } = render({
            currentExplicit: true,
            currentImageUrl: 'blob:song1',
            nextExplicit: false,
            nextImageUrl: 'blob:song2',
            songKey: 'song-1',
        });

        expect(result.current.topExplicit).toBe(true);

        rerender({
            currentExplicit: false,
            currentImageUrl: 'blob:song2',
            nextExplicit: true,
            nextImageUrl: 'blob:song3',
            songKey: 'song-2',
        });

        expect(result.current.bottomExplicit).toBe(false);
        expect(result.current.topExplicit).toBe(true);
    });

    it('does nothing while paused (radio playback)', () => {
        const { rerender, result } = render({
            currentImageUrl: 'blob:song1',
            nextImageUrl: undefined,
            paused: true,
            songKey: 'song-1',
        });

        rerender({
            currentImageUrl: 'blob:radio-art',
            nextImageUrl: undefined,
            paused: true,
            songKey: 'radio-station',
        });

        expect(result.current.current).toBe(0);
        expect(result.current.topImage).toBe('blob:song1');
    });
});
