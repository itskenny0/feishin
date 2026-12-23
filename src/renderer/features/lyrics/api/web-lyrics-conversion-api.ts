import type * as LyricsApi from '../../../../main/features/core/lyrics/furigana';

// The Japanese tokenizer is large and furigana/romaji are off by default, so it
// is only loaded for the first conversion.
const load = () => import('../../../../main/features/core/lyrics/furigana');

export const convertFurigana: typeof LyricsApi.convertFurigana = async (text) =>
    (await load()).convertFurigana(text);

export const convertFuriganaFragment: typeof LyricsApi.convertFuriganaFragment = async (text) =>
    (await load()).convertFuriganaFragment(text);

export const convertRomaji: typeof LyricsApi.convertRomaji = async (text) =>
    (await load()).convertRomaji(text);

export const convertRomajiTokens: typeof LyricsApi.convertRomajiTokens = async (text) =>
    (await load()).convertRomajiTokens(text);

export const parseLyricsTextTokens: typeof LyricsApi.parseLyricsTextTokens = async (text) =>
    (await load()).parseLyricsTextTokens(text);
