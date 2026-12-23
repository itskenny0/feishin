import type { ArtworkKind, BatchFileError, FileArtworkData } from '/@/shared/types/tag-editor';

export const base64ToBytes = (base64: string): Uint8Array => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
};

export const bytesToBase64 = (bytes: Uint8Array): string => {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
};

export const formatBatchFileErrors = (failed: BatchFileError[], summary: string): string => {
    const details = failed
        .slice(0, 3)
        .map((f) => f.path.split(/[/\\]/).pop() ?? f.path)
        .join(', ');
    const suffix = failed.length > 3 ? '…' : '';
    return `${summary} ${details}${suffix}`;
};

/**
 * Whether a Mantine combobox target currently highlights an option, i.e. Enter
 * is about to submit that option rather than the typed text. Mantine runs the
 * caller's onKeyDown first, so this has to be asked there.
 */
export const hasHighlightedOption = (input: HTMLElement): boolean => {
    const listId = input.getAttribute('aria-controls');
    return Boolean(
        listId && document.getElementById(listId)?.querySelector('[data-combobox-selected]'),
    );
};

/** The artwork to show for several files: theirs in common, or none / mixed. */
export const mergeArtwork = (
    paths: string[],
    artworkByPath: Record<string, FileArtworkData>,
): { artwork: FileArtworkData | null; kind: ArtworkKind } => {
    const entries = paths.map((path) => artworkByPath[path]);
    if (!entries.some(Boolean)) return { artwork: null, kind: 'none' };
    const first = entries[0];
    const isCommon = entries.every(
        (entry) => entry && entry.data === first?.data && entry.mimeType === first.mimeType,
    );
    return isCommon ? { artwork: first, kind: 'common' } : { artwork: null, kind: 'mixed' };
};
