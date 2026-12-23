import { Capacitor } from '@capacitor/core';
import { t } from 'i18next';

import { toast } from '/@/shared/components/toast/toast';

/** Throws when neither the Clipboard API nor the legacy copy command worked. */
export const copyText = async (text: string): Promise<void> => {
    try {
        // Missing outside secure contexts (web over plain http), where this throws.
        await navigator.clipboard.writeText(text);
    } catch {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        try {
            if (!document.execCommand('copy')) throw new Error('Copy command was rejected');
        } finally {
            document.body.removeChild(textarea);
        }
    }
};

/**
 * Offers `text` as a file download. The Android and iOS WebViews silently drop
 * blob downloads, so there the text goes to the clipboard and the user is told.
 */
export const saveTextFile = async (name: string, text: string, type: string): Promise<void> => {
    if (Capacitor.isNativePlatform()) {
        try {
            await copyText(text);
            toast.success({ message: t('common.copiedInsteadOfSaved') });
        } catch {
            toast.error({ message: t('common.copyFailed') });
        }
        return;
    }

    const link = document.createElement('a');
    const url = URL.createObjectURL(new File([text], name, { type }));
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
};
