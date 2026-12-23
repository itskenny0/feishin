import { t } from 'i18next';
import { useCallback, useEffect, useMemo, useRef, useState, WheelEvent } from 'react';
import { useTranslation } from 'react-i18next';

import styles from './right-controls.module.css';

import { DevicePickerButton } from '/@/renderer/features/jellyfin-remote-target/components/device-picker-button';
import {
    useActiveNowPlayingItem,
    useActivePlayerSource,
    useTransportEnabled,
} from '/@/renderer/features/jellyfin-remote-target/hooks/use-active-player-source';
import { PopoverPlayQueue } from '/@/renderer/features/now-playing/components/popover-play-queue';
import { DlnaCastButton } from '/@/renderer/features/player/components/dlna-cast-button';
import { DlnaVolumeButton } from '/@/renderer/features/player/components/dlna/volume-button';
import { PlayerConfig } from '/@/renderer/features/player/components/player-config';
import { CustomPlayerbarSlider } from '/@/renderer/features/player/components/playerbar-slider';
import { SleepTimerButton } from '/@/renderer/features/player/components/sleep-timer-button';
import { usePlayer } from '/@/renderer/features/player/context/player-context';
import { useAudioDevices } from '/@/renderer/features/settings/components/playback/audio-settings';
import {
    ListConfigBooleanControl,
    ListConfigTable,
} from '/@/renderer/features/shared/components/list-config-menu';
import { useSetRating } from '/@/renderer/features/shared/hooks/use-set-rating';
import { useCreateFavorite } from '/@/renderer/features/shared/mutations/create-favorite-mutation';
import { useDeleteFavorite } from '/@/renderer/features/shared/mutations/delete-favorite-mutation';
import { useIsTabletRange } from '/@/renderer/hooks/use-breakpoint';
import { useHotkeys } from '/@/renderer/hooks/use-hotkeys';
import {
    AUTO_DJ_MODE,
    AUTO_DJ_STRATEGY,
    type AutoDJStrategy,
    useAppStoreActions,
    useAutoDJSettings,
    useCurrentServer,
    useFullScreenPlayerActiveTab,
    useFullScreenPlayerExpanded,
    useHotkeySettings,
    usePlaybackSettings,
    usePlaybackType,
    usePlayerData,
    useSetFullScreenPlayerStore,
    useSettingsStoreActions,
    useShowFavorites,
    useShowRatings,
    useSidebarRightExpanded,
    useSideQueueType,
    useVolumeWheelStep,
    useVolumeWidth,
} from '/@/renderer/store';
import { useFullScreenPlayerStoreActions } from '/@/renderer/store/full-screen-player.store';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Button } from '/@/shared/components/button/button';
import { ContextMenu } from '/@/shared/components/context-menu/context-menu';
import { Flex } from '/@/shared/components/flex/flex';
import { Group } from '/@/shared/components/group/group';
import { NumberInput } from '/@/shared/components/number-input/number-input';
import { Paper } from '/@/shared/components/paper/paper';
import { Popover } from '/@/shared/components/popover/popover';
import { Rating } from '/@/shared/components/rating/rating';
import { SegmentedControl } from '/@/shared/components/segmented-control/segmented-control';
import { Select } from '/@/shared/components/select/select';
import { Slider } from '/@/shared/components/slider/slider';
import { Stack } from '/@/shared/components/stack/stack';
import { useMediaQuery } from '/@/shared/hooks/use-media-query';
import { useThrottledCallback } from '/@/shared/hooks/use-throttled-callback';
import { LibraryItem, QueueSong, ServerType, Song } from '/@/shared/types/domain-types';
import { PlayerType } from '/@/shared/types/types';

const calculateVolumeUp = (volume: number, volumeWheelStep: number) => {
    let volumeToSet: number;
    const newVolumeGreaterThanHundred = volume + volumeWheelStep > 100;
    if (newVolumeGreaterThanHundred) {
        volumeToSet = 100;
    } else {
        volumeToSet = volume + volumeWheelStep;
    }

    return volumeToSet;
};
const calculateVolumeDown = (volume: number, volumeWheelStep: number) => {
    let volumeToSet: number;
    const newVolumeLessThanZero = volume - volumeWheelStep < 0;
    if (newVolumeLessThanZero) {
        volumeToSet = 0;
    } else {
        volumeToSet = volume - volumeWheelStep;
    }

    return volumeToSet;
};

