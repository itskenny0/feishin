// SyncGate — the top-level provider that blocks the authenticated app behind
// the first-full-sync dashboard. Mounted around the authenticated outlet
// (see router/app-outlet.tsx). When the gate verdict is `dashboard` it renders
// ONLY the blocking SyncDashboard (no routes, no player, no playback); when the
// verdict is `app` it renders its children (the normal app).
//
// Forced re-sync: the gate keys release off the PERSISTED per-server
// `firstSyncComplete` flag. An interrupted first sync never writes that flag,
// so on the next launch the gate re-enters the dashboard and the runner resumes
// the sweep from its Dexie checkpoints.

import type { ReactNode } from 'react';

import { useEffect, useMemo, useRef } from 'react';

import { useCacheStore } from '../store';
import { computeGateState, isLiveCompleteVerdict } from './gate-state';
import { StorageChoiceStep } from './storage-choice-step';
import { SyncDashboard } from './sync-dashboard';
import styles from './sync-gate.module.css';
import { useSyncRunner } from './use-sync-runner';

import { isAndroidNative } from '/@/renderer/cache/backends/volumes';
import { useKeepAwakeWhile } from '/@/renderer/hooks/use-android-native';
import { WindowBar } from '/@/renderer/layouts/window-bar';
import { useCurrentServerWithCredential } from '/@/renderer/store/auth.store';
import { useSettingsStore, useWindowBarStyle } from '/@/renderer/store/settings.store';
import { Platform } from '/@/shared/types/types';

const TAG = '[sync-gate]';
const NO_STATES = {};

interface SyncGateProps {
    children: ReactNode;
}

export const SyncGate = ({ children }: SyncGateProps) => {
    const server = useCurrentServerWithCredential();
    const enabled = useSettingsStore((s) => s.localCache?.enabled === true);
    const entityToggles = useSettingsStore((s) => s.localCache?.entities);
    const firstSyncComplete = useSettingsStore((s) => s.localCache?.firstSyncComplete);
    const setFirstSyncComplete = useSettingsStore((s) => s.actions.setFirstSyncComplete);
    const cacheAvailable = useCacheStore((s) => s.cacheAvailable);
    const activeServer = useCacheStore((s) => s.activeServer);
    const storedStates = useCacheStore((s) => s.hydrationStates);

    const serverId = server?.id;
    // Right after a server switch the store still describes the previous server.
    const hydrationStates =
        activeServer?.serverId === serverId && activeServer?.userId === server?.userId
            ? storedStates
            : NO_STATES;
    const persistedComplete = serverId ? firstSyncComplete?.[serverId] : undefined;

    const verdict = useMemo(
        () =>
            computeGateState({
                cacheAvailable,
                enabled,
                entityToggles,
                hydrationStates,
                persistedComplete,
                server: server ? { id: server.id, type: server.type, userId: server.userId } : null,
            }),
        [cacheAvailable, enabled, entityToggles, hydrationStates, persistedComplete, server],
    );

    // Trace verdict transitions (not every render).
    const lastShownRef = useRef<string | undefined>(undefined);
    useEffect(() => {
        const key = verdict.show === 'dashboard' ? 'dashboard' : `app:${verdict.reason}`;
        if (lastShownRef.current !== key) {
            lastShownRef.current = key;
            console.info(`${TAG} verdict`, { serverId, verdict: key });
        }
    }, [verdict, serverId]);

    // Promote a LIVE completion (all entities full) into the durable
    // per-server `firstSyncComplete` flag. Without this the gate only ever
    // releases via the volatile live signal: a background re-sync (or a fresh
    // `hydrate('full')`) flips each entity to `partial` as it sweeps, which
    // re-blocks the app and flaps the wizard into view every few seconds, in a
    // self-sustaining loop (re-block → runner remounts → hydrate → re-block).
    // Persisting on the first all-full makes the release permanent, so
    // subsequent verdicts short-circuit to `persisted-complete`.
    useEffect(() => {
        if (serverId && isLiveCompleteVerdict(verdict)) {
            console.info(`${TAG} promoting live-complete → persisted`, { serverId });
            setFirstSyncComplete(serverId, false);
        }
    }, [verdict, serverId, setFirstSyncComplete]);

    if (verdict.show === 'dashboard' && server) {
        return (
            <BlockingFlow
                key={server.id}
                onEscape={() => setFirstSyncComplete(server.id, true)}
                server={server}
            />
        );
    }

    // Released through "Continue anyway": keep working on the sync behind the
    // app, now and on later launches, until it is complete.
    const resumeInBackground =
        verdict.show === 'app' &&
        verdict.reason === 'persisted-complete' &&
        persistedComplete?.partial === true;

    return (
        <>
            {children}
            {resumeInBackground && server && <BackgroundResume key={server.id} server={server} />}
        </>
    );
};

const BackgroundResume = ({ server }: { server: Parameters<typeof useSyncRunner>[0] }) => {
    useSyncRunner(server, true);
    return null;
};

// On Android, offer a storage-location choice BEFORE the sync starts. The sync
// runner only mounts inside BlockingDashboard, so hydration does not begin until
// the user taps "Start sync" here. Non-Android platforms skip straight to the
// dashboard (isAndroidNative() is false). Gated on a persisted `storageOnboarded`
// flag so the prompt appears once, not on every resumed sync.
const BlockingFlow = ({
    onEscape,
    server,
}: {
    onEscape: () => void;
    server: Parameters<typeof useSyncRunner>[0];
}) => {
    const androidSlice = useSettingsStore((s) => s.localCache?.android);
    const setLocalCache = useSettingsStore((s) => s.actions.setLocalCache);
    const needsStorageChoice = isAndroidNative() && androidSlice?.storageOnboarded !== true;
    const windowBarStyle = useWindowBarStyle();

    return (
        <>
            {/* The app layout, which normally holds the window controls, is not
                mounted yet, and a custom window bar means a frameless window. */}
            {(windowBarStyle === Platform.WINDOWS || windowBarStyle === Platform.MACOS) && (
                <div className={styles.windowBar}>
                    <WindowBar />
                </div>
            )}
            {needsStorageChoice ? (
                <StorageChoiceStep
                    onStart={() =>
                        setLocalCache({ android: { ...androidSlice, storageOnboarded: true } })
                    }
                />
            ) : (
                <BlockingDashboard onEscape={onEscape} server={server} />
            )}
        </>
    );
};

// Inner component so `useSyncRunner` (which kicks off hydration + retries) only
// mounts while the gate is actually blocking. When the gate releases this
// unmounts, cancelling any pending retry timer.
const BlockingDashboard = ({
    onEscape,
    server,
}: {
    onEscape: () => void;
    server: Parameters<typeof useSyncRunner>[0];
}) => {
    const runner = useSyncRunner(server);
    // Keep the screen on for the whole blocking first sync so Doze can't freeze
    // the WebView (and the sweep) if the screen times out — the first sync then
    // completes unattended instead of stalling until the user wakes the device.
    useKeepAwakeWhile(true);
    return <SyncDashboard onContinueAnyway={onEscape} runner={runner} />;
};
