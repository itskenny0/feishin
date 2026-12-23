import { useShowFavorites, useShowRatings } from '/@/renderer/store';
import { useCurrentServer } from '/@/renderer/store/auth.store';
import { useLocalStorage } from '/@/shared/hooks/use-local-storage';
import { ServerType } from '/@/shared/types/domain-types';

// Shared by the artist page section and its "View all" page so both list the
// same thing: with only one of favorites/ratings shown there is no toggle, and
// the stored choice is ignored.
export const useFavoriteSongsQueryType = () => {
    const [storedType, setType] = useLocalStorage<'favorite' | 'rating'>({
        defaultValue: 'favorite',
        key: 'album-artist-favorite-songs-query-type',
    });
    const server = useCurrentServer();
    const showRatings = useShowRatings();
    const showFavorites = useShowFavorites();
    const canShowRatings = showRatings && server?.type !== ServerType.JELLYFIN;

    let type = storedType;
    if (canShowRatings && !showFavorites) {
        type = 'rating';
    } else if (!canShowRatings && showFavorites) {
        type = 'favorite';
    }

    return { canShowRatings, setType, showFavorites, storedType, type };
};