// Up to 1200px (and on touch up to 1280px, where every bar button grows to
// 44px) the full cluster, at its widest with the cast and Connect buttons, is
// wider than its grid column and spills over the transport. There, the
// secondary controls swap in behind a toggle.
const CRAMPED_QUERY = '(max-width: 1200px), (pointer: coarse) and (max-width: 1280px)';
// The volume slider moves into a popover only where even the cramped row has no
// room for it inline.
const NO_INLINE_SLIDER_QUERY = '(max-width: 834px), (pointer: coarse) and (max-width: 1280px)';
// A wider slider (the setting goes up to 180px) would push the cramped row back
// onto the transport.
const CRAMPED_MAX_SLIDER_WIDTH = 70;

export const RightControls = () => {
    const { t } = useTranslation();
    const showFavorites = useShowFavorites();
    const showRatings = useShowRatings();
    const playbackType = usePlaybackType();
    const isCramped = useMediaQuery(CRAMPED_QUERY);
    const hideSlider = useMediaQuery(NO_INLINE_SLIDER_QUERY);
    const [showSecondary, setShowSecondary] = useState(false);

    if (isCramped) {
        return (
            <Flex align="center" h="100%" justify="flex-end" px="0.5rem" py="0.5rem">
                <Group align="center" gap={4} wrap="nowrap">
                    {/* Both sets stay mounted: each button registers its own hotkeys. */}
                    <Group
                        align="center"
                        gap={4}
                        style={{ display: showSecondary ? undefined : 'none' }}
                        wrap="nowrap"
                    >
                        {showRatings && <RatingButton />}
                        <AutoDJButton />
                        <SleepTimerButton />
                        <PlayerConfig />
                        <LyricsButton />
                    </Group>
                    <Group
                        align="center"
                        gap={4}
                        style={{ display: showSecondary ? 'none' : undefined }}
                        wrap="nowrap"
                    >
                        <DlnaCastButton />
                        {showFavorites && <FavoriteButton />}
                        <QueueButton onToggle={() => setShowSecondary(false)} />
                        <DevicePickerButton />
                        {playbackType === PlayerType.DLNA ? (
                            <DlnaVolumeButton />
                        ) : (
                            <VolumeButton
                                hideSlider={hideSlider}
                                maxSliderWidth={CRAMPED_MAX_SLIDER_WIDTH}
                            />
                        )}
                    </Group>
                    <ActionIcon
                        aria-expanded={showSecondary}
                        aria-label={showSecondary ? t('common.close') : t('common.more')}
                        icon={showSecondary ? 'x' : 'ellipsisHorizontal'}
                        iconProps={{ size: 'lg' }}
                        onClick={() => setShowSecondary((open) => !open)}
                        size="sm"
                        variant="subtle"
                    />
                </Group>
            </Flex>
        );
    }

    return (
        // Spotify's right cluster is a single vertically-centered row
        // right-aligned against the bar edge. Feishin previously stacked
        // three Flex rows (rating row / controls row / empty 1/3 spacer)
        // purely to vertically center the controls; collapsing them into
        // one centered Group reads cleaner and matches Spotify, while the
        // rating + Auto-DJ controls (fork features) ride inline at the
        // left of the cluster. px tightened 1rem→0.75rem so the volume
        // slider sits closer to the bar edge like Spotify's.
        <Flex align="center" h="100%" justify="flex-end" px="0.75rem" py="0.5rem">
            <Group align="center" gap="xs" wrap="nowrap">
                {showRatings && <RatingButton />}
                <AutoDJButton />
                <DlnaCastButton />
                <SleepTimerButton />
                <PlayerConfig />
                <LyricsButton />
                {showFavorites && <FavoriteButton />}
                <QueueButton />
                <DevicePickerButton />
                {playbackType === PlayerType.DLNA ? <DlnaVolumeButton /> : <VolumeButton />}
            </Group>
        </Flex>
    );
};

