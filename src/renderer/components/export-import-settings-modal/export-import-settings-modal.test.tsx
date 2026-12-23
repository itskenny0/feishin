// Importing a settings file validates the MIGRATED settings, so it must also
// apply the migrated settings. Applying the raw file merged old-version values
// (e.g. a null replayGainFallbackDB that a migration repairs) into the store.

import { Capacitor } from '@capacitor/core';
import { MantineProvider } from '@mantine/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExportImportSettingsModal } from '/@/renderer/components/export-import-settings-modal/export-import-settings-modal';

const setSettings = vi.fn();
let file: Record<string, unknown>;

const importFile = (contents: Record<string, unknown>) => {
    file = contents;
    render(
        <MantineProvider>
            <ExportImportSettingsModal />
        </MantineProvider>,
    );
    fireEvent.click(screen.getByText('pick'));
    fireEvent.click(screen.getByRole('button'));
};

beforeEach(() => {
    setSettings.mockClear();
});

vi.mock('i18next', () => ({ t: (key: string) => key }));

vi.mock('/@/renderer/store', () => ({
    migrateSettings: (settings: Record<string, unknown>) => ({ ...settings, migrated: true }),
    useSettingsForExport: () => ({ version: 2 }),
    useSettingsStoreActions: () => ({ setSettings }),
    ValidationSettingsStateSchema: { safeParse: () => ({ success: true }) },
}));
vi.mock('/@/renderer/components/settings-diff-visualiser/settings-diff-visualiser', () => ({
    DiffVisualiser: () => null,
}));
vi.mock('/@/shared/components/drag-drop-zone/drag-drop-zone', () => ({
    DragDropZone: ({ onItemSelected }: { onItemSelected: (contents: string) => void }) => (
        <button onClick={() => onItemSelected(JSON.stringify(file))}>pick</button>
    ),
}));

describe('ExportImportSettingsModal', () => {
    it('applies the migrated settings it validated, not the raw file', () => {
        importFile({ general: {}, version: 1 });

        expect(setSettings).toHaveBeenCalledWith({ general: {}, migrated: true });
    });

    // With the other device's peerId, both ignore each other's peer-sync messages as their own.
    it('does not take over the identity and cache state of the exporting device', () => {
        importFile({
            localCache: {
                android: { storageVolumeId: 'sd' },
                enabled: true,
                firstSyncComplete: { srv: {} },
                integrity: { lastSeen: 1 },
            },
            peerSync: { brokerUrl: 'ws://broker', enabled: true, peerId: 'other-device' },
            version: 1,
        });

        expect(setSettings.mock.calls).toEqual([
            [
                {
                    localCache: { enabled: true },
                    migrated: true,
                    peerSync: { brokerUrl: 'ws://broker', enabled: true },
                },
            ],
            // This install has no id yet, and peer sync needs one
            [{ peerSync: { peerId: expect.stringMatching(/.+/) } }],
        ]);
        expect(setSettings.mock.calls[1][0].peerSync.peerId).not.toBe('other-device');
    });

    it('accepts pasted settings where the export went to the clipboard', () => {
        cleanup();
        vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
        setSettings.mockClear();
        render(
            <MantineProvider>
                <ExportImportSettingsModal />
            </MantineProvider>,
        );
        fireEvent.change(screen.getByRole('textbox'), {
            target: { value: JSON.stringify({ general: {}, version: 1 }) },
        });
        fireEvent.click(screen.getByRole('button'));

        expect(setSettings).toHaveBeenCalledWith({ general: {}, migrated: true });
    });
});
