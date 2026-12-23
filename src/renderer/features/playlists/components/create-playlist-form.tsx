import type { PlaylistQueryBuilderRef } from '/@/renderer/features/playlists/components/playlist-query-builder';

import { closeModal } from '@mantine/modals';
import { t } from 'i18next';
import { lazy, MouseEvent, Suspense, useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAddToPlaylist } from '/@/renderer/features/playlists/mutations/add-to-playlist-mutation';
import { useCreatePlaylist } from '/@/renderer/features/playlists/mutations/create-playlist-mutation';
import { convertQueryGroupToNDQuery } from '/@/renderer/features/playlists/utils';
import { useCurrentServer } from '/@/renderer/store';
import { hasFeature } from '/@/shared/api/utils';
import { Group } from '/@/shared/components/group/group';
import { openModal } from '/@/shared/components/modal/modal';
import { ModalButton } from '/@/shared/components/modal/model-shared';
import { Spinner } from '/@/shared/components/spinner/spinner';
import { Stack } from '/@/shared/components/stack/stack';
import { Switch } from '/@/shared/components/switch/switch';
import { TextInput } from '/@/shared/components/text-input/text-input';
import { Text } from '/@/shared/components/text/text';
import { Textarea } from '/@/shared/components/textarea/textarea';
import { toast } from '/@/shared/components/toast/toast';
import { useForm } from '/@/shared/hooks/use-form';
import {
    CreatePlaylistBody,
    ServerListItem,
    ServerType,
    Song,
    SongListSort,
} from '/@/shared/types/domain-types';
import { ServerFeature } from '/@/shared/types/features-types';

// Only smart playlists need it, and it pulls in the date pickers.
const PlaylistQueryBuilder = lazy(() =>
    import('/@/renderer/features/playlists/components/playlist-query-builder').then((module) => ({
        default: module.PlaylistQueryBuilder,
    })),
);

interface CreatePlaylistFormProps {
    onCancel: () => void;
    songs?: Song[];
}

