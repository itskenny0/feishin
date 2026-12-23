import clsx from 'clsx';
import { AnimatePresence, motion, Variants } from 'motion/react';
import { CSSProperties, memo, ReactNode, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router';

import styles from './full-screen-player.module.css';

import { useCachedItemImageUrl } from '/@/renderer/components/item-image/item-image';
import {
    useActiveNextItem,
    useActiveNowPlayingItem,
} from '/@/renderer/features/jellyfin-remote-target/hooks/use-active-player-source';
import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';
import { FullScreenPlayerImage } from '/@/renderer/features/player/components/full-screen-player-image';
import {
    FullScreenPlayerControls,
    FullScreenPlayerQueue,
} from '/@/renderer/features/player/components/full-screen-player-queue';
import { SharedFullscreenPlayerSettings } from '/@/renderer/features/player/components/shared-full-screen-player-settings';
import { useCrossfadeImageSlots } from '/@/renderer/features/player/hooks/use-crossfade-image-slots';
import {
    useIsRadioActive,
    useRadioPlayer,
} from '/@/renderer/features/radio/hooks/use-radio-player';
import { useFastAverageColor } from '/@/renderer/hooks';
import {
    useFullScreenPlayerActiveTab,
    useFullScreenPlayerDynamicBackground,
    useFullScreenPlayerDynamicImageBlur,
    useFullScreenPlayerDynamicIsImage,
    useFullScreenPlayerOpacity,
    useFullScreenPlayerStoreActions,
    usePlayerData,
} from '/@/renderer/store';
import { Group } from '/@/shared/components/group/group';
import { LibraryItem, QueueSong } from '/@/shared/types/domain-types';
import { songCoverId } from '/@/shared/utils/song-cover-id';

const mainBackground = 'var(--theme-colors-background)';

const backgroundImageVariants: Variants = {
    closed: {
        opacity: 0,
        transition: {
            duration: 0.8,
            ease: 'linear',
        },
    },
    initial: {
        opacity: 0,
    },
    open: (custom) => {
        const { isOpen } = custom;
        return {
            opacity: isOpen ? 1 : 0,
            transition: {
                duration: 0.4,
                ease: 'linear',
            },
        };
    },
};

interface BackgroundImageProps {
    dynamicBackground: boolean | undefined;
    dynamicIsImage: boolean | undefined;
}

const BackgroundImage = memo(({ dynamicBackground, dynamicIsImage }: BackgroundImageProps) => {
    // Follow the active source like the cover does, so the backdrop matches the
    // track on screen while controlling a remote device.
    const currentSong = useActiveNowPlayingItem() as null | QueueSong;
    const isRemote = useRemoteTargetStore((s) => s.targetDeviceId !== null);
    const remoteNextSong = useActiveNextItem() as null | QueueSong;
    const { nextSong: localNextSong } = usePlayerData();
    const nextSong = isRemote ? remoteNextSong : localNextSong;

    // Cache-first, keyed on songCoverId: the album cover the sweep caches,
    // unless the track's own art is distinct (then its own swept cover).
    const currentImageUrl = useCachedItemImageUrl({
        id: songCoverId(currentSong),
        imageUrl: currentSong?.imageUrl,
        itemType: LibraryItem.SONG,
        type: 'itemCard',
    });

    const nextImageUrl = useCachedItemImageUrl({
        id: songCoverId(nextSong),
        imageUrl: nextSong?.imageUrl,
        itemType: LibraryItem.SONG,
        type: 'itemCard',
    });

    const imageState = useCrossfadeImageSlots({
        currentImageUrl,
        nextImageUrl,
        // Mirrored remote songs have no _uniqueId.
        nextSongKey: nextSong?._uniqueId ?? nextSong?.id,
        songKey: currentSong?._uniqueId ?? currentSong?.id,
    });

    if (!dynamicBackground || !dynamicIsImage) {
        return null;
    }

    // The AnimatePresence keys are SLOT-stable, not song-derived, so a track
    // change on the render before the crossfade flips can't spawn a spurious
    // backdrop transition (and can't desync from imageState).
    return (
        <AnimatePresence initial={false} mode="sync">
            {imageState.current === 0 && imageState.topImage && (
                <motion.div
                    animate="open"
                    className={styles.backgroundImage}
                    custom={{ isOpen: imageState.current === 0 }}
                    exit="closed"
                    initial="closed"
                    key="bg-top"
                    style={{ backgroundImage: `url("${imageState.topImage}")` }}
                    variants={backgroundImageVariants}
                />
            )}

            {imageState.current === 1 && imageState.bottomImage && (
                <motion.div
                    animate="open"
                    className={styles.backgroundImage}
                    custom={{ isOpen: imageState.current === 1 }}
                    exit="closed"
                    initial="closed"
                    key="bg-bottom"
                    style={{ backgroundImage: `url("${imageState.bottomImage}")` }}
                    variants={backgroundImageVariants}
                />
            )}
        </AnimatePresence>
    );
});

BackgroundImage.displayName = 'BackgroundImage';

interface BackgroundImageOverlayProps {
    dynamicBackground: boolean | undefined;
    dynamicImageBlur: number | undefined;
    dynamicIsImage: boolean | undefined;
}

const BackgroundImageOverlay = memo(
    ({ dynamicBackground, dynamicImageBlur, dynamicIsImage }: BackgroundImageOverlayProps) => {
        if (!dynamicBackground) {
            return null;
        }

        return (
            <div
                className={clsx(styles.backgroundImageOverlay, {
                    [styles.backgroundImageOverlayBlurred]: dynamicIsImage && dynamicImageBlur,
                })}
                style={
                    {
                        '--image-blur': `${dynamicImageBlur ?? 0}rem`,
                    } as CSSProperties
                }
            />
        );
    },
);

BackgroundImageOverlay.displayName = 'BackgroundImageOverlay';

interface BackgroundOverlayProps {
    dynamicBackground: boolean | undefined;
    opacity: number;
}

const BackgroundOverlay = memo(({ dynamicBackground, opacity }: BackgroundOverlayProps) => {
    if (!dynamicBackground) {
        return null;
    }

    // Opacity is divided by 120 instead of 100, to prevent a complete black background at maximum opacity
    const alpha = Math.min(1, Math.max(0, opacity / 120));

    return (
        <div
            className={styles.backgroundOverlay}
            style={{ backgroundColor: `rgba(0, 0, 0, ${alpha})` }}
        />
    );
});

BackgroundOverlay.displayName = 'BackgroundOverlay';

const containerVariants: Variants = {
    closed: {
        transition: {
            duration: 0.5,
            ease: 'easeOut',
        },
        y: '100%',
    },
    open: (custom) => {
        const { background, dynamicBackground } = custom;
        return {
            backgroundColor: dynamicBackground ? background : mainBackground,
            transition: {
                delay: 0.1,
                duration: 0.5,
                ease: 'easeOut',
            },
            y: 0,
        };
    },
};

interface PlayerContainerProps {
    children: ReactNode;
    dynamicBackground: boolean | undefined;
    dynamicIsImage: boolean | undefined;
    opacity: number;
}

const PlayerContainer = memo(
    ({ children, dynamicBackground, dynamicIsImage, opacity }: PlayerContainerProps) => {
        const currentSong = useActiveNowPlayingItem();
        const isRadioActive = useIsRadioActive();
        const { currentStationArt: currentRadioStationArt } = useRadioPlayer();

        // The dynamic background samples whatever art is on screen. On radio
        // that is the station art, otherwise the song cover, keyed by
        // songCoverId like the thumbnail sweep caches it.
        const imageUrl = useCachedItemImageUrl(
            isRadioActive
                ? {
                      id: currentRadioStationArt?.imageId || undefined,
                      imageUrl: currentRadioStationArt?.imageUrl,
                      itemType: LibraryItem.RADIO_STATION,
                      serverId: currentRadioStationArt?.serverId,
                      type: 'itemCard',
                  }
                : {
                      id: songCoverId(currentSong),
                      imageUrl: currentSong?.imageUrl,
                      itemType: LibraryItem.SONG,
                      type: 'itemCard',
                  },
        );
        const { background } = useFastAverageColor({
            algorithm: 'dominant',
            src: imageUrl,
            srcLoaded: true,
        });

        return (
            <motion.div
                animate="open"
                className={styles.container}
                custom={{ background, dynamicBackground }}
                exit="closed"
                initial="closed"
                transition={{ duration: 2 }}
                variants={containerVariants}
            >
                <BackgroundImage
                    dynamicBackground={dynamicBackground}
                    dynamicIsImage={dynamicIsImage}
                />
                <BackgroundOverlay dynamicBackground={dynamicBackground} opacity={opacity} />
                {children}
            </motion.div>
        );
    },
);

PlayerContainer.displayName = 'PlayerContainer';

export const FullScreenPlayer = () => {
    // Leaf selectors — reading the whole fullscreen store re-rendered this on
    // every unrelated change (tab swap, opacity drag, visualizer toggle).
    const activeTab = useFullScreenPlayerActiveTab();
    const dynamicBackground = useFullScreenPlayerDynamicBackground();
    const dynamicImageBlur = useFullScreenPlayerDynamicImageBlur();
    const dynamicIsImage = useFullScreenPlayerDynamicIsImage();
    const opacity = useFullScreenPlayerOpacity();
    const { setStore } = useFullScreenPlayerStoreActions();
    const hasActiveModule =
        activeTab === 'queue' ||
        activeTab === 'related' ||
        activeTab === 'lyrics' ||
        activeTab === 'visualizer';

    const isRadioActive = useIsRadioActive();
    const { isPlaying: isRadioPlaying } = useRadioPlayer();

    const isPlayingRadio = isRadioActive && isRadioPlaying;
    const effectiveDynamicBackground = dynamicBackground && !isPlayingRadio;

    const location = useLocation();
    const isOpenedRef = useRef<boolean | null>(null);

    useLayoutEffect(() => {
        if (isOpenedRef.current !== null) {
            setStore({ expanded: false });
        }

        isOpenedRef.current = true;
    }, [location, setStore]);

    return (
        <PlayerContainer
            dynamicBackground={effectiveDynamicBackground}
            dynamicIsImage={dynamicIsImage}
            opacity={opacity}
        >
            <Group
                className="full-screen-player-controls-container"
                gap="sm"
                p="0.5rem"
                pos="absolute"
                style={{
                    left: 0,
                    top: 0,
                }}
            >
                <SharedFullscreenPlayerSettings />
            </Group>
            <BackgroundImageOverlay
                dynamicBackground={effectiveDynamicBackground}
                dynamicImageBlur={dynamicImageBlur}
                dynamicIsImage={dynamicIsImage}
            />
            <div className={styles.responsiveContainer}>
                <div
                    className={clsx(styles.imageColumn, {
                        [styles.imageColumnFull]: !hasActiveModule,
                    })}
                >
                    <FullScreenPlayerImage />
                </div>
                <FullScreenPlayerQueue />
            </div>
            <FullScreenPlayerControls />
        </PlayerContainer>
    );
};