/**
 * Toggles the auto-DJ setting (keep playing similar tracks once the queue
 * runs dry). Exported so the mobile fullscreen player can reuse it - it
 * was previously a desktop-only convenience.
 */
export const AutoDJButton = () => {
    const { t } = useTranslation();
    const settings = useAutoDJSettings();
    const { setSettings } = useSettingsStoreActions();

    const strategySelectData = useMemo(
        () => [
            {
                label: t('setting.autoDJ_strategy_option_similar'),
                value: AUTO_DJ_STRATEGY.SIMILAR,
            },
            {
                label: t('setting.autoDJ_strategy_option_library_random'),
                value: AUTO_DJ_STRATEGY.LIBRARY_RANDOM,
            },
        ],
        [t],
    );

    const strategyTitle =
        settings.mode === AUTO_DJ_MODE.ALBUMS
            ? t('setting.autoDJ_albumStrategy')
            : t('setting.autoDJ_songStrategy');

    const strategyValue =
        settings.mode === AUTO_DJ_MODE.ALBUMS
            ? (settings.albumStrategy ?? AUTO_DJ_STRATEGY.SIMILAR)
            : (settings.songStrategy ?? AUTO_DJ_STRATEGY.SIMILAR);

    const enabledOptions = useMemo(
        () => [
            {
                component: (
                    <ListConfigBooleanControl
                        onChange={(value) => {
                            setSettings({
                                autoDJ: { enabled: value },
                            });
                        }}
                        value={settings.enabled}
                    />
                ),
                id: 'enabled',
                label: t('setting.autoDJ_enabled'),
            },
        ],
        [setSettings, settings.enabled, t],
    );

    const configOptions = useMemo(
        () => [
            {
                component: (
                    <Select
                        comboboxProps={{ withinPortal: false }}
                        data={strategySelectData}
                        onChange={(value) => {
                            if (!value) return;
                            setSettings({
                                autoDJ:
                                    settings.mode === AUTO_DJ_MODE.ALBUMS
                                        ? { albumStrategy: value as AutoDJStrategy }
                                        : { songStrategy: value as AutoDJStrategy },
                            });
                        }}
                        size="sm"
                        value={strategyValue}
                        variant="filled"
                        w="160px"
                    />
                ),
                id: 'strategy',
                label: strategyTitle,
            },
            {
                component: (
                    <NumberInput
                        aria-label={t('setting.autoDJ_itemCount')}
                        hideControls={false}
                        max={50}
                        min={1}
                        onChange={(e) =>
                            setSettings({
                                autoDJ: {
                                    itemCount: Number(e),
                                },
                            })
                        }
                        size="sm"
                        value={Number(settings.itemCount)}
                        variant="filled"
                        w="96px"
                    />
                ),
                description: t('setting.autoDJ_itemCount_description'),
                id: 'itemCount',
                label: t('setting.autoDJ_itemCount'),
            },
            {
                component: (
                    <Slider
                        aria-label={t('setting.autoDJ_timing')}
                        marks={[
                            { label: '1', value: 1 },
                            { label: '2', value: 2 },
                            { label: '3', value: 3 },
                            { label: '4', value: 4 },
                            { label: '5', value: 5 },
                        ]}
                        max={5}
                        min={1}
                        onChange={(e) =>
                            setSettings({
                                autoDJ: {
                                    timing: Number(e),
                                },
                            })
                        }
                        size="sm"
                        value={Number(settings.timing)}
                        variant="filled"
                        w="144px"
                    />
                ),
                description: t('setting.autoDJ_timing_description'),
                id: 'timing',
                label: t('setting.autoDJ_timing'),
            },
        ],
        [
            setSettings,
            settings.itemCount,
            settings.mode,
            settings.timing,
            strategySelectData,
            strategyTitle,
            strategyValue,
            t,
        ],
    );

    const toggleOptions = useMemo(
        () => [
            {
                component: (
                    <ListConfigBooleanControl
                        onChange={(value) => {
                            setSettings({
                                autoDJ: {
                                    allowDuplicates: value,
                                },
                            });
                        }}
                        value={settings.allowDuplicates}
                    />
                ),
                description: t('setting.autoDJ_allowDuplicates_description'),
                id: 'allowDuplicates',
                label: t('setting.autoDJ_allowDuplicates'),
            },
            {
                component: (
                    <ListConfigBooleanControl
                        onChange={(value) => {
                            setSettings({
                                autoDJ: {
                                    onlySimilar: value,
                                },
                            });
                        }}
                        value={settings.onlySimilar}
                    />
                ),
                description: t('setting.autoDJ_onlySimilar_description'),
                id: 'onlySimilar',
                label: t('setting.autoDJ_onlySimilar'),
            },
        ],
        [setSettings, settings.allowDuplicates, settings.onlySimilar, t],
    );

    return (
        <Popover position="top-end" withArrow>
            <Popover.Target>
                <Button
                    onClick={(e) => {
                        e.stopPropagation();
                    }}
                    size="compact-xs"
                    style={{ color: settings.enabled ? 'var(--theme-colors-primary)' : undefined }}
                    uppercase
                    variant="transparent"
                >
                    {t('setting.autoDJ')}
                </Button>
            </Popover.Target>
            <Popover.Dropdown maw={480} miw={320} onClick={(e) => e.stopPropagation()} p="sm">
                <Stack gap="sm">
                    <Paper p="md" radius="md">
                        <ListConfigTable options={enabledOptions} />
                    </Paper>
                    <SegmentedControl
                        data={[
                            { label: t('setting.autoDJ_mode_songs'), value: AUTO_DJ_MODE.SONGS },
                            {
                                label: t('setting.autoDJ_mode_albums'),
                                value: AUTO_DJ_MODE.ALBUMS,
                            },
                        ]}
                        onChange={(value) =>
                            setSettings({
                                autoDJ: {
                                    mode: value as 'albums' | 'songs',
                                },
                            })
                        }
                        value={settings.mode}
                        w="100%"
                    />
                    <Paper p="md" radius="md">
                        <ListConfigTable options={configOptions} />
                    </Paper>
                    <Paper p="md" radius="md">
                        <ListConfigTable options={toggleOptions} />
                    </Paper>
                </Stack>
            </Popover.Dropdown>
        </Popover>
    );
};

