import clsx from 'clsx';
import { AnimatePresence, motion } from 'motion/react';
import { memo, MouseEvent, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';

import styles from './sidebar.module.css';

import { useOfflineSongCount } from '/@/renderer/cache';
import {
    ItemImage,
    useCachedItemImageUrl,
    useItemImageUrl,
} from '/@/renderer/components/item-image/item-image';
import { ContextMenuController } from '/@/renderer/features/context-menu/context-menu-controller';
import {
    useIsRadioActive,
    useRadioPlayer,
} from '/@/renderer/features/radio/hooks/use-radio-player';
import { ActionBar } from '/@/renderer/features/sidebar/components/action-bar';
import { SidebarCollectionList } from '/@/renderer/features/sidebar/components/sidebar-collection-list';
import { SidebarFavoriteAlbumsList } from '/@/renderer/features/sidebar/components/sidebar-favorite-albums-list';
import { SidebarIcon } from '/@/renderer/features/sidebar/components/sidebar-icon';
import {
    computeSidebarItemActive,
    SidebarItem,
} from '/@/renderer/features/sidebar/components/sidebar-item';
import {
    SidebarPlaylistAddDragContext,
    SidebarPlaylistList,
    SidebarSharedPlaylistList,
    useSidebarPlaylistAddDragMonitor,
} from '/@/renderer/features/sidebar/components/sidebar-playlist-list';
import { useSidebarItemLabels } from '/@/renderer/features/sidebar/hooks/use-sidebar-item-labels';
import { AppRoute } from '/@/renderer/router/routes';
import {
    useAppStore,
    useAppStoreActions,
    useBlurExplicitImages,
    useFullScreenPlayerExpanded,
    usePlayerSong,
    useSetFullScreenPlayerStore,
} from '/@/renderer/store';
import {
    SidebarItemType,
    useSidebarBottomSection,
    useSidebarImageEnabled,
    useSidebarItems,
    useWindowSettings,
} from '/@/renderer/store/settings.store';
import { onActivationKey } from '/@/renderer/utils/activation-key';
import { Accordion } from '/@/shared/components/accordion/accordion';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Center } from '/@/shared/components/center/center';
import { Divider } from '/@/shared/components/divider/divider';
import { Group } from '/@/shared/components/group/group';
import { Icon } from '/@/shared/components/icon/icon';
import { ImageUnloader } from '/@/shared/components/image/image';
import { ScrollArea } from '/@/shared/components/scroll-area/scroll-area';
import { Text } from '/@/shared/components/text/text';
import { Tooltip } from '/@/shared/components/tooltip/tooltip';
import { useDisclosure } from '/@/shared/hooks/use-disclosure';
import { ExplicitStatus, LibraryItem, QueueSong } from '/@/shared/types/domain-types';
import { Platform } from '/@/shared/types/types';
import { songCoverId } from '/@/shared/utils/song-cover-id';

const SidebarPlaylistSection = () => {
    const isAddDragActive = useSidebarPlaylistAddDragMonitor();

    return (
        <SidebarPlaylistAddDragContext.Provider value={isAddDragActive}>
            <Divider my="xs" />
            <SidebarPlaylistList />
            <SidebarSharedPlaylistList />
        </SidebarPlaylistAddDragContext.Provider>
    );
};

interface LibraryNavItemProps {
    // Button highlight: startsWith so detail sub-routes still highlight the
    // parent nav row (matches the previous SidebarItem behavior).
    isActive: boolean;
    // Icon highlight: exact match, preserving SidebarIcon's previous default
    // (fill variant only on the exact route, outline on sub-routes).
    isIconActive: boolean;
    label: string;
    route: string;
}

// Memoized nav row. Receives only primitive props so that when the Sidebar
// re-renders on navigation, every row whose active state did not change bails
// out of re-rendering. The icon receives a precomputed active state too so it
// doesn't re-subscribe to the router on its own.
const LibraryNavItem = memo(({ isActive, isIconActive, label, route }: LibraryNavItemProps) => {
    return (
        <SidebarItem isActive={isActive} to={route}>
            <Group gap="md">
                <SidebarIcon active={isIconActive} route={route} />
                {label}
            </Group>
        </SidebarItem>
    );
});

LibraryNavItem.displayName = 'LibraryNavItem';

