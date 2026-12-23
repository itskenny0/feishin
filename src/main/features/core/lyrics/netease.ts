import type { AxiosResponse } from 'axios';

import {
    InternetProviderLyricResponse,
    InternetProviderLyricSearchResponse,
    LyricSearchQuery,
    LyricSource,
} from '.';
import { store } from '../settings';
import { lyricsHttp } from './http';
import { orderSearchResults } from './shared';

import log from '/@/main/logger';

const SEARCH_URL = 'https://music.163.com/api/search/get';
const LYRICS_URL = 'https://music.163.com/api/song/lyric';

// Adapted from https://github.com/NyaomiDEV/Sunamu/blob/master/src/main/lyricproviders/netease.ts

export interface Result {
    hasMore: boolean;
    songCount: number;
    songs: Song[];
}

interface Album {
    artist: Artist;
    copyrightId: number;
    id: number;
    mark: number;
    name: string;
    picId: number;
    publishTime: number;
    size: number;
    status: number;
    transNames?: string[];
}

interface Artist {
    albumSize: number;
    alias: unknown[];
    fansGroup: null;
    id: number;
    img1v1: number;
    img1v1Url: string;
    name: string;
    picId: number;
    picUrl: null;
    trans: null;
}

interface NetEaseLyricResponse {
    lrc?: { lyric?: string };
    tlyric?: { lyric?: string };
}

interface NetEaseResponse {
    code: number;
    result: Result;
}

interface Song {
    album: Album;
    alias: string[];
    artists: Artist[];
    copyrightId: number;
    duration: number;
    fee: number;
    ftype: number;
    id: number;
    mark: number;
    mvid: number;
    name: string;
    rtype: number;
    rUrl: null;
    status: number;
    transNames?: string[];
}

export async function getLyricsBySongId(songId: string): Promise<null | string> {
    let result: AxiosResponse<NetEaseLyricResponse>;
    try {
        result = await lyricsHttp.get<NetEaseLyricResponse>(LYRICS_URL, {
            params: {
                id: songId,
                kv: '-1',
                lv: '-1',
                tv: '-1',
            },
        });
    } catch (e) {
        log.error('NetEase lyrics request got an error!', e);
        return null;
    }
    const enableTranslation = store.get('enableNeteaseTranslation', false) as boolean;
    const skipPlaceholders = store.get('skipNeteasePlaceholders', true) as boolean;
    const originalLrc = result.data.lrc?.lyric;
    if (!originalLrc) {
        return null;
    }
    if (skipPlaceholders && !hasUsableLyricContent(originalLrc)) {
        // NetEase returns Chinese placeholders (e.g. "纯音乐，请欣赏") as a single
        // LRC line for songs it has no real lyrics for. Reject responses that are
        // either single-line or contain any CJK characters outside credit lines.
        return null;
    }
    if (!enableTranslation) {
        return originalLrc;
    }
    const translatedLrc = result.data.tlyric?.lyric;
    return mergeLyrics(originalLrc, translatedLrc);
}

export async function getSearchResults(
    params: LyricSearchQuery,
): Promise<InternetProviderLyricSearchResponse[] | null> {
    let result: AxiosResponse<NetEaseResponse>;

    const searchQuery = [params.artist, params.name].join(' ');

    if (!searchQuery) {
        return null;
    }

    try {
        result = await lyricsHttp.get<NetEaseResponse>(SEARCH_URL, {
            params: {
                limit: 5,
                offset: 0,
                s: searchQuery,
                type: '1',
            },
        });
    } catch (e) {
        log.error('NetEase search request got an error!', e);
        return null;
    }

    const rawSongsResult = result?.data.result?.songs;

    if (!rawSongsResult) return null;

    const songResults: InternetProviderLyricSearchResponse[] = rawSongsResult.map((song) => {
        const artist = song.artists ? song.artists.map((artist) => artist.name).join(', ') : '';

        return {
            artist,
            id: String(song.id),
            isSync: null,
            name: song.name,
            source: LyricSource.NETEASE,
        };
    });

    return orderSearchResults({ params, results: songResults });
}

export async function query(
    params: LyricSearchQuery,
): Promise<InternetProviderLyricResponse | null> {
    const lyricsMatch = await getMatchedLyrics(params);
    if (!lyricsMatch) {
        return null;
    }

    const lyrics = await getLyricsBySongId(lyricsMatch.id);
    if (!lyrics) {
        return null;
    }

    return {
        artist: lyricsMatch.artist,
        id: lyricsMatch.id,
        lyrics,
        name: lyricsMatch.name,
        source: LyricSource.NETEASE,
    };
}

async function getMatchedLyrics(
    params: LyricSearchQuery,
): Promise<null | Omit<InternetProviderLyricResponse, 'lyrics'>> {
    const results = await getSearchResults(params);

    const firstMatch = results?.[0];

    if (!firstMatch || (firstMatch?.score && firstMatch.score > 0.5)) {
        return null;
    }

    return firstMatch;
}

function mergeLyrics(original: string | undefined, translated: string | undefined): null | string {
    if (!original) {
        return null;
    }
    if (!translated) {
        return original;
    }

    const lrcLineRegex = /\[(\d{2}:\d{2}\.\d{2,3})\](.*)/;
    const translatedMap = new Map<string, string>();

    // Parse the translated LRC and store it in a Map for efficient timestamp-based lookups.
    translated.split('\n').forEach((line) => {
        const match = line.match(lrcLineRegex);
        if (match) {
            const timestamp = match[1];
            const text = match[2].trim();
            if (text) {
                translatedMap.set(timestamp, text);
            }
        }
    });

    if (translatedMap.size === 0) {
        return original;
    }

    // Iterate through each line of the original LRC. If a translation exists for the same timestamp, append the translated text after the original text.
    const finalLines = original.split('\n').map((line) => {
        const match = line.match(lrcLineRegex);

        if (match) {
            const timestamp = match[1];
            const originalText = match[2].trim();
            const translatedText = translatedMap.get(timestamp);

            if (translatedText && originalText) {
                // Append and add a break delimiter to separate the original and translated text
                return [`[${timestamp}]${originalText}`, translatedText].join('_BREAK_');
            }
        }

        // If no match or no translation is found, return the original line unchanged.
        return line;
    });

    return finalLines.join('\n');
}

const CJK_REGEX = /[぀-ヿ一-鿿가-힯]/;

// NetEase puts credits such as "作词 : Adele Adkins" above the lyrics of songs in any language.
const CREDIT_LINE_REGEX = /^[^:：]*[一-鿿][^:：]*[:：]/;

export function hasUsableLyricContent(lrc: string): boolean {
    let contentLineCount = 0;
    for (const line of lrc.split('\n')) {
        const stripped = line.replace(/\[[^\]]*\]/g, '').trim();
        if (stripped.length === 0) continue;
        if (CREDIT_LINE_REGEX.test(stripped)) continue;
        if (CJK_REGEX.test(stripped)) return false;
        contentLineCount++;
    }
    return contentLineCount > 1;
}
