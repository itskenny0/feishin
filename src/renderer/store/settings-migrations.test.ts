/**
 * Settings-store migration coverage. Each test seeds a persisted
 * `store_settings` blob at an old version, imports the store fresh, and
 * asserts on the rehydrated state — the same path a real upgrade takes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const seed = (state: Record<string, unknown>, version: number) => {
    localStorage.setItem('store_settings', JSON.stringify({ state, version }));
};

const loadStore = async () => {
    vi.resetModules();
    const module = await import('/@/renderer/store/settings.store');
    return module.useSettingsStore;
};

// Each test re-imports the settings store from scratch (vi.resetModules +
// dynamic import of the full zod schema graph) — fast standalone but slow
// enough under full-suite worker contention to trip the default 5s timeout.
describe('settings migrations', { timeout: 20_000 }, () => {
    beforeEach(() => {
        localStorage.clear();
    });

    // The iPod-vs-phone MQTT discovery bug (device, 2026-06-10): the v48→49
    // wizard migration set onboarded=false for EVERY existing install,
    // including ones with peerSync.enabled=true and a configured broker.
    // Those installs keep their broker settings (UI looks configured) but
    // the subsystem mount gates on enabled && jellyfinRemoteEnabled &&
    // onboarded, so MQTT silently never boots again.
    it('grandfathers enabled peer-sync installs into onboarded', async () => {
        seed(
            {
                peerSync: {
                    brokerUrl: 'ws://192.168.0.10:1884',
                    enabled: true,
                    jellyfinRemoteEnabled: true,
                    onboarded: false,
                    peerId: 'abc123',
                },
            },
            61,
        );

        const store = await loadStore();
        expect(store.getState().peerSync.onboarded).toBe(true);
    });

    it('leaves never-enabled installs un-onboarded', async () => {
        seed(
            {
                peerSync: {
                    enabled: false,
                    onboarded: false,
                },
            },
            61,
        );

        const store = await loadStore();
        expect(store.getState().peerSync.onboarded).toBe(false);
    });

    // v62 preserved stale persisted order that the redesigned home had been
    // ignoring — honoring it reshuffled everyone's homepage (reported on
    // device, 2026-06-11). v63 resets to the canonical order once.
    it('resets home sections to canonical order (stale pre-redesign order)', async () => {
        seed(
            {
                general: {
                    homeItems: [
                        { disabled: true, id: 'recentlyPlayed' },
                        { disabled: false, id: 'libraryStats' }, // dead id
                        { disabled: false, id: 'random' },
                    ],
                },
            },
            61,
        );

        const store = await loadStore();
        const items = store.getState().general.homeItems;
        const ids = items.map((i) => i.id);
        expect(ids).not.toContain('libraryStats');
        expect(ids).toContain('quickPicks');
        expect(ids).toContain('pinned');
        // Canonical order with the lean default flags: pinned / quick picks /
        // recently played / most played / playlists on, the rest opt-in.
        expect(ids[0]).toBe('pinned');
        const enabled = items.filter((i) => !i.disabled).map((i) => i.id);
        expect(enabled).toEqual([
            'pinned',
            'quickPicks',
            'recentlyPlayed',
            'mostPlayed',
            'playlists',
        ]);
    });

    it('also resets v62-migrated blobs (order regression shipped in 0008)', async () => {
        seed(
            {
                general: {
                    homeItems: [
                        { disabled: false, id: 'random' },
                        { disabled: false, id: 'recentlyPlayed' },
                    ],
                },
            },
            62,
        );

        const store = await loadStore();
        const ids = store.getState().general.homeItems.map((i) => i.id);
        expect(ids[0]).toBe('pinned');
        expect(ids.length).toBeGreaterThan(8);
    });

    it('normalizes the retired waveform seekbar view back to the slider', async () => {
        seed(
            {
                general: {
                    playerbarSlider: { barAlign: 'center', type: 'waveform' },
                },
            },
            61,
        );

        const store = await loadStore();
        expect(store.getState().general.playerbarSlider.type).toBe('slider');
    });

    it('survives a sparse blob without the peerSync slice', async () => {
        seed({}, 61);

        const store = await loadStore();
        // Migration must not throw (a throwing migrate wipes ALL settings);
        // defaults apply.
        expect(store.getState().peerSync.onboarded).toBe(false);
        expect(store.getState().peerSync.enabled).toBe(false);
    });

    // v73->74: every pre-v74 variant config (legacy downscale mode, a custom
    // header bucket, autoPreset on, originals off, ...) is reset to the
    // canonical full set, superseding the older per-field tweaks (v55-v72).
    it.each([55, 70, 71, 72, 73])(
        'resets a customized variant config to the canonical set (from v%i)',
        async (version) => {
            seed(
                {
                    localCache: {
                        enabled: true,
                        imageVariants: {
                            autoPreset: true,
                            format: 'webp',
                            mode: 'downscale',
                            quality: 82,
                            variants: {
                                fullScreen: { enabled: false, px: 0 },
                                header: { enabled: true, px: 600 },
                                itemCard: { enabled: true, px: 300 },
                                sidebar: { enabled: false, px: 400 },
                                table: { enabled: true, px: 80 },
                            },
                        },
                        resyncOnStartup: false,
                    },
                },
                version,
            );

            const store = await loadStore();
            const { DEFAULT_IMAGE_VARIANTS } = await import('/@/renderer/store/settings.store');
            expect(store.getState().localCache.imageVariants).toEqual(DEFAULT_IMAGE_VARIANTS);
            // A sibling value survived, so the migration did not throw (a
            // throwing migrate wipes ALL settings back to defaults).
            expect(store.getState().localCache.resyncOnStartup).toBe(false);
        },
    );

    it('survives a sparse localCache without imageVariants (v72->74)', async () => {
        seed({ localCache: { enabled: true, resyncOnStartup: false } }, 72);

        const store = await loadStore();
        const { DEFAULT_IMAGE_VARIANTS } = await import('/@/renderer/store/settings.store');
        expect(store.getState().localCache.imageVariants).toEqual(DEFAULT_IMAGE_VARIANTS);
        expect(store.getState().localCache.resyncOnStartup).toBe(false);
    });

    it('adds default columns that a saved table misses, disabled and at the end', async () => {
        seed(
            {
                lists: {
                    song: {
                        table: {
                            columns: [
                                { id: 'title', isEnabled: true, width: 111 },
                                { id: 'album', isEnabled: true, width: 222 },
                            ],
                        },
                    },
                },
            },
            81,
        );

        const store = await loadStore();
        const { columns } = store.getState().lists.song!.table;
        expect(columns.slice(0, 2).map((c) => c.id)).toEqual(['title', 'album']);
        expect(columns[0].width).toBe(111);
        for (const id of ['date', 'year', 'folderName']) {
            expect(columns.filter((c) => c.id === id)).toMatchObject([{ isEnabled: false }]);
        }
    });

    it('validates an imported file that lacks fork-only settings', async () => {
        const store = await loadStore();
        const { migrateSettings, ValidationSettingsStateSchema } =
            await import('/@/renderer/store/settings.store');
        const {
            actions: _,
            tabSubpage: __,
            ...file
        } = structuredClone({
            ...store.getState(),
            actions: undefined,
        });
        const general = file.general as Partial<typeof file.general>;
        delete general.collapsedDetailSections;
        delete general.queueInPlaybackOrder;
        file.lyrics.sources = [];

        const migrated = migrateSettings(file as never, 34);

        expect(ValidationSettingsStateSchema.safeParse(migrated).error).toBeUndefined();
        expect(migrated.lyrics.sources).toEqual([]);
    });

    it('clears an optional setting that is set to undefined', async () => {
        const store = await loadStore();
        const { setSettings } = store.getState().actions;

        setSettings({ playback: { previousLocalVolume: 55 } });
        setSettings({ playback: { previousLocalVolume: undefined } });

        expect(store.getState().playback.previousLocalVolume).toBeUndefined();
    });

    it('hides the sidebar playlists when the env setting says so', async () => {
        const env = window as unknown as Record<string, unknown>;
        env.FS_GENERAL_SIDEBAR_PLAYLIST_LIST = 'false';

        const store = await loadStore();
        delete env.FS_GENERAL_SIDEBAR_PLAYLIST_LIST;

        expect(store.getState().general.sidebarBottomSection).toBe('none');
    });

    it('moves the unused compact album table size to the default (v81->82)', async () => {
        seed({ lists: { albumDetail: { table: { columns: [], size: 'compact' } } } }, 81);

        const store = await loadStore();

        expect(store.getState().lists.albumDetail?.table.size).toBe('default');
    });

    it('keeps a large album table and survives a blob without that list (v81->82)', async () => {
        seed({ lists: { albumDetail: { table: { columns: [], size: 'large' } } } }, 81);
        expect((await loadStore()).getState().lists.albumDetail?.table.size).toBe('large');

        seed({ lists: {} }, 81);
        const { migrate } = (await loadStore()).persist.getOptions();
        expect(() => migrate!({ general: {}, lists: {} }, 81)).not.toThrow();
    });

    it('starts a new install with the default album table size', async () => {
        const store = await loadStore();

        expect(store.getState().lists.albumDetail?.table.size).toBe('default');
    });
});
