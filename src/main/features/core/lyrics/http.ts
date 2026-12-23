import axios from 'axios';

// Lyric lookups wait for every enabled provider, so one that never answers must not hold back
// the results of the others.
export const lyricsHttp = axios.create({ timeout: 5000 });
