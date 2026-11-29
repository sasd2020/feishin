import axios from 'axios';
import Fuse, { FuseResult, IFuseOptions } from 'fuse.js';

import { useSettingsStore } from '/@/renderer/store';
import {
    InternetProviderLyricResponse,
    InternetProviderLyricSearchResponse,
    LyricGetQuery,
    LyricSearchQuery,
    LyricSource,
    QueueSong,
    Song,
} from '/@/shared/types/domain-types';

export const WEB_LYRIC_SOURCES: LyricSource[] = [LyricSource.LRCLIB, LyricSource.NETEASE];

const LRCLIB_BASE = '/lyrics-api/lrclib';
const NETEASE_BASE = '/lyrics-api/netease';
const TIMEOUT_MS = 6500;
const MAX_CACHED_ITEMS = 50;

interface LrcLibTrack {
    albumName?: string;
    artistName: string;
    duration?: number;
    id: number;
    instrumental?: boolean;
    name: string;
    plainLyrics: null | string;
    syncedLyrics: null | string;
}

interface NetEaseLyricResponse {
    lrc?: { lyric?: string };
    tlyric?: { lyric?: string };
}

interface NetEaseSearchResponse {
    result?: {
        songs?: Array<{
            artists?: Array<{ name: string }>;
            duration?: number;
            id: number;
            name: string;
        }>;
    };
}

const lyricCache = new Map<string, InternetProviderLyricResponse>();

const parseJsonSafe = <T>(data: string | T): null | T => {
    if (data == null) return null;
    if (typeof data === 'string') {
        try {
            return JSON.parse(data) as T;
        } catch {
            return null;
        }
    }
    return data;
};

const orderSearchResults = (args: {
    params: LyricSearchQuery;
    results: InternetProviderLyricSearchResponse[];
}): InternetProviderLyricSearchResponse[] => {
    const { params, results } = args;

    const options: IFuseOptions<InternetProviderLyricSearchResponse> = {
        fieldNormWeight: 1,
        includeScore: true,
        keys: [
            { getFn: (song) => song.name, name: 'name', weight: 2 },
            { getFn: (song) => song.artist, name: 'artist', weight: 2 },
        ],
        threshold: 0.6,
    };

    const fuse = new Fuse(results, options);
    let searchResults: Array<FuseResult<InternetProviderLyricSearchResponse>>;

    if (params.artist && params.name) {
        const artistFuse = new Fuse(results, {
            includeScore: true,
            keys: [{ getFn: (song) => song.artist, name: 'artist' }],
            threshold: 0.6,
        });

        const nameFuse = new Fuse(results, {
            includeScore: true,
            keys: [{ getFn: (song) => song.name, name: 'name' }],
            threshold: 0.6,
        });

        const artistResults = artistFuse.search(params.artist);
        const nameResults = nameFuse.search(params.name);

        const artistScores = new Map(
            artistResults.map((r) => [`${r.item.source}:${r.item.id}`, r.score ?? 1]),
        );
        const nameScores = new Map(
            nameResults.map((r) => [`${r.item.source}:${r.item.id}`, r.score ?? 1]),
        );

        const combinedResults = new Map<string, FuseResult<InternetProviderLyricSearchResponse>>();

        artistResults.forEach((result) => {
            const key = `${result.item.source}:${result.item.id}`;
            const nameScore = nameScores.get(key);
            if (nameScore !== undefined) {
                combinedResults.set(key, {
                    ...result,
                    score: Math.max(result.score ?? 1, nameScore),
                });
            }
        });

        nameResults.forEach((result) => {
            const key = `${result.item.source}:${result.item.id}`;
            if (!combinedResults.has(key)) {
                const artistScore = artistScores.get(key);
                if (artistScore !== undefined) {
                    combinedResults.set(key, {
                        ...result,
                        score: Math.max(result.score ?? 1, artistScore),
                    });
                }
            }
        });

        searchResults = Array.from(combinedResults.values());
    } else {
        searchResults = fuse.search({
            ...(params.artist && { artist: params.artist }),
            ...(params.name && { name: params.name }),
        });
    }

    const sortedResults = searchResults.sort((a, b) => {
        const aIsSync = a.item.isSync === true ? 1 : 0;
        const bIsSync = b.item.isSync === true ? 1 : 0;

        if (aIsSync !== bIsSync) {
            return bIsSync - aIsSync;
        }

        return (a.score || 0) - (b.score || 0);
    });

    return sortedResults.map((result) => ({
        ...result.item,
        score: result.score,
    }));
};

