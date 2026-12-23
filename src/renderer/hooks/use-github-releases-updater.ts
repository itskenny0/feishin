import type { TFunction } from 'i18next';

import { openConfirmModal } from '@mantine/modals';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import isElectron from 'is-electron';
import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import packageJson from '../../../package.json';

import { GITHUB_REPO, parseVersionFromTag } from '/@/renderer/hooks/use-github-releases';
import { useAppStore } from '/@/renderer/store';
import { isNewerVersion } from '/@/renderer/utils/is-newer-version';
import { toast } from '/@/shared/components/toast/toast';

/**
 * Polls the fork's GitHub releases for a newer build than what's running and
 * pops a one-shot toast offering a download.
 *
 * Electron has its own electron-updater path (feed pointed at this fork);
 * Capacitor Android and web/PWA use this hook. The toast's "Install" action
 * triggers the APK download via a synthesised <a download> click, which the
 * Android WebView's download manager hands off to the system package
 * installer. On non-Android we open the release page so the user can pick
 * the right binary.
 *
 * Versions look like:
 *   - package.json after CI rewrite: "1.11.0-itskenny0-2026-05-21bb"
 *   - git tag for the same release:  "v1.11.0-itskenny0-2026.05.21bb"
 */

const REPO = 'itskenny0/feishin';
const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DISMISSED_KEY = 'feishin-github-update-dismissed-tag';
const QUERY_KEY = ['feishin-github-releases-updater'] as const;

interface GithubRelease {
    assets: GithubReleaseAsset[];
    body: string;
    html_url: string;
    name: string;
    tag_name: string;
}

interface GithubReleaseAsset {
    browser_download_url: string;
    name: string;
}

const fetchLatestRelease = async (): Promise<GithubRelease | null> => {
    try {
        const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
            headers: { Accept: 'application/vnd.github+json' },
        });
        if (!res.ok) return null;
        return (await res.json()) as GithubRelease;
    } catch {
        return null;
    }
};

const isAndroidWebView = (): boolean => {
    if (typeof navigator === 'undefined') return false;
    return /android/i.test(navigator.userAgent);
};

/**
 * Force-trigger a download for the given URL by synthesising an anchor
 * click. On Capacitor Android this hands off to the WebView's download
 * manager, which Android then routes to the system package installer for
 * .apk MIME types. On other platforms the browser handles it as a normal
 * download (or follows the link to the release page).
 */
const triggerDownload = (url: string, filename?: string): void => {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.rel = 'noopener noreferrer';
    anchor.target = '_blank';
    if (filename) anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
};

const pickDownloadTarget = (
    release: GithubRelease,
): { filename?: string; isApk: boolean; url: string } => {
    const apkAsset = release.assets.find((a) => a.name.toLowerCase().endsWith('.apk'));
    if (isAndroidWebView() && apkAsset) {
        return { filename: apkAsset.name, isApk: true, url: apkAsset.browser_download_url };
    }
    return { isApk: false, url: release.html_url };
};

const dismissTag = (tag: string) => {
    try {
        localStorage.setItem(DISMISSED_KEY, tag);
    } catch {
        // ignore
    }
};

const showUpdateToast = (t: TFunction, release: GithubRelease) => {
    const latestTag = release.tag_name;
    const target = pickDownloadTarget(release);

    toast.info({
        autoClose: false,
        // Stable id → a newer release REPLACES the existing toast instead of
        // stacking a second persistent one (the wrapper hides-before-show
        // for id'd toasts). Short message so the toast stays small - the long
        // version tag used to wrap to half the screen.
        id: 'github-update-available',
        message: target.isApk
            ? t('common.updateAvailableBodyApk')
            : t('common.updateAvailableBodyRelease'),
        onClick: () => {
            // Confirm before downloading: tapping the toast body used to
            // launch the OS installer immediately, so a mis-tap (aiming for
            // the ✕) yanked the user out of the app. Gate it behind an
            // explicit Install/Later choice.
            openConfirmModal({
                children: target.isApk
                    ? t('common.updateConfirmBodyApk', { tag: latestTag })
                    : t('common.updateConfirmBodyRelease', { tag: latestTag }),
                labels: {
                    cancel: t('common.later'),
                    confirm: target.isApk ? t('common.install') : t('common.open'),
                },
                onConfirm: () => {
                    triggerDownload(target.url, target.filename);
                    dismissTag(latestTag);
                },
                title: t('common.updateAvailable', { defaultValue: 'Update available' }),
            });
        },
        onClose: () => dismissTag(latestTag),
        title: t('common.updateAvailable', { defaultValue: 'Update available' }),
    });
};

