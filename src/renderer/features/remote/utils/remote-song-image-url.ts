import { getItemImageUrl } from '/@/renderer/components/item-image/item-image';
import { LibraryItem, type Song } from '/@/shared/types/domain-types';
import { songCoverId } from '/@/shared/utils/song-cover-id';

/** Cover URL the web remote loads for a song. Tracks without own art use their album's. */
export const getRemoteSongImageUrl = (song: Song): null | string =>
    getItemImageUrl({
        id: songCoverId(song),
        imageUrl: song.imageUrl,
        itemType: LibraryItem.SONG,
        serverId: song._serverId,
        type: 'itemCard',
        useRemoteUrl: true,
    }) || null;
