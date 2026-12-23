// src/renderer/features/jellyfin-remote-target/hooks/use-remote-target.tsx
import { useShallow } from 'zustand/react/shallow';

import { useRemoteTargetStore } from '/@/renderer/features/jellyfin-remote-target/store/remote-target-store';

/**
 * The remote target without its `mirrored` payload. The mirror is a new object
 * on every poll or push frame, so selecting it here would re-render every
 * Connect button, pill and banner each time.
 */
export const useRemoteTarget = () =>
    useRemoteTargetStore(
        useShallow((s) => ({
            deviceId: s.targetDeviceId,
            deviceName: s.targetDeviceName,
            isRemote: s.targetDeviceId !== null,
            sessionId: s.sessionId,
            status: s.status,
        })),
    );
