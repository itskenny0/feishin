// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => unknown;

const { handlers, userData } = vi.hoisted(() => ({
    handlers: new Map<string, Handler>(),
    userData: { path: '' },
}));

vi.mock('electron', () => ({
    app: { getPath: () => userData.path, on: () => {}, whenReady: () => new Promise(() => {}) },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
    shell: {},
}));
vi.mock('/@/main/logger', () => ({ default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

userData.path = await mkdtemp(path.join(tmpdir(), 'custom-themes-'));
await import('./index');

afterAll(() => rm(userData.path, { force: true, recursive: true }));

describe('custom themes', () => {
    it('passes the built-in base and the mode down a chain of custom themes', async () => {
        const themes = {
            'child.json': { colors: { primary: 'rgb(1, 2, 3)' }, extends: 'parent' },
            'light-child.json': { extends: 'light' },
            'light.json': { mode: 'light' },
            'parent.json': { extends: 'builtInId' },
        };
        const folder = path.join(userData.path, 'Themes');
        await mkdir(folder, { recursive: true });
        for (const [name, theme] of Object.entries(themes)) {
            await writeFile(path.join(folder, name), JSON.stringify(theme));
        }

        const loaded = (await handlers.get('custom-themes-get')?.()) as {
            extends?: string;
            id: string;
            mode?: string;
        }[];
        const byId = Object.fromEntries(loaded.map((theme) => [theme.id, theme]));

        expect(byId.child).toMatchObject({ extends: 'builtInId', mode: undefined });
        expect(byId['light-child'].mode).toBe('light');
    });
});
