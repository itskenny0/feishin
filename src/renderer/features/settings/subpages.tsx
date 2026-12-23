import type { ServerListItem } from '/@/shared/types/domain-types';
import type { TFunction } from 'i18next';

import { Capacitor } from '@capacitor/core';
import isElectron from 'is-electron';
import { ComponentType, lazy, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
    RiAccountBoxLine,
    RiAlertLine,
    RiArrowUpDownLine,
    RiBracesLine,
    RiBroadcastLine,
    RiBugLine,
    RiCommandLine,
    RiDatabase2Line,
    RiDiscordLine,
    RiDownloadLine,
    RiEqualizer2Line,
    RiEqualizerLine,
    RiExchangeLine,
    RiExternalLinkLine,
    RiEyeLine,
    RiFileList3Line,
    RiFileTransferLine,
    RiFolderLine,
    RiGamepadLine,
    RiHomeLine,
    RiKey2Line,
    RiLayoutLeftLine,
    RiMagicLine,
    RiMicLine,
    RiPaletteLine,
    RiPlayCircleLine,
    RiPulseLine,
    RiRefreshLine,
    RiRemoteControlLine,
    RiServerLine,
    RiSettings4Line,
    RiSlideshowLine,
    RiSoundModuleLine,
    RiThumbUpLine,
    RiTv2Line,
    RiVolumeDownLine,
    RiVolumeUpLine,
    RiWindowLine,
} from 'react-icons/ri';

import { hasFeature } from '/@/shared/api/utils';
import { Text } from '/@/shared/components/text/text';
import { ServerFeature } from '/@/shared/types/features-types';

/** Touch-first device with no keyboard (phones, tablets, coarse pointers). */
export const isTouchOnly = () => {
    if (typeof window === 'undefined') return false;
    if (Capacitor.getPlatform() === 'android' || Capacitor.getPlatform() === 'ios') return true;
    return window.matchMedia('(pointer: coarse)').matches;
};

const isLinuxDesktop = () => isElectron() && Boolean(window.api?.utils?.isLinux?.());

export interface SubpageDef {
    // Accepts both eager and lazy-wrapped components. Subpages are rendered
    // inside <Suspense> upstream, so a LazyExoticComponent is the common case.
    Component: ComponentType;
    description?: (t: TFunction) => string;
    Icon: (props: { size?: string }) => ReactNode;
    id: string;
    /** i18n keys of the option titles on the page, so search can find them. */
    keywords?: () => string[];
    label: (t: TFunction) => string;
    /**
     * When set, this subpage is a drill-down *child* of another subpage in
     * the same category. It is hidden from the category's subpage grid and
     * from global search (it's reached only via a navigation row on its
     * parent), and the back button returns to the parent rather than the
     * category list — matching the "← Parent" platform convention.
     * No subpage uses it yet. The device and browser back handlers
     * (use-android-native, use-browser-back-layers) treat every subpage as
     * top level, so teach them the parent when adding the first one.
     */
    parent?: string;
    /**
     * Server-dependent visibility (e.g. smart playlists only on backends
     * that announce the feature). Receives the current server so the
     * caller can branch without us pulling Zustand at the top level
     * (manifest is module-scope and shouldn't subscribe to anything).
     */
    visible?: (server: null | ServerListItem | undefined) => boolean;
}

const lazyDefault = <T extends { [key: string]: unknown }>(
    loader: () => Promise<T>,
    exportName: keyof T,
) => lazy(() => loader().then((module) => ({ default: module[exportName] as () => ReactNode })));

// General
const ThemeSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/theme-settings'),
    'ThemeSettings',
);
const ApplicationSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/application-settings'),
    'ApplicationSettings',
);
const ExternalLinksSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/external-links-settings'),
    'ExternalLinksSettings',
);
const ControlSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/control-settings'),
    'ControlSettings',
);
const SidebarSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/sidebar-settings'),
    'SidebarSettings',
);
const ScrobbleSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/scrobble-settings'),
    'ScrobbleSettings',
);
const LyricsSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/lyric-settings'),
    'LyricSettings',
);
const TrackmapSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/trackmap-settings'),
    'TrackmapSettings',
);
const QueryBuilderSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/query-builder-settings'),
    'QueryBuilderSettings',
);
const HomeSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/home-settings'),
    'HomeSettings',
);
const ArtistSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/artist-settings'),
    'ArtistSettings',
);
const ArtResolutionSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/art-resolution-settings'),
    'ImageResolutionSubpage',
);
const PathSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/path-settings'),
    'PathSettings',
);
const FullscreenPlayerSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/general/fullscreen-player-settings'),
    'FullscreenPlayerSettings',
);