export const Sidebar = () => {
    const { t } = useTranslation();
    const location = useLocation();

    const sidebarBottomSection = useSidebarBottomSection();

    const labels = useSidebarItemLabels();

    const sidebarItems = useSidebarItems();
    // Reactive count of downloaded tracks — drives the hidden-when-empty
    // "Available offline" entry below.
    const offlineSongCount = useOfflineSongCount();
    const { windowBarStyle } = useWindowSettings();
    const sidebarImageEnabled = useSidebarImageEnabled();
    const sidebarImageShown = useAppStore((state) => state.sidebar.image);
    const sidebarExpandedFromStore = useAppStore((state) => state.sidebar.expanded);
    const { setSideBar } = useAppStoreActions();
    const showImage = sidebarImageEnabled && sidebarImageShown;

    // Persist accordion open/close across launches. Empty store value
    // (initial state for existing users) is treated as "show defaults" so
    // the experience matches what they had before. After any user
    // interaction the explicit list is persisted.
    const SIDEBAR_DEFAULT_OPEN = useMemo(
        () => ['library', 'collections', 'playlists', 'favorite-albums'],
        [],
    );
    const sidebarExpanded =
        sidebarExpandedFromStore.length > 0 ? sidebarExpandedFromStore : SIDEBAR_DEFAULT_OPEN;
    const handleAccordionChange = (val: null | string | string[]) => {
        // Mantine's multi-accordion onChange gives us the new open list.
        // Store a sentinel so 'all collapsed' is distinguishable from
        // 'never interacted with the accordion' (the latter wants the
        // defaults). The simplest sentinel is a single non-existent value;
        // any non-empty array means "the user's choice — respect it".
        const next = Array.isArray(val) ? val : val ? [val] : [];
        setSideBar({ expanded: next.length === 0 ? ['__collapsed__'] : next });
    };

    const sidebarItemsWithRoute: SidebarItemType[] = useMemo(() => {
        if (!sidebarItems) return [];

        const items = sidebarItems
            .filter((item) => !item.disabled)
            .map((item) => ({
                ...item,
                label: labels[item.id] ?? item.label,
            }));

        return items;
    }, [sidebarItems, labels]);

    /* Library accordion: only items with a route (exclude Collections section).
     * Append the "Available offline" entry only when something is downloaded
     * (hidden-when-empty); it is injected here rather than persisted to the
     * configurable sidebarItems list so it stays reactive and can't be removed
     * while offline media exists. */
    const libraryItemsWithRoute = useMemo(() => {
        const items = sidebarItemsWithRoute.filter(
            (item) => item.id !== 'Collections' && item.route,
        );
        if (offlineSongCount > 0) {
            items.push({
                disabled: false,
                id: 'Offline',
                label: t('page.sidebar.offline', { defaultValue: 'Available offline' }),
                route: AppRoute.LIBRARY_OFFLINE,
            });
        }
        return items;
    }, [sidebarItemsWithRoute, offlineSongCount, t]);

    const isCustomWindowBar =
        windowBarStyle === Platform.WINDOWS || windowBarStyle === Platform.MACOS;

    return (
        <div
            aria-label={t('common.sidebar', { defaultValue: 'Sidebar navigation' })}
            className={clsx(styles.container, {
                [styles.customBar]: isCustomWindowBar,
            })}
            id="left-sidebar"
            role="navigation"
        >
            <Group grow id="global-search-container" style={{ flexShrink: 0 }}>
                <ActionBar />
            </Group>
            <ScrollArea allowDragScroll className={styles.scrollArea}>
                <Accordion
                    classNames={{
                        content: styles.accordionContent,
                        control: styles.accordionControl,
                        item: styles.accordionItem,
                        panel: styles.accordionPanel,
                        root: styles.accordionRoot,
                    }}
                    multiple
                    onChange={handleAccordionChange}
                    // 150 ms is snappier than Mantine's default 200 ms but
                    // long enough to read as a slide rather than a snap.
                    transitionDuration={150}
                    value={
                        (sidebarExpanded.includes('__collapsed__')
                            ? []
                            : sidebarExpanded) as unknown as string
                    }
                >
                    <Accordion.Item value="library">
                        <Accordion.Control>
                            <Text fw={700} fz="md">
                                {t('page.sidebar.myLibrary')}
                            </Text>
                        </Accordion.Control>
                        <Accordion.Panel>
                            {libraryItemsWithRoute.map((item) => {
                                const route = item.route ?? '';
                                return (
                                    <LibraryNavItem
                                        isActive={computeSidebarItemActive(
                                            route,
                                            location.pathname,
                                        )}
                                        isIconActive={location.pathname === route}
                                        key={`sidebar-${item.route}`}
                                        label={item.label ?? ''}
                                        route={route}
                                    />
                                );
                            })}
                        </Accordion.Panel>
                    </Accordion.Item>
                    <SidebarCollectionList />
                    {sidebarBottomSection === 'playlists' && <SidebarPlaylistSection />}
                    {sidebarBottomSection === 'favoriteAlbums' && <SidebarFavoriteAlbumsList />}
                </Accordion>
            </ScrollArea>
            <AnimatePresence initial={false} mode="popLayout">
                {showImage && <SidebarImage />}
            </AnimatePresence>
        </div>
    );
};

