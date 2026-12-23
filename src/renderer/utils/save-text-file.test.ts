import { Capacitor } from '@capacitor/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { copyText, saveTextFile } from '/@/renderer/utils/save-text-file';

const setClipboard = (writeText?: (text: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: writeText && { writeText },
    });

describe('save-text-file', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        setClipboard(undefined);
    });

    it('copies to the clipboard on native instead of starting a dropped download', async () => {
        const writeText = vi.fn(async () => {});
        setClipboard(writeText);
        vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');

        await saveTextFile('a.json', '{}', 'application/json');

        expect(writeText).toHaveBeenCalledWith('{}');
        expect(click).not.toHaveBeenCalled();
    });

    it('falls back to the copy command and reports a rejected one', async () => {
        document.execCommand = vi.fn(() => false);

        await expect(copyText('x')).rejects.toThrow();

        document.execCommand = vi.fn(() => true);
        await expect(copyText('x')).resolves.toBeUndefined();
    });
});