// Playback
const AudioSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/audio-settings'),
    'AudioSettings',
);
const MpvSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/mpv-settings'),
    'MpvSettings',
);
const ReplayGainSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/mpv-settings'),
    'ReplayGainSettings',
);
const TranscodeSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/transcode-settings'),
    'TranscodeSettings',
);
const PlayerFilterSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/player-filter-settings'),
    'PlayerFilterSettings',
);
const AutoDjSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/auto-dj-settings'),
    'AutoDJSettings',
);
const EqSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/eq-settings'),
    'EqSettings',
);
const PrefetchSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/playback/prefetch-settings'),
    'PrefetchSettings',
);

// Hotkeys
const WindowHotkeySubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/hotkeys/window-hotkey-settings'),
    'WindowHotkeySettings',
);
const MediaSessionSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/hotkeys/media-session-settings'),
    'MediaSessionSettings',
);
const HotkeyManagerSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/hotkeys/hotkey-manager-settings'),
    'HotkeyManagerSettings',
);

// Window
const WindowSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/window-settings'),
    'WindowSettings',
);
const DiscordSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/discord-settings'),
    'DiscordSettings',
);
const RemoteSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/remote-settings'),
    'RemoteSettings',
);
const PasswordSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/password-settings'),
    'PasswordSettings',
);
const PeerSyncSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/peer-sync-settings'),
    'PeerSyncSettings',
);
const ConnectDiagnosticsSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/connect/connect-diagnostics-settings'),
    'ConnectDiagnosticsSettings',
);
const ConnectWizardSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/connect/connect-wizard'),
    'ConnectWizard',
);
const OfflineMediaSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/connect/offline-media-settings'),
    'OfflineMediaSettings',
);

// Advanced
const UpdateSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/update-settings'),
    'UpdateSettings',
);
const ServerInfoSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/server-info-widget'),
    'ServerInfoWidget',
);
const JellyfinServerActionsSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/jellyfin-server-actions'),
    'JellyfinServerActions',
);
const MobileOverridesSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/mobile-overrides-settings'),
    'MobileOverridesSettings',
);
const ExportImportSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/export-import-settings'),
    'ExportImportSettings',
);
const LoggerSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/logger-settings'),
    'LoggerSettings',
);
const RemoteDebugSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/remote-debug-settings'),
    'RemoteDebugSettings',
);
const CacheSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/window/cache-settngs'),
    'CacheSettings',
);
const LibrarySyncSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/library-sync-settings'),
    'LibrarySyncSettings',
);
const StylesSubpage = lazyDefault(
    () => import('/@/renderer/features/settings/components/advanced/styles-settings'),
    'StylesSettings',
);