const SidebarImage = () => {
    const { t } = useTranslation();
    const { setSideBar } = useAppStoreActions();
    const currentSong = usePlayerSong();
    const isRadioActive = useIsRadioActive();
    const { currentStationArt } = useRadioPlayer();
    const blurExplicitImages = useBlurExplicitImages();

    const coverId = songCoverId(currentSong);

    const radioImageUrl = useItemImageUrl({
        id: isRadioActive ? currentStationArt?.imageId || undefined : undefined,
        imageUrl: isRadioActive ? currentStationArt?.imageUrl || undefined : undefined,
        itemType: LibraryItem.RADIO_STATION,
        serverId: isRadioActive ? currentStationArt?.serverId : undefined,
        type: 'sidebar',
    });

    // Request the full-screen-sized cover for the zoom lightbox so it doesn't
    // pixelate when scaled to viewport height. The sidebar variant (~400px)
    // is fine for the small thumbnail but stretches badly at viewport size.
    const fullResRadioImageUrl = useItemImageUrl({
        id: isRadioActive ? currentStationArt?.imageId || undefined : undefined,
        imageUrl: isRadioActive ? currentStationArt?.imageUrl || undefined : undefined,
        itemType: LibraryItem.RADIO_STATION,
        serverId: isRadioActive ? currentStationArt?.serverId : undefined,
        type: 'fullScreenPlayer',
    });

    const isSongDefined = Boolean(currentSong?.id);

    const setFullScreenPlayerStore = useSetFullScreenPlayerStore();
    const isFullScreenPlayerExpanded = useFullScreenPlayerExpanded();
    const expandFullScreenPlayer = () => {
        setFullScreenPlayerStore({ expanded: !isFullScreenPlayerExpanded });
    };

    // Zoom lightbox state — separate from the full-screen player so the user
    // can briefly inspect cover art without opening the whole player UI.
    const [isZoomOpen, zoomHandlers] = useDisclosure(false);
    const radioZoomImageUrl = fullResRadioImageUrl || radioImageUrl;
    const canZoom = isRadioActive ? Boolean(radioZoomImageUrl) : Boolean(coverId);

    const handleToggleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();

        if (!currentSong || isRadioActive) {
            return;
        }

        if (isSongDefined && !isFullScreenPlayerExpanded) {
            ContextMenuController.call({
                cmd: { items: [currentSong!], type: LibraryItem.SONG },
                event: e,
            });
        }
    };

    return (
        <motion.div
            animate={{ opacity: 1, y: 0 }}
            aria-label={t('player.toggleFullscreenPlayer')}
            className={styles.imageContainer}
            exit={{ opacity: 0, y: 200 }}
            initial={{ opacity: 0, y: 200 }}
            key="sidebar-image"
            onClick={expandFullScreenPlayer}
            onContextMenu={handleToggleContextMenu}
            onKeyDown={onActivationKey(expandFullScreenPlayer)}
            role="button"
            style={{ aspectRatio: 1 }}
            tabIndex={0}
            transition={{ duration: 0.3, ease: 'easeInOut' }}
        >
            <Tooltip label={t('player.toggleFullscreenPlayer')}>
                {isRadioActive && radioImageUrl ? (
                    <img
                        alt={currentSong?.name ?? ''}
                        className={styles.sidebarImage}
                        loading="eager"
                        src={radioImageUrl}
                    />
                ) : isRadioActive ? (
                    <Center
                        className={styles.sidebarImage}
                        style={{
                            background: 'var(--theme-colors-surface)',
                            borderRadius: 'var(--theme-card-default-radius)',
                            height: '100%',
                            width: '100%',
                        }}
                    >
                        <Icon color="muted" icon="radio" size="40%" />
                    </Center>
                ) : coverId && currentSong?.id ? (
                    // Keyed by `imageId` (the album for album-art songs) so
                    // the lookup lands on the SAME Dexie rows the sweep
                    // writes — the previous `CachedImage itemId={song.id}`
                    // keyed by song id, which is never pre-cached, so every
                    // track change re-fetched the cover from the network
                    // (and offline showed nothing despite cached art).
                    <ItemImage
                        alt={currentSong?.name ?? ''}
                        blurHash={currentSong.blurHash}
                        className={clsx(styles.sidebarImage, {
                            [styles.censored]:
                                currentSong?.explicitStatus === ExplicitStatus.EXPLICIT &&
                                blurExplicitImages,
                        })}
                        enableDebounce={false}
                        enableViewport={false}
                        fetchPriority="high"
                        // Keyed like the sweep caches it (album cover unless the
                        // track art is distinct). Matches the player cover surfaces.
                        id={coverId}
                        itemType={LibraryItem.SONG}
                        serverId={currentSong._serverId}
                        thumbHash={currentSong.thumbHash}
                        type="sidebar"
                    />
                ) : (
                    <ImageUnloader icon="emptySongImage" />
                )}
            </Tooltip>
            {canZoom && (
                <ActionIcon
                    icon="expand"
                    iconProps={{
                        size: 'lg',
                    }}
                    onClick={(e) => {
                        e.stopPropagation();
                        zoomHandlers.open();
                    }}
                    opacity={0.8}
                    radius="md"
                    style={{
                        cursor: 'default',
                        position: 'absolute',
                        right: '3.5rem',
                        top: '1rem',
                    }}
                    tooltip={{
                        label: t('common.zoom'),
                        openDelay: 500,
                    }}
                />
            )}
            <ActionIcon
                icon="arrowDownS"
                iconProps={{
                    size: 'lg',
                }}
                onClick={(e) => {
                    e.stopPropagation();
                    setSideBar({ image: false });
                }}
                opacity={0.8}
                radius="md"
                style={{
                    cursor: 'default',
                    position: 'absolute',
                    right: '1rem',
                    top: '1rem',
                }}
                tooltip={{
                    label: t('common.collapse'),
                    openDelay: 500,
                }}
            />
            {isRadioActive ? (
                <ImageZoomLightbox
                    imageUrl={radioZoomImageUrl}
                    onClose={zoomHandlers.close}
                    opened={isZoomOpen}
                />
            ) : (
                isZoomOpen &&
                currentSong && <SongCoverZoom onClose={zoomHandlers.close} song={currentSong} />
            )}
        </motion.div>
    );
};