const QueueButton = ({ onToggle }: { onToggle?: () => void }) => {
    const { t } = useTranslation();
    const isSidebarRightExpanded = useSidebarRightExpanded();
    const { setSideBar } = useAppStoreActions();
    const sideQueueType = useSideQueueType();
    // The desktop shell does not mount the queue sidebar in the tablet range.
    const isTabletRange = useIsTabletRange();
    const useSidebarQueue = sideQueueType === 'sideQueue' && !isTabletRange;
    // Surface queue size on the toggle button itself via a small numeric
    // badge — saves a click for "how many tracks are queued?". usePlayerData
    // is already memoised with shallow equality so this doesn't add a
    // re-render hot path.
    const { queueLength } = usePlayerData();

    const { bindings } = useHotkeySettings();
    const [popoverOpened, setPopoverOpened] = useState(false);
    const handleToggleQueue = () => {
        onToggle?.();
        if (useSidebarQueue) setSideBar({ rightExpanded: !isSidebarRightExpanded });
        else setPopoverOpened((prev) => !prev);
    };
    useHotkeys([
        [bindings.toggleQueue.isGlobal ? '' : bindings.toggleQueue.hotkey, handleToggleQueue],
        // Escape closes the queue drawer when it's open. Consistent with
        // how Escape closes modals/dialogs throughout the app — without
        // this the right-side queue had no keyboard close affordance.
        [
            'Escape',
            (e) => {
                if (useSidebarQueue && isSidebarRightExpanded) {
                    e.preventDefault();
                    setSideBar({ rightExpanded: false });
                }
            },
        ],
    ]);
    if (useSidebarQueue) {
        return (
            <div className={styles.queueButtonWrapper}>
                <ActionIcon
                    icon={isSidebarRightExpanded ? 'panelRightClose' : 'panelRightOpen'}
                    iconProps={{
                        size: 'lg',
                    }}
                    onClick={(e) => {
                        e.stopPropagation();
                        handleToggleQueue();
                    }}
                    size="sm"
                    tooltip={{
                        label: t('player.viewQueue'),
                        openDelay: 400,
                    }}
                    variant="subtle"
                />
                {queueLength > 0 && (
                    <span aria-hidden className={styles.queueBadge}>
                        {queueLength > 99 ? '99+' : queueLength}
                    </span>
                )}
            </div>
        );
    }
    return (
        <PopoverPlayQueue
            onClose={() => setPopoverOpened(false)}
            onToggle={(e) => {
                e.stopPropagation();
                handleToggleQueue();
            }}
            opened={popoverOpened}
            queueLength={queueLength}
        />
    );
};

