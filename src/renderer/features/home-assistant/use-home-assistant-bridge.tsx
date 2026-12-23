// Lifecycle hook for the Home Assistant MQTT bridge. Starts the dedicated HA
// client from the broker config in the peerSync settings slice + the signed-in
// user, and restarts it when any of those change. Gated on
// `homeAssistant.enabled` AND a configured broker — independent of
// `peerSync.enabled`. Mounted (lazily) from audio-players alongside the
// peer-sync hook.

import { useEffect } from 'react';

import { startHaClient, stopHaClient } from './ha-mqtt-client';

import { useCurrentServer } from '/@/renderer/store/auth.store';
import { usePeerSyncSettings } from '/@/renderer/store/settings.store';
import { useDebouncedValue } from '/@/shared/hooks/use-debounced-value';

export const useHomeAssistantBridge = (): void => {
    const peerSync = usePeerSyncSettings();
    const server = useCurrentServer();

    const enabled = peerSync.homeAssistant?.enabled === true;
    // The settings field writes every keystroke, and each change reconnects.
    const [deviceName = ''] = useDebouncedValue(peerSync.homeAssistant?.deviceName, 1500);
    const brokerUrl = peerSync.brokerUrl?.trim() ?? '';
    const { brokerPassword, brokerUsername, peerId, transport } = peerSync;
    // Mirror the peer-sync hook's room identity: the namespace is the Jellyfin
    // user id and the broker auth password is the username (the persisted
    // `peerSync.roomKey` is vestigial and always ''), unless a
    // peerSync.roomKeyOverride replaces both.
    const roomKeyOverride = peerSync.roomKeyOverride?.trim() || '';
    const roomKey = roomKeyOverride || (server?.username ?? '');
    const userId = roomKeyOverride || (server?.userId ?? '');

    useEffect(() => {
        if (!enabled || !brokerUrl || !userId) {
            stopHaClient();
            return;
        }
        startHaClient({
            brokerPassword,
            brokerUrl,
            brokerUsername,
            deviceName,
            peerId,
            roomKey,
            transport,
            userId,
        });
        // No cleanup: startHaClient replaces the previous session itself, and
        // stopping here would remove the device from Home Assistant every time.
    }, [
        enabled,
        deviceName,
        brokerUrl,
        brokerUsername,
        brokerPassword,
        roomKey,
        transport,
        peerId,
        userId,
    ]);

    useEffect(() => () => stopHaClient(), []);
};

export const HomeAssistantHook = (): null => {
    useHomeAssistantBridge();
    return null;
};