export const SETTINGS_SUBPAGES: Record<string, SubpageDef[]> = {
    advanced: [
        {
            Component: UpdateSubpage,
            description: (t) =>
                t('page.setting.updateDescription', {
                    defaultValue: 'Automatic updates from GitHub releases.',
                }),
            Icon: RiRefreshLine,
            id: 'updates',
            label: (t) => t('page.setting.updates', { defaultValue: 'Updates' }),
            // Mirrors UpdateSettings' own isHidden, so the page is never empty.
            visible: () => isElectron() && !window.api?.utils?.disableAutoUpdates?.(),
        },
        {
            Component: ServerInfoSubpage,
            description: (t) =>
                t('page.setting.serverInfoDescription', {
                    defaultValue: 'Connected server diagnostics.',
                }),
            Icon: RiServerLine,
            id: 'server-info',
            label: (t) => t('page.setting.serverInfo', { defaultValue: 'Server info' }),
        },
        {
            Component: JellyfinServerActionsSubpage,
            description: (t) =>
                t('page.setting.jellyfinActionsDescription', {
                    defaultValue: 'Library rescan and other server-side actions.',
                }),
            Icon: RiSlideshowLine,
            id: 'jellyfin-actions',
            label: (t) => t('page.setting.jellyfinActions', { defaultValue: 'Jellyfin actions' }),
            visible: (server) => server?.type === 'jellyfin' && Boolean(server?.isAdmin),
        },
        {
            Component: StylesSubpage,
            description: (t) =>
                t('page.setting.customCssDescription', {
                    defaultValue: 'User stylesheet for power-users.',
                }),
            Icon: RiPaletteLine,
            id: 'custom-css',
            label: (t) => t('page.setting.customCss', { defaultValue: 'Custom CSS' }),
        },
        {
            Component: MobileOverridesSubpage,
            description: (t) =>
                t('page.setting.mobileOverridesDescription', {
                    defaultValue: 'Force mobile shell on desktop and similar overrides.',
                }),
            Icon: RiArrowUpDownLine,
            id: 'mobile-overrides',
            label: (t) => t('page.setting.mobileOverrides', { defaultValue: 'Mobile overrides' }),
        },
        {
            Component: ExportImportSubpage,
            description: (t) =>
                t('page.setting.exportImportDescription', {
                    defaultValue: 'Backup and restore settings.',
                }),
            Icon: RiFileTransferLine,
            id: 'export-import',
            label: (t) => t('page.setting.exportImport', { defaultValue: 'Import/export' }),
        },
        {
            Component: LoggerSubpage,
            description: (t) =>
                t('page.setting.loggerDescription', {
                    defaultValue: 'Log verbosity (debugging only).',
                }),
            Icon: RiFileList3Line,
            id: 'logger',
            label: (t) => t('page.setting.logger', { defaultValue: 'Logs' }),
        },
        {
            Component: RemoteDebugSubpage,
            description: (t) =>
                t('page.setting.remoteDebugDescription', {
                    defaultValue:
                        'Stream logs to a developer machine, which can also run commands in the app.',
                }),
            Icon: RiBugLine,
            id: 'remote-debug',
            label: (t) => t('page.setting.remoteDebug', { defaultValue: 'Remote debug' }),
        },
        {
            Component: CacheSubpage,
            description: (t) =>
                t('page.setting.cacheDescription', {
                    defaultValue: 'Clear cached library data and saved images.',
                }),
            Icon: RiDatabase2Line,
            id: 'cache',
            label: (t) => t('page.setting.cache', { defaultValue: 'Cache' }),
        },
        {
            Component: TerminalAccessNote,
            description: (t) =>
                t('page.setting.touchOnlyHelpDescription', {
                    defaultValue: 'Where to look on a phone that has no keyboard.',
                }),
            Icon: RiAlertLine,
            id: 'touch-only-help',
            label: (t) => t('page.setting.touchOnlyHelp', { defaultValue: 'Touch-only help' }),
            visible: isTouchOnly,
        },
    ],
    connect: [
        {
            Component: ConnectWizardSubpage,
            description: (t) =>
                t('page.setting.connectWizardDescription', {
                    defaultValue:
                        'Step-by-step setup for Jellyfin Connect remote-play and peer MQTT sync.',
                }),
            Icon: RiMagicLine,
            id: 'wizard',
            label: (t) => t('page.setting.connectWizard', { defaultValue: 'Setup wizard' }),
        },
        {
            Component: PeerSyncSubpage,
            description: (t) =>
                t('page.setting.peerSyncDescription', {
                    defaultValue: 'Low-latency direct sync between Feishin instances over MQTT.',
                }),
            Icon: RiBroadcastLine,
            id: 'peer-sync',
            label: (t) => t('page.setting.peerSync', { defaultValue: 'Jellyfin Connect (MQTT)' }),
        },
        {
            Component: LibrarySyncSubpage,
            description: (t) =>
                t('page.setting.librarySyncDescription', {
                    defaultValue: 'Local-first cache for the Jellyfin library.',
                }),
            Icon: RiDatabase2Line,
            id: 'library-sync',
            label: (t) => t('page.setting.librarySync', { defaultValue: 'Library sync' }),
            visible: (server) => server?.type === 'jellyfin',
        },
        {
            Component: OfflineMediaSubpage,
            description: (t) =>
                t('page.setting.offlineMediaDescription', {
                    defaultValue: 'Download albums and playlists for offline playback.',
                }),
            Icon: RiDownloadLine,
            id: 'offline-media',
            label: (t) =>
                t('page.setting.offlineMedia.title', { defaultValue: 'Offline downloads' }),
            visible: (server) => server?.type === 'jellyfin',
        },
        {
            Component: ConnectDiagnosticsSubpage,
            description: (t) =>
                t('page.setting.connectDiagnosticsDescription', {
                    defaultValue:
                        'Live transport, peer presence, recent commands, and round-trip latency.',
                }),
            Icon: RiPulseLine,
            id: 'diagnostics',
            label: (t) => t('page.setting.connectDiagnostics', { defaultValue: 'Diagnostics' }),
        },
        {
            Component: RemoteSubpage,
            description: (t) =>
                t('page.setting.remoteDescription', {
                    defaultValue: 'Companion web remote on the LAN.',
                }),
            Icon: RiRemoteControlLine,
            id: 'remote',
            label: (t) => t('page.setting.remote', { defaultValue: 'Remote control' }),
            visible: () => isElectron(),
        },
    ],
    general: [
        {
            Component: ApplicationSubpage,
            description: (t) =>
                t('page.setting.applicationDescription', {
                    defaultValue: 'Language, behavior, system integrations.',
                }),
            Icon: RiSettings4Line,
            id: 'application',
            keywords: () => [
                'setting.language',
                'setting.fontType',
                'setting.font',
                'setting.confirmQueueChanges',
                'setting.homeFeelingLucky',
                'setting.homeGreetingVisible',
                'setting.albumBackground',
                'setting.albumBackgroundBlur',
                'setting.artistBackground',
                'setting.artistBackgroundBlur',
                'setting.imageAspectRatio',
                'setting.sidePlayQueueStyle',
                'setting.sidePlayQueueLayout',
                'setting.showFavorites',
                'setting.showRatings',
                'setting.showRatingBadge',
                'setting.gridCardSize',
                'setting.gridGap',
                'setting.gridCardCornerRadius',
                'setting.gridMetadataRows',
                'setting.blurExplicitImages',
                'setting.imagePlaceholderPriority',
                'setting.enableGridMultiSelect',
                'setting.playerbarOpenDrawer',
                'setting.fullscreenAutoOpenTimeout',
                'setting.autosave',
                'setting.autosaveCount',
                'setting.artistPageDiscographyButtons',
                'setting.artistPageArtistRadio',
                'setting.artistPageGenres',
                'setting.artistPageExternalLinks',
                ...(isElectron()
                    ? ['setting.customFontPath', 'setting.zoom', 'setting.savePlayQueue']
                    : []),
            ],
            label: (t) => t('page.setting.application', { defaultValue: 'Application' }),
        },
        {
            Component: ThemeSubpage,
            description: (t) =>
                t('page.setting.themeDescription', {
                    defaultValue: 'Light / dark themes, accent color, custom themes.',
                }),
            Icon: RiPaletteLine,
            id: 'theme',
            keywords: () => [
                'setting.useSystemTheme',
                'setting.theme',
                'setting.themeDark',
                'setting.themeLight',
                'setting.accentColor',
                'setting.useThemeAccentColor',
                'setting.useThemePrimaryShade',
                'setting.primaryShade',
                'setting.customThemes',
            ],
            label: (t) => t('page.setting.theme', { defaultValue: 'Theme & fonts' }),
        },
        {
            Component: SidebarSubpage,
            description: (t) =>
                t('page.setting.sidebarDescription', {
                    defaultValue: 'Sidebar layout and pinned items.',
                }),
            Icon: RiLayoutLeftLine,
            id: 'sidebar',
            keywords: () => [
                'setting.sidebarBottomSection',
                'setting.mobilePlayerbarNavButtons',
                'setting.sidebarPlaylistListFilterRegex',
                'setting.sidebarPlaylistSorting',
                'setting.sidebarPlaylistMode',
                'setting.sidebarPlaylistFolders',
                'setting.sidebarPlaylistFolderSeparator',
                'setting.sidebarPlaylistFolderView',
                'setting.sidebarPlaylistFolderTreeIndent',
                'setting.sidebarPlaylistFolderTreeLineColor',
                'setting.sidebarCollapsedNavigation',
                'setting.showQueueInSidebar',
                'setting.showLyricsInSidebar',
                'setting.showVisualizerInSidebar',
                'setting.combinedLyricsAndVisualizer',
            ],
            label: (t) => t('page.setting.sidebar', { defaultValue: 'Sidebar' }),
        },
        {
            Component: ControlSubpage,
            description: (t) =>
                t('page.setting.controlsDescription', {
                    defaultValue: 'Player bar layout, transport buttons.',
                }),
            Icon: RiGamepadLine,
            id: 'controls',
            keywords: () => [
                'setting.buttonSize',
                'setting.showSkipButtons',
                'setting.skipDuration',
                'setting.playButtonBehavior',
                'setting.upNextQueue',
                'setting.followCurrentSong',
                'setting.queueInPlaybackOrder',
                'setting.showFilesystemNameForFolders',
                'setting.showFilesystemNameForAlbums',
                'setting.sidebarImageEnabled',
                'setting.artistRadioCount',
                'setting.volumeWheelStep',
                'setting.volumeWidth',
                'setting.showPlaybarYearChip',
                'setting.microtonalPitchControls',
            ],
            label: (t) => t('page.setting.controls', { defaultValue: 'Controls' }),
        },
        {
            Component: FullscreenPlayerSubpage,
            description: (t) =>
                t('page.setting.fullscreenPlayerDescription', {
                    defaultValue: 'Which track details show, and in what order.',
                }),
            Icon: RiTv2Line,
            id: 'fullscreen-player',
            keywords: () => ['setting.playerItemConfiguration'],
            label: (t) => t('page.setting.fullscreenPlayer', { defaultValue: 'Fullscreen player' }),
        },
        {
            Component: TrackmapSubpage,
            description: (t) =>
                t('page.setting.trackmapDescription', {
                    defaultValue: 'Behind-the-music spectrum visual under the mini player.',
                }),
            Icon: RiPulseLine,
            id: 'trackmap',
            label: (t) => t('page.setting.trackmap', { defaultValue: 'Trackmap' }),
        },
        {
            Component: ArtResolutionSubpage,
            description: (t) =>
                t('page.setting.artResolutionDescription', {
                    defaultValue: 'Cover-art image quality per surface.',
                }),
            Icon: RiEyeLine,
            id: 'art-resolution',
            label: (t) => t('page.setting.artResolution', { defaultValue: 'Cover art quality' }),
        },
        {
            Component: ExternalLinksSubpage,
            description: (t) =>
                t('page.setting.externalLinksDescription', {
                    defaultValue: 'Service links on album and artist pages.',
                }),
            Icon: RiExternalLinkLine,
            id: 'external-links',
            keywords: () => [
                'setting.genresDisplay',
                'setting.socialLinksDisplay',
                'setting.externalLinks',
                'setting.lastfm',
                'setting.listenbrainz',
                'setting.musicbrainz',
                'setting.qobuz',
                'setting.spotify',
                'setting.nativeSpotify',
            ],
            label: (t) => t('page.setting.externalLinks', { defaultValue: 'External links' }),
        },
    ],
    home: [
        {
            Component: HomeSubpage,
            description: (t) =>
                t('page.setting.homeDescription', {
                    defaultValue: 'What sections appear on the home page.',
                }),
            Icon: RiHomeLine,
            id: 'home',
            label: (t) => t('page.setting.home', { defaultValue: 'Home sections' }),
        },
    ],
    hotkeys: [
        {
            Component: WindowHotkeySubpage,
            description: (t) =>
                t('page.setting.windowHotkeysDescription', {
                    defaultValue: 'OS-level global hotkeys.',
                }),
            Icon: RiKey2Line,
            id: 'window-hotkeys',
            label: (t) => t('page.setting.windowHotkeysTab', { defaultValue: 'Global hotkeys' }),
            visible: () => isElectron(),
        },
        {
            Component: MediaSessionSubpage,
            description: (t) =>
                t('page.setting.mediaSessionDescription', {
                    defaultValue: 'OS media keys + headphone remote.',
                }),
            Icon: RiPulseLine,
            id: 'media-session',
            label: (t) => t('page.setting.mediaSession', { defaultValue: 'Media keys' }),
            visible: () => isElectron() && !isLinuxDesktop(),
        },
        {
            Component: HotkeyManagerSubpage,
            description: (t) =>
                t('page.setting.hotkeyManagerDescription', {
                    defaultValue: 'Per-action keyboard shortcuts.',
                }),
            Icon: RiCommandLine,
            id: 'hotkey-manager',
            label: (t) => t('page.setting.hotkeyManager', { defaultValue: 'Bindings' }),
        },
    ],
    library: [
        {
            Component: ScrobbleSubpage,
            description: (t) =>
                t('page.setting.scrobbleDescription', {
                    defaultValue: 'Scrobble thresholds and song notifications.',
                }),
            Icon: RiThumbUpLine,
            id: 'scrobble',
            keywords: () => [
                'setting.scrobble',
                'setting.scrobbleMinimumMode',
                'setting.minimumScrobblePercentage',
                'setting.minimumScrobbleSeconds',
                'setting.notify',
            ],
            label: (t) => t('page.setting.scrobble', { defaultValue: 'Scrobbling' }),
        },
        {
            Component: LyricsSubpage,
            description: (t) =>
                t('page.setting.lyricsDescription', {
                    defaultValue: 'Auto-scroll, furigana / romaji, providers, offsets.',
                }),
            Icon: RiMicLine,
            id: 'lyrics',
            keywords: () => [
                'setting.followLyric',
                'setting.enableFurigana',
                'setting.enableRomaji',
                ...(isElectron()
                    ? [
                          'setting.preferLocalLyrics',
                          'setting.lyricFetch',
                          'setting.lyricFetchProvider',
                          'setting.neteaseTranslation',
                          'setting.skipNeteasePlaceholders',
                          'setting.lyricOffset',
                          'setting.translationTargetLanguage',
                          'setting.translationApiProvider',
                          'setting.translationApiKey',
                          'setting.enableAutoTranslation',
                      ]
                    : []),
            ],
            label: (t) => t('page.setting.lyrics', { defaultValue: 'Lyrics' }),
        },
        {
            Component: ArtistSubpage,
            description: (t) =>
                t('page.setting.artistDescription', {
                    defaultValue: 'Layout and metadata shown on artist pages.',
                }),
            Icon: RiAccountBoxLine,
            id: 'artist',
            label: (t) => t('page.setting.artist', { defaultValue: 'Artist page' }),
        },
        {
            Component: PathSubpage,
            description: (t) =>
                t('page.setting.pathDescription', {
                    defaultValue: 'Local download / cache directories.',
                }),
            Icon: RiFolderLine,
            id: 'paths',
            label: (t) => t('page.setting.paths', { defaultValue: 'Paths' }),
            visible: () => isElectron(),
        },
        {
            Component: QueryBuilderSubpage,
            description: (t) =>
                t('page.setting.queryBuilderDescription', {
                    defaultValue: 'Smart-playlist query builder defaults.',
                }),
            Icon: RiBracesLine,
            id: 'query-builder',
            label: (t) => t('page.setting.queryBuilder', { defaultValue: 'Smart playlists' }),
            visible: (server) => hasFeature(server ?? null, ServerFeature.PLAYLISTS_SMART),
        },
    ],
    playback: [
        {
            Component: AudioSubpage,
            description: (t) =>
                t('page.setting.audioDescription', {
                    defaultValue: 'Engine, web audio, audio device.',
                }),
            Icon: RiVolumeUpLine,
            id: 'audio',
            keywords: () => [
                'setting.audioFadeOnStatusChange',
                'setting.webAudio',
                'setting.preservePitch',
                'setting.jellyfinRemoteControl',
                ...(isElectron() ? ['setting.audioPlayer', 'setting.audioDevice'] : []),
            ],
            label: (t) => t('page.setting.audio', { defaultValue: 'Audio' }),
        },
        {
            Component: MpvSubpage,
            description: (t) =>
                t('page.setting.mpvDescription', {
                    defaultValue: 'MPV engine parameters and extras.',
                }),
            Icon: RiPlayCircleLine,
            id: 'mpv',
            keywords: () => [
                'setting.mpvExecutablePath',
                'setting.mpvExtraParameters',
                'setting.gaplessAudio',
                'setting.sampleRate',
                'setting.audioExclusiveMode',
            ],
            label: (t) => t('page.setting.mpv', { defaultValue: 'MPV' }),
            visible: () => isElectron(),
        },
        {
            Component: ReplayGainSubpage,
            description: (t) =>
                t('page.setting.replayGainDescription', {
                    defaultValue: 'Volume leveling from track and album tags.',
                }),
            Icon: RiVolumeDownLine,
            id: 'replay-gain',
            keywords: () => [
                'setting.replayGainMode',
                'setting.replayGainPreamp',
                'setting.replayGainClipping',
                'setting.replayGainFallback',
            ],
            label: () => 'ReplayGain',
            // Applied by mpv and by the Web Audio player
            visible: () => isElectron() || 'AudioContext' in window,
        },
        {
            Component: TranscodeSubpage,
            description: (t) =>
                t('page.setting.transcodeDescription', {
                    defaultValue: 'Server-side transcoding profiles + bitrate.',
                }),
            Icon: RiExchangeLine,
            id: 'transcode',
            label: (t) => t('page.setting.transcode', { defaultValue: 'Transcoding' }),
        },
        {
            Component: PlayerFilterSubpage,
            description: (t) =>
                t('page.setting.filtersDescription', {
                    defaultValue: 'Hide songs from the queue by rule.',
                }),
            Icon: RiEqualizerLine,
            id: 'filters',
            label: (t) => t('page.setting.filters', { defaultValue: 'Filters' }),
        },
        {
            Component: EqSubpage,
            description: (t) =>
                t('page.setting.equalizerDescription', {
                    defaultValue: 'Graphic EQ and dynamic range compressor.',
                }),
            Icon: RiSoundModuleLine,
            id: 'equalizer',
            label: (t) => t('setting.equalizer'),
        },
        {
            Component: AutoDjSubpage,
            description: (t) =>
                t('page.setting.autoDjDescription', {
                    defaultValue: 'Background queue extension via similar tracks.',
                }),
            Icon: RiEqualizer2Line,
            id: 'auto-dj',
            keywords: () => [
                'setting.autoDJ_itemCount',
                'setting.autoDJ_mode',
                'setting.autoDJ_songStrategy',
                'setting.autoDJ_albumStrategy',
                'setting.autoDJ_timing',
                'setting.autoDJ_allowDuplicates',
                'setting.autoDJ_onlySimilar',
            ],
            label: (t) => t('page.setting.autoDj', { defaultValue: 'Auto DJ' }),
        },
        {
            Component: PrefetchSubpage,
            description: (t) =>
                t('page.setting.prefetchDescription', {
                    defaultValue: 'Prefetch sidebar albums and upcoming lyrics.',
                }),
            Icon: RiDownloadLine,
            id: 'prefetch',
            keywords: () => [
                'setting.prefetchSidebarAlbums',
                'setting.prefetchUpcomingLyrics',
                'setting.prefetchUpcomingLyricsCount',
            ],
            label: (t) => t('page.setting.prefetch', { defaultValue: 'Prefetch' }),
        },
    ],
    window: [
        {
            Component: WindowSubpage,
            description: (t) =>
                t('page.setting.windowDescription', {
                    defaultValue: 'Native chrome, tray icon, startup.',
                }),
            Icon: RiWindowLine,
            id: 'window',
            keywords: () => [
                'setting.windowBarTrackinfo',
                ...(isElectron()
                    ? [
                          'setting.windowBarStyle',
                          'setting.trayEnabled',
                          'setting.minimizeToTray',
                          'setting.exitToTray',
                          'setting.startMinimized',
                          'setting.preventSleepOnPlayback',
                          'setting.preventSuspendOnPlayback',
                      ]
                    : []),
            ],
            label: (t) => t('page.setting.window', { defaultValue: 'Window' }),
        },
        {
            Component: DiscordSubpage,
            description: (t) =>
                t('page.setting.discordDescription', {
                    defaultValue: 'Rich Presence integration.',
                }),
            Icon: RiDiscordLine,
            id: 'discord',
            label: (t) => t('page.setting.discord', { defaultValue: 'Discord' }),
            visible: () => isElectron(),
        },
        {
            Component: PasswordSubpage,
            description: (t) =>
                t('page.setting.passwordDescription', {
                    defaultValue: 'OS keychain credential storage.',
                }),
            Icon: RiKey2Line,
            id: 'password',
            label: (t) => t('page.setting.password', { defaultValue: 'Keychain' }),
            visible: () => isLinuxDesktop(),
        },
    ],
};

// Touch-only help subpage: explains which keyboard-bound features are
// unavailable on phones. Muted theme text so it stays legible on light themes.
function TerminalAccessNote() {
    const { t } = useTranslation();
    return (
        <Text isMuted py="md">
            {t('page.setting.touchOnlyHelpBody')}
        </Text>
    );
}