const LyricsButton = () => {
    const setFullScreenPlayerStore = useSetFullScreenPlayerStore();
    const activeTab = useFullScreenPlayerActiveTab();

    const { setStore } = useFullScreenPlayerStoreActions();
    const isFullScreenPlayerExpanded = useFullScreenPlayerExpanded();

    return (
        <ActionIcon
            icon="microphone"
            iconProps={{
                color: activeTab === 'lyrics' && isFullScreenPlayerExpanded ? 'primary' : undefined,
                size: 'lg',
            }}
            onClick={(e) => {
                e.stopPropagation();
                if (!isFullScreenPlayerExpanded) {
                    setStore({ activeTab: 'lyrics' });
                    setFullScreenPlayerStore({ expanded: true });
                } else {
                    setStore({ activeTab: activeTab === 'lyrics' ? '' : 'lyrics' });
                }
            }}
            role="button"
            size="sm"
            tooltip={{
                label: t('player.lyrics'),
                openDelay: 400,
            }}
            variant="subtle"
        />
    );
};

const FavoriteButton = () => {
    const currentSong = useActiveNowPlayingItem();
    const { bindings } = useHotkeySettings();
    const addToFavoritesMutation = useCreateFavorite({});
    const removeFromFavoritesMutation = useDeleteFavorite({});

    // Track the previous favorite state so we can fire a one-shot "pulse"
    // animation when the heart goes off -> on. The pulseOn flag is true
    // for a single animation duration, then resets so the next favorite
    // toggle (on a different song, say) can fire it again. Un-favoriting
    // intentionally stays plain — a celebratory pulse for the destructive
    // direction would read as noise.
    const isFavorite = Boolean(currentSong?.userFavorite);
    const prevFavoriteRef = useRef(isFavorite);
    const [pulseOn, setPulseOn] = useState(false);

    useEffect(() => {
        const prev = prevFavoriteRef.current;
        prevFavoriteRef.current = isFavorite;
        if (!prev && isFavorite) {
            setPulseOn(true);
            const handle = window.setTimeout(() => setPulseOn(false), 320);
            return () => window.clearTimeout(handle);
        }
        return undefined;
    }, [isFavorite]);

    const handleAddToFavorites = (song: null | QueueSong | Song | undefined) => {
        if (!song?.id) return;
        addToFavoritesMutation.mutate({
            apiClientProps: { serverId: song._serverId || '' },
            query: { id: [song.id], type: LibraryItem.SONG },
        });
    };

    const handleRemoveFromFavorites = (song: null | QueueSong | Song | undefined) => {
        if (!song?.id) return;
        removeFromFavoritesMutation.mutate({
            apiClientProps: { serverId: song._serverId || '' },
            query: { id: [song.id], type: LibraryItem.SONG },
        });
    };

    const handleToggleFavorite = (song: null | QueueSong | Song | undefined) => {
        if (!song?.id) return;
        song.userFavorite ? handleRemoveFromFavorites(song) : handleAddToFavorites(song);
    };
    useFavoritePreviousSongHotkeys({
        handleAddToFavorites,
        handleRemoveFromFavorites,
        handleToggleFavorite,
    });
    useHotkeys([
        [
            bindings.favoriteCurrentAdd.isGlobal ? '' : bindings.favoriteCurrentAdd.hotkey,
            () => handleAddToFavorites(currentSong),
        ],
        [
            bindings.favoriteCurrentRemove.isGlobal ? '' : bindings.favoriteCurrentRemove.hotkey,
            () => handleRemoveFromFavorites(currentSong),
        ],
        [
            bindings.favoriteCurrentToggle.isGlobal ? '' : bindings.favoriteCurrentToggle.hotkey,
            () => handleToggleFavorite(currentSong),
        ],
    ]);
    return (
        <ActionIcon
            icon="favorite"
            iconProps={{
                className: pulseOn ? styles.heartPulse : undefined,
                fill: currentSong?.userFavorite ? 'primary' : undefined,
                size: 'lg',
            }}
            onClick={(e) => {
                e.stopPropagation();
                handleToggleFavorite(currentSong);
            }}
            size="sm"
            tooltip={{
                label: currentSong?.userFavorite ? t('player.unfavorite') : t('player.favorite'),
                openDelay: 400,
            }}
            variant="subtle"
        />
    );
};

