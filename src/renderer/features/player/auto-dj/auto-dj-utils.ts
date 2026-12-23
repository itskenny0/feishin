import type { Genre } from '/@/shared/types/domain-types';

import { ServerType } from '/@/shared/types/domain-types';

// Subsonic album lists filter by genre name; Jellyfin and Navidrome need the id
export const autoDjGenreIdsForSongGenre = (genre: Genre, serverType: ServerType): string[] =>
    serverType === ServerType.SUBSONIC ? [genre.name] : [genre.id];
