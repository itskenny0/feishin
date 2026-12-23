// [sync-only] Mirrors library-sync AND offline-download progress onto the
// Electron taskbar/dock progress bar + a persistent OS notification while the
// window is backgrounded. The library sweep takes precedence; when it's idle
// but an offline download is running, that is surfaced instead.
//
// Android already drives its own foreground-service notification from the same
// cache-store `sweep` / `offlineSync` state (see features/sync-service/), and
// iOS has no equivalent, so this hook only does work in Electron — it no-ops
// everywhere else. It subscribes to the cache store and throttles IPC to the
// main process to ~1 Hz.

import isElectron from 'is-electron';
import { useEffect } from 'react';

import { useCacheStore } from '../store';

import i18n from '/@/i18n/i18n';

const ipc = isElectron() ? window.api?.ipc : null;
const THROTTLE_MS = 1000;

export const useSyncNotification = (): void => {
    useEffect(() => {
        if (!ipc) return undefined;

        let lastSentAt = 0;
        let wasActive = false;

        const push = (): void => {
            const { offlineSync, sweep } = useCacheStore.getState();
            if (!sweep && !offlineSync) {
                if (wasActive) {
                    wasActive = false;
                    ipc.send('sync-progress', { active: false });
                }
                return;
            }
            const now = Date.now();
            if (wasActive && now - lastSentAt < THROTTLE_MS) return;
            lastSentAt = now;
            wasActive = true;

            // The library sweep takes precedence; when it's idle but an offline
            // download is running, surface that instead.
            if (sweep) {
                const { done, total } = sweep.progress;
                const hasTotal = typeof total === 'number' && total > 0;
                const fraction = hasTotal ? Math.min(1, done / total) : -1;
                ipc.send('sync-progress', {
                    active: true,
                    fraction,
                    title: i18n.t(`page.home.syncChip.${sweep.entity}`, {
                        defaultValue: `Syncing ${sweep.entity}`,
                    }),
                });
                return;
            }

            const os = offlineSync!;
            const hasTotal = typeof os.total === 'number' && os.total > 0;
            const fraction =
                os.phase !== 'enumerating' && hasTotal && os.total
                    ? Math.min(1, os.done / os.total)
                    : -1;
            ipc.send('sync-progress', {
                active: true,
                fraction,
                title: i18n.t('page.setting.offlineMedia.downloading', {
                    defaultValue: 'Downloading {{name}}',
                    name: os.name,
                }),
            });
        };

        // Drive on store transitions; the store updates per page/blob so this
        // covers progress without a separate timer.
        const unsubscribe = useCacheStore.subscribe(push);
        push();

        return () => {
            unsubscribe();
            // Clear the progress bar / notification on unmount.
            ipc.send('sync-progress', { active: false });
        };
    }, []);
};