const useFavoritePreviousSongHotkeys = ({
    handleAddToFavorites,
    handleRemoveFromFavorites,
    handleToggleFavorite,
}: {
    handleAddToFavorites: (song: null | QueueSong | Song | undefined) => void;
    handleRemoveFromFavorites: (song: null | QueueSong | Song | undefined) => void;
    handleToggleFavorite: (song: null | QueueSong | Song | undefined) => void;
}) => {
    const { bindings } = useHotkeySettings();
    const { previousSong } = usePlayerData();
    useHotkeys([
        [
            bindings.favoritePreviousAdd.isGlobal ? '' : bindings.favoritePreviousAdd.hotkey,
            () => handleAddToFavorites(previousSong),
        ],
        [
            bindings.favoritePreviousRemove.isGlobal ? '' : bindings.favoritePreviousRemove.hotkey,
            () => handleRemoveFromFavorites(previousSong),
        ],
        [
            bindings.favoritePreviousToggle.isGlobal ? '' : bindings.favoritePreviousToggle.hotkey,
            () => handleToggleFavorite(previousSong),
        ],
    ]);
    return null;
};

const RatingButton = () => {
    const server = useCurrentServer();
    const currentSong = useActiveNowPlayingItem();
    const setRating = useSetRating();
    const { bindings } = useHotkeySettings();
    const isSongDefined = Boolean(currentSong?.id);
    const showRating =
        isSongDefined &&
        (server?.type === ServerType.NAVIDROME || server?.type === ServerType.SUBSONIC);
    const handleUpdateRating = (rating: number) => {
        if (!currentSong) return;
        setRating(currentSong._serverId, [currentSong.id], LibraryItem.SONG, rating);
    };
    useHotkeys([
        [bindings.rate0.isGlobal ? '' : bindings.rate0.hotkey, () => handleUpdateRating(0)],
        [bindings.rate1.isGlobal ? '' : bindings.rate1.hotkey, () => handleUpdateRating(1)],
        [bindings.rate2.isGlobal ? '' : bindings.rate2.hotkey, () => handleUpdateRating(2)],
        [bindings.rate3.isGlobal ? '' : bindings.rate3.hotkey, () => handleUpdateRating(3)],
        [bindings.rate4.isGlobal ? '' : bindings.rate4.hotkey, () => handleUpdateRating(4)],
        [bindings.rate5.isGlobal ? '' : bindings.rate5.hotkey, () => handleUpdateRating(5)],
    ]);
    return (
        <>
            {showRating && (
                <Rating
                    onChange={handleUpdateRating}
                    size="xs"
                    value={currentSong?.userRating || 0}
                />
            )}
        </>
    );
};