/**
 * Hook used by the AppEffects layer: arms the background polling and pops
 * a toast when a newer release is detected.
 */
export const useGithubReleasesUpdater = () => {
    const { t } = useTranslation();
    const currentVersion = packageJson.version;
    const shownForRef = useRef<null | string>(null);
    const setLatestVersion = useAppStore((state) => state.actions.setLatestVersion);

    // Skip in Vite dev mode (the bare package.json version is always older
    // than any release tag) and in Electron (electron-updater handles it).
    const isEnabled = !isElectron() && !import.meta.env.DEV;

    const { data } = useQuery({
        enabled: isEnabled,
        queryFn: fetchLatestRelease,
        queryKey: [...QUERY_KEY, currentVersion],
        refetchInterval: POLL_INTERVAL_MS,
        // Leave this off so the poll only fires while the app is foreground.
        // Capacitor Android puts the WebView into Doze when backgrounded —
        // a background refetch then both wastes battery AND racks up
        // throttled GitHub API hits that never reach the user. Foreground
        // polling at 6h intervals + the manual "Check for updates" path is
        // plenty for surfacing new releases.
        refetchIntervalInBackground: false,
        refetchOnWindowFocus: false,
        staleTime: POLL_INTERVAL_MS / 2,
    });

    useEffect(() => {
        if (!data || !isEnabled) return;
        const latestTag = data.tag_name;
        // Feeds the "new version available" button, which links to GITHUB_REPO.
        // On a self-built version without the fork suffix that is upstream,
        // where this tag does not exist.
        if (GITHUB_REPO === REPO) setLatestVersion(parseVersionFromTag(latestTag));
        if (!isNewerVersion(latestTag, currentVersion)) return;
        if (shownForRef.current === latestTag) return;
        shownForRef.current = latestTag;
        try {
            if (localStorage.getItem(DISMISSED_KEY) === latestTag) return;
        } catch {
            // ignore
        }

        showUpdateToast(t, data);
    }, [data, currentVersion, isEnabled, setLatestVersion, t]);
};

/**
 * Imperative controls for the GitHub-releases updater. Exposed for any UI
 * surface that wants a manual "Check for updates" button (mobile drawer,
 * settings entry, etc.) — re-invalidates the cached query so the next
 * usage of `useGithubReleasesUpdater` re-fetches and the auto-toast fires
 * if there's a newer release; and exposes `installLatest` for callers that
 * want to immediately stage the most recent release for install (regardless
 * of whether it's newer than the running build — useful for "re-download
 * latest" / repair flows).
 */
export const useGithubReleasesUpdaterControls = () => {
    const queryClient = useQueryClient();
    const { t } = useTranslation();
    const currentVersion = packageJson.version;

    const checkNow = useCallback(async () => {
        toast.info({
            autoClose: 3000,
            message: t('common.checkingForUpdates', {
                defaultValue: 'Checking for updates…',
            }),
        });
        // Refresh the poller's cache, then answer from the fresh data. The
        // update toast is shown here too: the poller only announces a tag
        // once (never after a dismiss), so relying on it left a manual check
        // silent exactly when an update was available.
        await queryClient.invalidateQueries({ queryKey: QUERY_KEY });
        const fresh =
            queryClient.getQueryData<GithubRelease | null>([...QUERY_KEY, currentVersion]) ??
            (await fetchLatestRelease());
        if (!fresh) {
            toast.warn({
                message: t('common.updateCheckFailed', {
                    defaultValue: 'Could not reach the update server.',
                }),
            });
            return;
        }
        if (isNewerVersion(fresh.tag_name, currentVersion)) {
            showUpdateToast(t, fresh);
            return;
        }
        toast.success({
            message: t('common.upToDate', {
                defaultValue: 'You are on the latest version ({{tag}}).',
                tag: fresh.tag_name,
            }),
        });
    }, [queryClient, t, currentVersion]);

    const installLatest = useCallback(async () => {
        const release = await fetchLatestRelease();
        if (!release) {
            toast.warn({
                message: t('common.updateCheckFailed', {
                    defaultValue: 'Could not reach the update server.',
                }),
            });
            return;
        }
        const target = pickDownloadTarget(release);
        triggerDownload(target.url, target.filename);
        toast.info({
            message: target.isApk
                ? t('common.installStartedApk')
                : t('common.installStartedRelease'),
        });
    }, [t]);

    return { checkNow, installLatest };
};