const mergeNeteaseLyrics = (
    original: string | undefined,
    translated: string | undefined,
): null | string => {
    if (!original) return null;
    if (!translated) return original;

    const lrcLineRegex = /\[(\d{2}:\d{2}\.\d{2,3})\](.*)/;
    const translatedMap = new Map<string, string>();

    translated.split('\n').forEach((line) => {
        const match = line.match(lrcLineRegex);
        if (match) {
            const timestamp = match[1];
            const text = match[2].trim();
            if (text) translatedMap.set(timestamp, text);
        }
    });

    if (translatedMap.size === 0) return original;

    return original
        .split('\n')
        .map((line) => {
            const match = line.match(lrcLineRegex);
            if (match) {
                const timestamp = match[1];
                const originalText = match[2].trim();
                const translatedText = translatedMap.get(timestamp);
                if (translatedText && originalText) {
                    return [`[${timestamp}]${originalText}`, translatedText].join('_BREAK_');
                }
            }
            return line;
        })
        .join('\n');
};

const getLrcLibExact = async (
    params: LyricSearchQuery,
): Promise<null | { isSynced: boolean; response: InternetProviderLyricResponse }> => {
    if (!params.name || !params.artist) return null;

    try {
        const result = await axios.get<LrcLibTrack>(`${LRCLIB_BASE}/get`, {
            params: {
                ...(params.album ? { album_name: params.album } : {}),
                artist_name: params.artist,
                ...(params.duration ? { duration: Math.round(params.duration) } : {}),
                track_name: params.name,
            },
            timeout: TIMEOUT_MS,
        });

        const data = parseJsonSafe(result.data);
        if (!data) return null;

        const lyrics = data.syncedLyrics || data.plainLyrics || null;
        if (!lyrics) return null;

        return {
            isSynced: Boolean(data.syncedLyrics),
            response: {
                artist: data.artistName,
                id: String(data.id),
                lyrics,
                name: data.name,
                source: LyricSource.LRCLIB,
            },
        };
    } catch {
        return null;
    }
};

const getLrcLibById = async (songId: string): Promise<null | string> => {
    try {
        const result = await axios.get<LrcLibTrack>(`${LRCLIB_BASE}/get/${songId}`, {
            timeout: TIMEOUT_MS,
        });
        const data = parseJsonSafe(result.data);
        return data?.syncedLyrics || data?.plainLyrics || null;
    } catch {
        return null;
    }
};

const searchLrcLib = async (
    params: LyricSearchQuery,
): Promise<InternetProviderLyricSearchResponse[] | null> => {
    const searchQuery = [params.name, params.artist].filter(Boolean).join(' ').trim();
    if (!searchQuery) return null;

    try {
        const result = await axios.get<LrcLibTrack[]>(`${LRCLIB_BASE}/search`, {
            params: { q: searchQuery },
            timeout: TIMEOUT_MS,
        });
        const data = parseJsonSafe(result.data);
        if (!Array.isArray(data)) return null;

        const mapped: InternetProviderLyricSearchResponse[] = data
            .filter((song) => Boolean(song.syncedLyrics || song.plainLyrics))
            .map((song) => ({
                artist: song.artistName,
                id: String(song.id),
                isSync: Boolean(song.syncedLyrics),
                name: song.name,
                source: LyricSource.LRCLIB,
            }));

        return orderSearchResults({ params, results: mapped });
    } catch {
        return null;
    }
};

const getNeteaseById = async (songId: string): Promise<null | string> => {
    try {
        const result = await axios.get<NetEaseLyricResponse>(`${NETEASE_BASE}/song/lyric`, {
            params: {
                id: songId,
                kv: '-1',
                lv: '-1',
                tv: '-1',
            },
            timeout: TIMEOUT_MS,
        });
        const data = parseJsonSafe(result.data);
        const originalLrc = data?.lrc?.lyric;
        if (!originalLrc) return null;

        const enableTranslation = useSettingsStore.getState().lyrics.enableNeteaseTranslation;
        if (!enableTranslation) return originalLrc;

        return mergeNeteaseLyrics(originalLrc, data?.tlyric?.lyric);
    } catch {
        return null;
    }
};

const searchNetease = async (
    params: LyricSearchQuery,
): Promise<InternetProviderLyricSearchResponse[] | null> => {
    const searchQuery = [params.artist, params.name].filter(Boolean).join(' ').trim();
    if (!searchQuery) return null;

    try {
        const result = await axios.get<NetEaseSearchResponse>(`${NETEASE_BASE}/search/get`, {
            params: {
                limit: 5,
                offset: 0,
                s: searchQuery,
                type: '1',
            },
            timeout: TIMEOUT_MS,
        });
        const data = parseJsonSafe(result.data);
        const songs = data?.result?.songs;
        if (!Array.isArray(songs)) return null;

        const mapped: InternetProviderLyricSearchResponse[] = songs.map((song) => ({
            artist: song.artists ? song.artists.map((artist) => artist.name).join(', ') : '',
            id: String(song.id),
            isSync: null,
            name: song.name,
            source: LyricSource.NETEASE,
        }));

        return orderSearchResults({ params, results: mapped });
    } catch {
        return null;
    }
};

