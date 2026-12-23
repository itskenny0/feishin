import { useEffect, useRef, useState } from 'react';

export interface CrossfadeImageInputs {
    currentExplicit?: boolean;
    /** Resolved display URL for the current song — undefined while the async resolver runs. */
    currentImageUrl: string | undefined;
    nextExplicit?: boolean;
    nextImageUrl: string | undefined;
    /** Identity of the upcoming song, compared with `songKey` when the song changes. */
    nextSongKey: string | undefined;
    /** Suspend all slot updates (radio playback renders its own art). */
    paused?: boolean;
    songKey: string | undefined;
}

export interface CrossfadeImageSlots {
    bottomExplicit: boolean;
    bottomImage: string | undefined;
    current: 0 | 1;
    topExplicit: boolean;
    topImage: string | undefined;
}

/** How long a song change keeps the outgoing cover while the new one still loads. */
const COVER_HOLD_MS = 300;

/**
 * Two-slot crossfade state for the fullscreen players' album art.
 *
 * The slots deliberately do NOT track the live image URLs — a song change
 * flips which slot is active so the outgoing cover can fade while the new
 * one fades in. The catch (device bug, 2026-06-10): `useCachedItemImageUrl`
 * resolves asynchronously (Dexie lookup, degraded fallback, network fetch),
 * so the URL captured at flip/mount time is usually `undefined` and the real
 * one lands a moment later WITHOUT a song change. The previous inline
 * implementations only wrote slots on song change, leaving the fullscreen
 * cover a placeholder forever while the mini-player (which renders the live
 * URL directly) showed it fine. This hook additionally adopts same-song URL
 * changes — late resolution and degraded→upgraded swaps — into the active
 * slot, and ignores truthy→undefined transitions so an in-flight re-resolve
 * never blanks a painted cover. The inactive slot follows the upcoming song
 * exactly, including to undefined, because nothing renders it until the flip.
 */
export const useCrossfadeImageSlots = ({
    currentExplicit = false,
    currentImageUrl,
    nextExplicit = false,
    nextImageUrl,
    nextSongKey,
    paused = false,
    songKey,
}: CrossfadeImageInputs): CrossfadeImageSlots => {
    const [imageState, setImageState] = useState<CrossfadeImageSlots>({
        bottomExplicit: nextExplicit,
        bottomImage: nextImageUrl,
        current: 0,
        topExplicit: currentExplicit,
        topImage: currentImageUrl,
    });

    const previousSongRef = useRef<string | undefined>(songKey);
    // Song whose cover the inactive slot currently holds.
    const seededSongRef = useRef<string | undefined>(nextSongKey);
    // Latest slots, also when a flip has been set but not rendered yet.
    const imageStateRef = useRef(imageState);

    // The URL resolvers re-resolve in an effect, so on a song change both URLs
    // are one render behind and `currentImageUrl` still holds the OUTGOING
    // cover. This key lags the same way: once it matches, the URLs are fresh.
    const [settledSongKey, setSettledSongKey] = useState(songKey);
    useEffect(() => setSettledSongKey(songKey), [songKey]);

    useEffect(() => {
        if (paused || settledSongKey !== songKey) {
            return undefined;
        }

        const state = imageStateRef.current;
        const isSongChange = songKey !== previousSongRef.current;
        const isTop = isSongChange ? state.current === 1 : state.current === 0;
        const slotImage = isTop ? state.topImage : state.bottomImage;

        // While the current cover is still loading, show the one seeded for this
        // song. The slot of a jump holds another song's cover, so show nothing.
        const canUseSlotImage = !isSongChange || seededSongRef.current === songKey;
        const activeImage = currentImageUrl ?? (canUseSlotImage ? slotImage : undefined);

        const next: CrossfadeImageSlots = {
            bottomExplicit: isTop ? nextExplicit : currentExplicit,
            bottomImage: isTop ? nextImageUrl : activeImage,
            current: isTop ? 0 : 1,
            topExplicit: isTop ? currentExplicit : nextExplicit,
            topImage: isTop ? activeImage : nextImageUrl,
        };
        const apply = () => {
            previousSongRef.current = songKey;
            seededSongRef.current = nextSongKey;
            const isUnchanged = (Object.keys(next) as (keyof CrossfadeImageSlots)[]).every(
                (key) => next[key] === state[key],
            );
            if (!isUnchanged) {
                imageStateRef.current = next;
                setImageState(next);
            }
        };

        // A cover that is cached but not in memory takes a moment to load. Wait
        // for it instead of flashing the placeholder; its arrival re-runs this.
        if (isSongChange && !activeImage) {
            const timer = setTimeout(apply, COVER_HOLD_MS);
            return () => clearTimeout(timer);
        }

        apply();
        return undefined;
    }, [
        currentExplicit,
        currentImageUrl,
        nextExplicit,
        nextImageUrl,
        nextSongKey,
        paused,
        settledSongKey,
        songKey,
    ]);

    return imageState;
};