export const CreatePlaylistForm = ({ onCancel, songs }: CreatePlaylistFormProps) => {
    const { t } = useTranslation();

    const createPlaylistMutation = useCreatePlaylist({});
    const addToPlaylistMutation = useAddToPlaylist({});

    const server = useCurrentServer();
    const queryBuilderRef = useRef<null | PlaylistQueryBuilderRef>(null);
    const [isBuilderReady, setIsBuilderReady] = useState(false);
    const setQueryBuilder = useCallback((builder: null | PlaylistQueryBuilderRef) => {
        queryBuilderRef.current = builder;
        setIsBuilderReady(builder !== null);
    }, []);

    const form = useForm<CreatePlaylistBody>({
        initialValues: {
            comment: '',
            name: '',
            public: false,
            queryBuilderRules: undefined,
        },
    });
    const [isSmartPlaylist, setIsSmartPlaylist] = useState(false);
    const [step, setStep] = useState<1 | 2>(1);

    const isPrefilledPlaylist = !!songs && songs.length > 0;

    const handleSubmit = form.onSubmit(async (values) => {
        if (!server) return;

        // If creating a smart playlist and we're on the first step, advance to step 2
        // to configure the query instead of submitting immediately.
        if (isSmartPlaylist && step === 1) {
            setStep(2);
            return;
        }

        const smartPlaylist = queryBuilderRef.current?.getFilters();

        // New syntax: sortBy is now a single string with comma-separated fields and +/- prefix
        // e.g., "+album,-year" means sort by album ascending, then year descending
        const sortValue =
            isSmartPlaylist && smartPlaylist?.extraFilters?.sortBy?.[0]
                ? smartPlaylist.extraFilters.sortBy[0]
                : undefined;

        const rules =
            isSmartPlaylist && smartPlaylist?.filters
                ? {
                      ...convertQueryGroupToNDQuery(smartPlaylist.filters),
                      limit: smartPlaylist.extraFilters.limit,
                      limitPercent: smartPlaylist.extraFilters.limitPercent,
                      // order field is now optional - sort direction is embedded in sort field
                      sort: sortValue || '+dateAdded',
                  }
                : undefined;

        let playlistId: string | undefined;
        try {
            // mutateAsync: per-call callbacks of mutate() are dropped if the
            // modal is closed while the request is running.
            const data = await createPlaylistMutation.mutateAsync({
                apiClientProps: { serverId: server.id },
                body: {
                    ...values,
                    ...(rules ? { queryBuilderRules: rules } : {}),
                },
            });
            playlistId = data?.id;
        } catch (err) {
            toast.error({
                message: (err as Error).message,
                title: t('error.genericError'),
            });
            return;
        }

        toast.success({
            message: t('form.createPlaylist.success'),
        });

        await handlePlaylistPrefilling(playlistId);

        onCancel();
    });

    const handlePlaylistPrefilling = async (playlistId?: string) => {
        if (!songs || !playlistId) {
            return;
        }

        const allSongIds = songs.map((song) => song.id);

        try {
            await addToPlaylistMutation.mutateAsync({
                apiClientProps: { serverId: server.id },
                body: { songId: allSongIds },
                query: { id: playlistId },
            });
        } catch (err) {
            toast.error({
                message: (err as Error).message,
                title: t('error.genericError'),
            });
        }
    };

    const isPublicDisplayed = hasFeature(server, ServerFeature.PUBLIC_PLAYLIST);
    // Stays busy while prefilling, else a second press creates a duplicate.
    const isSaving = createPlaylistMutation.isPending || addToPlaylistMutation.isPending;
    // Submitting before the builder has loaded would create the playlist without rules.
    const isSubmitDisabled =
        !form.values.name || isSaving || (isSmartPlaylist && step === 2 && !isBuilderReady);

    return (
        <form onSubmit={handleSubmit}>
            <Stack>
                {step === 1 && (
                    <>
                        <TextInput
                            data-autofocus
                            label={t('form.createPlaylist.input', {
                                context: 'name',
                            })}
                            required
                            {...form.getInputProps('name')}
                        />
                        {server?.type === ServerType.NAVIDROME && (
                            <Textarea
                                autosize
                                label={t('form.createPlaylist.input', {
                                    context: 'description',
                                })}
                                minRows={5}
                                {...form.getInputProps('comment')}
                            />
                        )}
                        <Group>
                            {isPublicDisplayed && (
                                <Switch
                                    label={t('form.createPlaylist.input', {
                                        context: 'public',
                                    })}
                                    {...form.getInputProps('public', {
                                        type: 'checkbox',
                                    })}
                                />
                            )}
                            {server?.type === ServerType.NAVIDROME &&
                                hasFeature(server, ServerFeature.PLAYLISTS_SMART) &&
                                !isPrefilledPlaylist && (
                                    <Switch
                                        checked={isSmartPlaylist}
                                        label={t('form.createPlaylist.smartPlaylist', {
                                            defaultValue: 'Is smart playlist?',
                                        })}
                                        onChange={(e) => {
                                            const next = e.currentTarget.checked;
                                            setIsSmartPlaylist(next);
                                            if (!next) {
                                                setStep(1);
                                            }
                                        }}
                                    />
                                )}
                        </Group>
                    </>
                )}

                {isSmartPlaylist && step === 2 && (
                    <Stack pt="1rem">
                        <Text>
                            {t('form.createPlaylist.queryEditor', {
                                defaultValue: 'Query Editor',
                            })}
                        </Text>
                        <Suspense fallback={<Spinner container />}>
                            <PlaylistQueryBuilder
                                limit={undefined}
                                query={undefined}
                                ref={setQueryBuilder}
                                sortBy={[SongListSort.ALBUM]}
                                sortOrder="asc"
                            />
                        </Suspense>
                    </Stack>
                )}

                <Group justify="flex-end">
                    {isSmartPlaylist && step === 2 && (
                        <ModalButton onClick={() => setStep(1)} px="2xl" uppercase variant="subtle">
                            {t('common.back', { defaultValue: 'Back' })}
                        </ModalButton>
                    )}
                    <ModalButton onClick={onCancel} px="2xl" uppercase variant="subtle">
                        {t('common.cancel')}
                    </ModalButton>
                    <ModalButton
                        disabled={isSubmitDisabled}
                        loading={isSaving}
                        type="submit"
                        variant="filled"
                    >
                        {isSmartPlaylist && step === 1 ? t('common.confirm') : t('common.create')}
                    </ModalButton>
                </Group>
            </Stack>
        </form>
    );
};

export const openCreatePlaylistModal = (
    server?: ServerListItem,
    e?: MouseEvent<HTMLButtonElement>,
) => {
    e?.stopPropagation();

    // Only this modal: the form also closes itself after a slow save, by which
    // time the user may have another dialog open.
    const modalId: string = openModal({
        children: <CreatePlaylistForm onCancel={() => closeModal(modalId)} />,
        size: server?.type === ServerType?.NAVIDROME ? 'xl' : 'sm',
        title: t('form.createPlaylist.title'),
    });
};

export const openCreatePrefilledPlaylistModal = (
    server?: ServerListItem,
    songs?: Song[],
    e?: MouseEvent<HTMLButtonElement>,
) => {
    e?.stopPropagation();

    // Only this modal: the form also closes itself after a slow save, by which
    // time the user may have another dialog open.
    const modalId: string = openModal({
        children: <CreatePlaylistForm onCancel={() => closeModal(modalId)} songs={songs} />,
        size: server?.type === ServerType?.NAVIDROME ? 'xl' : 'sm',
        title: t('form.createPrefilledPlaylist.title'),
    });
};