const getEnabledWebSources = (): LyricSource[] => {
    const configured = useSettingsStore.getState().lyrics.sources || [];
    const filtered = configured.filter((source) => WEB_LYRIC_SOURCES.includes(source));
    return filtered.length > 0 ? filtered : WEB_LYRIC_SOURCES;
};

const searchAllWebSources = async (
    params: LyricSearchQuery,
): Promise<InternetProviderLyricSearchResponse[]> => {
    const sources = getEnabledWebSources();
    const promises = sources.map(async (source) => {
        if (source === LyricSource.LRCLIB) return searchLrcLib(params);
        if (source === LyricSource.NETEASE) return searchNetease(params);
        return null;
    });

    const settled = await Promise.allSettled(promises);
    const results: InternetProviderLyricSearchResponse[] = [];

    for (const outcome of settled) {
        if (outcome.status === 'fulfilled' && outcome.value) {
            results.push(...outcome.value);
        }
    }

    return results;
};

const getByRemoteId = async (params: LyricGetQuery): Promise<null | string> => {
    if (params.remoteSource === LyricSource.LRCLIB) {
        return getLrcLibById(params.remoteSongId);
    }
    if (params.remoteSource === LyricSource.NETEASE) {
        return getNeteaseById(params.remoteSongId);
    }
    return null;
};

const getRemoteLyricsBySong = async (
    song: QueueSong | Song,
): Promise<InternetProviderLyricResponse | null> => {
    const cacheKey = String(song.id);
    const cached = lyricCache.get(cacheKey);
    if (cached) return cached;

    const artist = song.artists?.[0]?.name || song.artistName || song.albumArtistName;
    const params: LyricSearchQuery = {
        album: song.album || undefined,
        artist: artist || undefined,
        duration: song.duration ? song.duration / 1000 : undefined,
        name: song.name,
    };

    const enabledSources = getEnabledWebSources();
    let plainFallback: InternetProviderLyricResponse | null = null;

    if (enabledSources.includes(LyricSource.LRCLIB)) {
        const exact = await getLrcLibExact(params);
        if (exact) {
            if (exact.isSynced) {
                if (lyricCache.size >= MAX_CACHED_ITEMS) {
                    const oldestKey = lyricCache.keys().next().value;
                    if (oldestKey) lyricCache.delete(oldestKey);
                }
                lyricCache.set(cacheKey, exact.response);
                return exact.response;
            }
            plainFallback = exact.response;
        }
    }

    const allSearchResults = await searchAllWebSources(params);
    const rankedResults = orderSearchResults({ params, results: allSearchResults });
    const bestMatch = rankedResults[0];

    let resolved: InternetProviderLyricResponse | null = null;

    if (bestMatch && (bestMatch.score ?? 1) <= 0.55) {
        const lyrics = await getByRemoteId({
            remoteSongId: bestMatch.id,
            remoteSource: bestMatch.source,
            song: song as Song,
        });
        if (lyrics) {
            resolved = {
                artist: bestMatch.artist,
                id: bestMatch.id,
                lyrics,
                name: bestMatch.name,
                source: bestMatch.source,
            };
        }
    }

    const finalResult = resolved || plainFallback;

    if (finalResult) {
        if (lyricCache.size >= MAX_CACHED_ITEMS) {
            const oldestKey = lyricCache.keys().next().value;
            if (oldestKey) lyricCache.delete(oldestKey);
        }
        lyricCache.set(cacheKey, finalResult);
    }

    return finalResult;
};

const searchRemoteLyrics = async (
    params: LyricSearchQuery,
): Promise<Record<LyricSource, InternetProviderLyricSearchResponse[]>> => {
    const allResults = await searchAllWebSources(params);
    const grouped: Record<LyricSource, InternetProviderLyricSearchResponse[]> = {
        [LyricSource.GENIUS]: [],
        [LyricSource.LRCLIB]: [],
        [LyricSource.NETEASE]: [],
        [LyricSource.SIMPMUSIC]: [],
    };

    for (const item of allResults) {
        grouped[item.source].push(item);
    }

    return grouped;
};

export const webLyricsProvider = {
    getRemoteLyricsByRemoteId: getByRemoteId,
    getRemoteLyricsBySong,
    searchRemoteLyrics,
};