// Mounted only while zoomed, so the full-size cover is not resolved on every
// track change. Resolved from the local cache, like the thumbnail.
const SongCoverZoom = ({ onClose, song }: { onClose: () => void; song: QueueSong }) => {
    const imageUrl = useCachedItemImageUrl({
        id: songCoverId(song),
        itemType: LibraryItem.SONG,
        serverId: song._serverId,
        type: 'fullScreenPlayer',
    });

    return <ImageZoomLightbox imageUrl={imageUrl} onClose={onClose} opened />;
};

/**
 * Full-window lightbox for the currently playing album art. Renders into a
 * portal so the sidebar's overflow:hidden doesn't clip it, and bails out via
 * Escape and backdrop click. Image scales to viewport height with an aspect-
 * preserving max-width.
 */
export const ImageZoomLightbox = ({
    imageUrl,
    onClose,
    opened,
}: {
    imageUrl: null | string | undefined;
    onClose: () => void;
    opened: boolean;
}) => {
    const { t } = useTranslation();

    useEffect(() => {
        if (!opened) return undefined;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [opened, onClose]);

    if (!opened || !imageUrl) return null;

    // React events bubble through portals to the sidebar image, whose click
    // toggles the full-screen player and whose right-click opens the song
    // menu, so keep the lightbox's events to itself.
    return createPortal(
        <div
            className={styles.zoomOverlay}
            onClick={(e) => {
                e.stopPropagation();
                onClose();
            }}
            onContextMenu={(e) => e.stopPropagation()}
            role="dialog"
        >
            <img
                alt=""
                className={styles.zoomImage}
                onClick={(e) => e.stopPropagation()}
                src={imageUrl}
            />
            <ActionIcon
                aria-label={t('common.close')}
                className={styles.zoomCloseButton}
                icon="x"
                iconProps={{ size: 'xl' }}
                onClick={onClose}
                radius="md"
                tooltip={{ label: t('common.close'), openDelay: 500 }}
            />
        </div>,
        document.body,
    );
};