const VolumeButton = ({
    hideSlider = false,
    maxSliderWidth = Infinity,
}: {
    hideSlider?: boolean;
    maxSliderWidth?: number;
}) => {
    const { bindings } = useHotkeySettings();
    const source = useActivePlayerSource();
    const canSetVolume = useTransportEnabled('SetVolume');
    const volume = source.volume;
    const muted = source.isMuted;
    const volumeWheelStep = useVolumeWheelStep();
    const volumeWidth = useVolumeWidth();
    const { decreaseVolume, increaseVolume, mediaToggleMute, setVolume } = usePlayer();
    const isMinWidth = useMediaQuery('(max-width: 480px)');

    const playbackType = usePlaybackType();
    const playbackSettings = usePlaybackSettings();
    const { setSettings } = useSettingsStoreActions();
    const audioDevices = useAudioDevices(playbackType);

    const currentAudioDeviceId =
        playbackType === PlayerType.LOCAL
            ? playbackSettings.mpvAudioDeviceId
            : playbackSettings.audioDeviceId;

    const handleSelectAudioDevice = useCallback(
        (deviceId: null | string) => {
            setSettings({
                playback:
                    playbackType === PlayerType.LOCAL
                        ? { mpvAudioDeviceId: deviceId }
                        : { audioDeviceId: deviceId },
            });
        },
        [playbackType, setSettings],
    );

    const [sliderValue, setSliderValue] = useState(volume);
    const [sliderOpened, setSliderOpened] = useState(false);

    // Sync external volume changes to local state. Drops re-fires from our
    // own optimistic mirror so we don't fight the slider mid-drag.
    useEffect(() => {
        setSliderValue(volume);
    }, [volume]);

    const handleVolumeDown = useCallback(() => {
        decreaseVolume(volumeWheelStep);
    }, [decreaseVolume, volumeWheelStep]);

    const handleVolumeUp = useCallback(() => {
        increaseVolume(volumeWheelStep);
    }, [increaseVolume, volumeWheelStep]);

    // Drive the slider value AND the underlying engine in one step. The
    // remote dispatcher already coalesces a burst into leading+trailing
    // POSTs; the local engine is a cheap zustand set. The previous 100ms
    // throttled-value indirection added a flat 100ms gate to every slider
    // tick (and ~100ms of latency for the last value of a drag), so any
    // remote target felt sluggish even when the wire was idle. Forwarding
    // straight through keeps the UI in lock-step with the click. Logged so
    // we can correlate against the dispatcher's publish trace.
    const handleVolumeSlider = useCallback(
        (e: number) => {
            setSliderValue(e);
            setVolume(e);
        },
        [setVolume],
    );

    const handleMute = useCallback(() => {
        mediaToggleMute();
    }, [mediaToggleMute]);

    const handleVolumeWheel = useCallback(
        (e: WheelEvent<HTMLButtonElement | HTMLDivElement>) => {
            let volumeToSet;
            if (e.deltaY > 0 || e.deltaX > 0) {
                volumeToSet = calculateVolumeDown(volume, volumeWheelStep);
            } else {
                volumeToSet = calculateVolumeUp(volume, volumeWheelStep);
            }

            // Move the thumb optimistically (like the drag path) instead
            // of waiting for the [volume] effect to round-trip the store.
            // In remote mode `source.volume` is an async mirror, so without
            // this the thumb (and the volume-driven icon/tooltip) visibly
            // lag the wheel.
            setSliderValue(volumeToSet);
            setVolume(volumeToSet);
        },
        [setVolume, volume, volumeWheelStep],
    );

    const handleVolumeDownThrottled = useThrottledCallback(handleVolumeDown, 100);
    const handleVolumeUpThrottled = useThrottledCallback(handleVolumeUp, 100);

    useHotkeys([
        [bindings.volumeDown.isGlobal ? '' : bindings.volumeDown.hotkey, handleVolumeDownThrottled],
        [bindings.volumeUp.isGlobal ? '' : bindings.volumeUp.hotkey, handleVolumeUpThrottled],
        [bindings.volumeMute.isGlobal ? '' : bindings.volumeMute.hotkey, handleMute],
    ]);

    const muteIcon =
        muted || volume === 0 ? 'volumeMute' : volume > 50 ? 'volumeMax' : 'volumeNormal';

    const renderSlider = (width: number) => (
        <CustomPlayerbarSlider
            aria-label={t('player.volume')}
            disabled={!canSetVolume}
            max={100}
            min={0}
            onChange={handleVolumeSlider}
            onClick={(e) => {
                e.stopPropagation();
            }}
            onWheel={handleVolumeWheel}
            size={6}
            style={{ opacity: canSetVolume ? undefined : 0.4 }}
            value={sliderValue}
            w={width}
        />
    );

    // Without room for an inline slider the icon opens it in a popover (which
    // also holds mute), so touch tablets can still change the volume.
    return (
        <>
            <ContextMenu>
                <Popover
                    onChange={setSliderOpened}
                    opened={hideSlider && sliderOpened}
                    position="top"
                    withArrow
                >
                    <ContextMenu.Target>
                        {/*
                         * ActionIcon renders a Mantine Tooltip wrapper, which does not
                         * forward the onContextMenu/ref that Radix injects via asChild to
                         * the underlying button. Wrap in a real DOM node so right-click
                         * reliably opens the menu.
                         */}
                        <div style={{ alignItems: 'center', display: 'flex' }}>
                            <Popover.Target>
                                <div>
                                    <ActionIcon
                                        aria-expanded={hideSlider ? sliderOpened : undefined}
                                        aria-label={
                                            muted || volume === 0
                                                ? t('player.muted')
                                                : t('player.volume')
                                        }
                                        // Show the muted icon at 0 volume too - slider-to-zero
                                        // should look the same as explicit mute, otherwise the
                                        // icon stays at 'volumeNormal' while no sound plays and
                                        // it reads as "Feishin is broken".
                                        icon={muteIcon}
                                        iconProps={{
                                            color: muted ? 'muted' : undefined,
                                            size: 'lg',
                                        }}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            if (hideSlider) setSliderOpened((prev) => !prev);
                                            else handleMute();
                                        }}
                                        onWheel={handleVolumeWheel}
                                        size="sm"
                                        tooltip={{
                                            label: muted ? t('player.muted') : `${volume}%`,
                                            openDelay: 400,
                                        }}
                                        variant="subtle"
                                    />
                                </div>
                            </Popover.Target>
                        </div>
                    </ContextMenu.Target>
                    <Popover.Dropdown onClick={(e) => e.stopPropagation()} p="sm">
                        <Group align="center" gap="sm" wrap="nowrap">
                            <ActionIcon
                                aria-label={muted ? t('player.muted') : t('player.mute')}
                                aria-pressed={muted}
                                icon={muteIcon}
                                iconProps={{ color: muted ? 'muted' : undefined, size: 'lg' }}
                                onClick={handleMute}
                                size="lg"
                                variant="subtle"
                            />
                            {renderSlider(160)}
                        </Group>
                    </Popover.Dropdown>
                </Popover>
                <ContextMenu.Content>
                    <ContextMenu.Item
                        isSelected={!currentAudioDeviceId}
                        onSelect={() => handleSelectAudioDevice(null)}
                    >
                        {t('setting.audioDeviceDefault', { defaultValue: 'System default' })}
                    </ContextMenu.Item>
                    {audioDevices.length > 0 && <ContextMenu.Divider />}
                    {audioDevices.map((device) => (
                        <ContextMenu.Item
                            isSelected={device.value === currentAudioDeviceId}
                            key={device.value}
                            onSelect={() => handleSelectAudioDevice(device.value)}
                        >
                            {device.label || device.value}
                        </ContextMenu.Item>
                    ))}
                </ContextMenu.Content>
            </ContextMenu>
            {!isMinWidth && !hideSlider
                ? renderSlider(Math.min(volumeWidth, maxSliderWidth))
                : null}
        </>
    );
};
