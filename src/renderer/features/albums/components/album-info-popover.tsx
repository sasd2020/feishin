import { AnimatePresence, motion } from 'motion/react';
import { Fragment, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { generatePath } from 'react-router';

import styles from './album-info-popover.module.css';

import { FILTER_KEYS } from '/@/renderer/features/shared/utils';
import { AppRoute } from '/@/renderer/router/routes';
import {
    formatDurationString,
    formatPartialIsoDateUTC,
    formatSizeString,
    titleCase,
} from '/@/renderer/utils';
import { replaceURLWithHTMLLinks } from '/@/renderer/utils/linkify';
import { normalizeReleaseTypes } from '/@/renderer/utils/normalize-release-types';
import { setJsonSearchParam } from '/@/renderer/utils/query-params';
import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Group } from '/@/shared/components/group/group';
import { Icon } from '/@/shared/components/icon/icon';
import { Pill, PillLink } from '/@/shared/components/pill/pill';
import { Rating } from '/@/shared/components/rating/rating';
import { Separator } from '/@/shared/components/separator/separator';
import { Spoiler } from '/@/shared/components/spoiler/spoiler';
import { Stack } from '/@/shared/components/stack/stack';
import { Text } from '/@/shared/components/text/text';
import { Album, ExplicitStatus, ServerType } from '/@/shared/types/domain-types';

interface AlbumInfoPopoverProps {
    album: Album | undefined;
    favorite?: boolean;
    isMutatingFavorite?: boolean;
    isMutatingRating?: boolean;
    onFavorite?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    onMore?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    onRating?: (rating: number) => void;
    rating?: number;
}

const GROUPING_TAG = 'grouping';
const MOOD_TAG = 'mood';
const RELEASE_COUNTRY_TAG = 'releasecountry';
const RELEASE_STATUS_TAG = 'releasestatus';

const PANEL_VARIANTS = {
    closed: {
        opacity: 0,
        scale: 0.97,
        transition: {
            duration: 0.2,
            ease: [0.4, 0, 0.2, 1] as const,
        },
        y: -6,
    },
    open: {
        opacity: 1,
        scale: 1,
        transition: {
            duration: 0.28,
            ease: [0.22, 1, 0.36, 1] as const,
        },
        y: 0,
    },
};

export const AlbumInfoPopover = ({
    album,
    favorite,
    isMutatingFavorite,
    isMutatingRating,
    onFavorite,
    onMore,
    onRating,
    rating,
}: AlbumInfoPopoverProps) => {
    const { t } = useTranslation();
    const [opened, setOpened] = useState(false);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const [anchor, setAnchor] = useState<null | {
        left: number;
        maxHeight: number;
        top: number;
    }>(null);

    // Keep the card pinned just below the trigger, clamped inside the viewport
    useLayoutEffect(() => {
        if (!opened) return undefined;

        let frame = 0;
        const update = () => {
            const trigger = triggerRef.current;
            if (!trigger) return;
            const rect = trigger.getBoundingClientRect();
            const width = panelRef.current?.offsetWidth ?? 380;
            const margin = 16;
            const left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
            const top = rect.bottom + 10;
            setAnchor({ left, maxHeight: Math.max(160, window.innerHeight - top - 110), top });
        };
        const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(update);
        };

        update();
        window.addEventListener('scroll', schedule, true);
        window.addEventListener('resize', schedule);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('scroll', schedule, true);
            window.removeEventListener('resize', schedule);
        };
    }, [opened]);

    // Close cleanly when switching to a different album
    useEffect(() => {
        setOpened(false);
        setAnchor(null);
    }, [album?.id]);

    // Close on Escape or clicking outside (never closes on scroll!)
    useEffect(() => {
        if (!opened) return undefined;

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setOpened(false);
            }
        };

        const onPointerDown = (e: PointerEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target) return;
            if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) {
                return;
            }
            // Don't dismiss when interacting with a Mantine portal (e.g. More context menu)
            if (target.closest('[data-portal="true"]')) {
                return;
            }
            setOpened(false);
        };

        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('pointerdown', onPointerDown, true);
        };
    }, [opened]);

    const statsItems = useMemo(() => {
        if (!album) return [];
        const items: Array<{ id: string; value: ReactNode | string | undefined }> = [];

        const originalDifferentFromRelease =
            album.originalDate && album.originalDate !== album.releaseDate;
        const originalYearDifferentFromRelease =
            album.originalYear &&
            album.releaseYear != null &&
            album.originalYear !== album.releaseYear;
        const trackYearRangeDifferent = album.trackYearRange?.max !== album.trackYearRange?.min;

        if (album.trackYearRange && trackYearRangeDifferent) {
            items.push({
                id: 'trackYearRange',
                value: `${album.trackYearRange.min}-${album.trackYearRange.max}`,
            });
        }

        if (album.originalDate && originalDifferentFromRelease) {
            items.push({
                id: 'originalDate',
                value: formatPartialIsoDateUTC(album.originalDate),
            });
        } else if (album.originalYear && originalYearDifferentFromRelease) {
            items.push({
                id: 'originalYear',
                value: `${album.originalYear}`,
            });
        }

        const prefixNecessary = items.length > 0;
        const releasePrefix = prefixNecessary ? `${t('page.albumDetail.released')} ` : '';
        if (album.releaseDate) {
            items.push({
                id: 'releaseDate',
                value: `${releasePrefix}${formatPartialIsoDateUTC(album.releaseDate)}`,
            });
        } else if (album.releaseYear != null && album.releaseYear > 0) {
            items.push({
                id: 'releaseYear',
                value: `${releasePrefix}${album.releaseYear}`,
            });
        }

        items.push(
            {
                id: 'songCount',
                value: t('entity.trackWithCount', { count: album.songCount || 0 }),
            },
            {
                id: 'duration',
                value: formatDurationString(album.duration || 0),
            },
            {
                id: 'size',
                value: album.size ? formatSizeString(album.size) : undefined,
            },
            {
                id: 'playCount',
                value: album.playCount ? t('entity.play', { count: album.playCount }) : undefined,
            },
        );

        return items.filter((item) => Boolean(item.value));
    }, [album, t]);

    const tagItems = useMemo(() => {
        if (!album) return [];
        const releaseTypes = [...(album.releaseTypes ?? [])];
        const hasCompilation = releaseTypes.some((type) => type.toLowerCase() === 'compilation');
        if (album.isCompilation && !hasCompilation) {
            releaseTypes.push('compilation');
        }

        const releaseTypeItems = normalizeReleaseTypes(releaseTypes, t).map((type) => ({
            id: `type-${type}`,
            value: titleCase(type),
        }));

        const releaseCountries =
            album.tags?.[RELEASE_COUNTRY_TAG]?.map((country) => ({
                id: `country-${country}`,
                value: country,
            })) || [];

        const releaseStatuses =
            album.tags?.[RELEASE_STATUS_TAG]?.map((status) => ({
                id: `status-${status}`,
                value: status,
            })) || [];

        const explicitItem =
            album.explicitStatus === ExplicitStatus.EXPLICIT
                ? [{ id: 'explicit', value: t('common.explicit') }]
                : album.explicitStatus === ExplicitStatus.CLEAN
                  ? [{ id: 'clean', value: t('common.clean') }]
                  : [];

        return [...releaseTypeItems, ...releaseCountries, ...releaseStatuses, ...explicitItem];
    }, [album, t]);

    const moodItems = useMemo(() => {
        return (
            album?.tags?.[MOOD_TAG]?.map((tag) => ({
                id: `mood-${tag}`,
                value: tag,
            })) || []
        );
    }, [album]);

    const groupingItems = useMemo(() => {
        if (!album) return [];
        return (
            album.tags?.[GROUPING_TAG]?.map((tag) => {
                if (album._serverType !== ServerType.NAVIDROME) {
                    return { id: tag, label: tag, url: null };
                }

                const searchParams = new URLSearchParams();
                const paramsWithCustom = setJsonSearchParam(
                    searchParams,
                    FILTER_KEYS.ALBUM._CUSTOM,
                    { grouping: [tag] },
                );
                return {
                    id: tag,
                    label: tag,
                    url: `${AppRoute.LIBRARY_ALBUMS}?${paramsWithCustom.toString()}`,
                };
            }) ?? []
        );
    }, [album]);

    const recordLabels = useMemo(() => {
        if (!album?.recordLabels || album.recordLabels.length === 0) return [];

        return album.recordLabels.map((label) => {
            if (album._serverType === ServerType.SUBSONIC) {
                return { id: label, label, url: null };
            }

            const searchParams = new URLSearchParams();
            const customFilters =
                album._serverType === ServerType.JELLYFIN
                    ? { Studios: [label] }
                    : { recordlabel: [label] };
            const paramsWithCustom = setJsonSearchParam(
                searchParams,
                FILTER_KEYS.ALBUM._CUSTOM,
                customFilters,
            );
            return {
                id: label,
                label,
                url: `${AppRoute.LIBRARY_ALBUMS}?${paramsWithCustom.toString()}`,
            };
        });
    }, [album]);

    const genres = album?.genres || [];
    const comment = album?.comment;
    const hasActions = Boolean(onRating || onFavorite || onMore);

    return (
        <>
            <button
                aria-expanded={opened}
                aria-label={t('common.info', { defaultValue: 'Information' })}
                className={styles.trigger}
                data-open={opened ? 'true' : undefined}
                onClick={() => setOpened((prev) => !prev)}
                ref={triggerRef}
                title={t('common.info', { defaultValue: 'Information' })}
                type="button"
            >
                <Icon icon="info" size="md" />
            </button>
            {typeof document !== 'undefined' &&
                createPortal(
                    <AnimatePresence>
                        {opened && (
                            <motion.div
                                animate="open"
                                aria-label={t('common.info', { defaultValue: 'Information' })}
                                className={styles.floatingCard}
                                exit="closed"
                                initial="closed"
                                ref={panelRef}
                                role="dialog"
                                style={anchor ?? { visibility: 'hidden' }}
                                variants={PANEL_VARIANTS}
                            >
                                <Stack className={styles.panel} gap="md">
                                    <Group justify="space-between" wrap="nowrap">
                                        <div className={styles.sectionLabel}>
                                            {t('common.overview', { defaultValue: 'OVERVIEW' })}
                                        </div>
                                        <button
                                            aria-label={t('common.close', {
                                                defaultValue: 'Close',
                                            })}
                                            className={styles.closeBtn}
                                            onClick={() => setOpened(false)}
                                            type="button"
                                        >
                                            <Icon icon="x" size="sm" />
                                        </button>
                                    </Group>

                                    {statsItems.length > 0 && (
                                        <div className={styles.statsLine}>
                                            {statsItems.map((item, index) => (
                                                <Fragment key={item.id}>
                                                    {index > 0 && (
                                                        <span className={styles.dot}>
                                                            <Separator />
                                                        </span>
                                                    )}
                                                    <span>{item.value}</span>
                                                </Fragment>
                                            ))}
                                        </div>
                                    )}

                                    {hasActions && (
                                        <Group
                                            className={styles.actionBar}
                                            justify="space-between"
                                            wrap="nowrap"
                                        >
                                            {onRating ? (
                                                <Rating
                                                    onChange={onRating}
                                                    readOnly={isMutatingRating}
                                                    size="md"
                                                    value={rating || 0}
                                                />
                                            ) : (
                                                <span />
                                            )}
                                            <Group gap="xs" wrap="nowrap">
                                                {onFavorite && (
                                                    <ActionIcon
                                                        disabled={isMutatingFavorite}
                                                        icon="favorite"
                                                        iconProps={{
                                                            fill: favorite ? 'primary' : undefined,
                                                        }}
                                                        onClick={onFavorite}
                                                        size="md"
                                                        variant="subtle"
                                                    />
                                                )}
                                                {onMore && (
                                                    <ActionIcon
                                                        icon="ellipsisHorizontal"
                                                        onClick={(e) => {
                                                            setOpened(false);
                                                            onMore(e);
                                                        }}
                                                        size="md"
                                                        variant="subtle"
                                                    />
                                                )}
                                            </Group>
                                        </Group>
                                    )}

                                    {genres.length > 0 && (
                                        <div className={styles.section}>
                                            <div className={styles.sectionLabel}>
                                                {t('entity.genre', { count: genres.length })}
                                            </div>
                                            <Pill.Group>
                                                {genres.map((genre) => (
                                                    <PillLink
                                                        className={styles.glassPill}
                                                        key={`genre-${genre.id}`}
                                                        onClick={() => setOpened(false)}
                                                        size="sm"
                                                        to={generatePath(
                                                            AppRoute.LIBRARY_GENRES_DETAIL,
                                                            {
                                                                genreId: genre.id,
                                                            },
                                                        )}
                                                    >
                                                        {genre.name}
                                                    </PillLink>
                                                ))}
                                            </Pill.Group>
                                        </div>
                                    )}

                                    {recordLabels.length > 0 && (
                                        <div className={styles.section}>
                                            <div className={styles.sectionLabel}>
                                                {t('common.recordLabel')}
                                            </div>
                                            <Pill.Group>
                                                {recordLabels.map((recordLabel) =>
                                                    recordLabel.url ? (
                                                        <PillLink
                                                            className={styles.glassPill}
                                                            key={`label-${recordLabel.id}`}
                                                            onClick={() => setOpened(false)}
                                                            size="sm"
                                                            to={recordLabel.url}
                                                        >
                                                            {recordLabel.label}
                                                        </PillLink>
                                                    ) : (
                                                        <Pill
                                                            className={styles.glassPill}
                                                            key={`label-${recordLabel.id}`}
                                                            size="sm"
                                                        >
                                                            {recordLabel.label}
                                                        </Pill>
                                                    ),
                                                )}
                                            </Pill.Group>
                                        </div>
                                    )}

                                    {tagItems.length > 0 && (
                                        <div className={styles.section}>
                                            <div className={styles.sectionLabel}>
                                                {t('common.tags')}
                                            </div>
                                            <Pill.Group>
                                                {tagItems.map((tag) => (
                                                    <Pill
                                                        className={styles.glassPill}
                                                        key={tag.id}
                                                        size="sm"
                                                    >
                                                        {tag.value}
                                                    </Pill>
                                                ))}
                                            </Pill.Group>
                                        </div>
                                    )}

                                    {moodItems.length > 0 && (
                                        <div className={styles.section}>
                                            <div className={styles.sectionLabel}>
                                                {t('common.mood')}
                                            </div>
                                            <Pill.Group>
                                                {moodItems.map((tag) => (
                                                    <Pill
                                                        className={styles.glassPill}
                                                        key={tag.id}
                                                        size="sm"
                                                    >
                                                        {tag.value}
                                                    </Pill>
                                                ))}
                                            </Pill.Group>
                                        </div>
                                    )}

                                    {groupingItems.length > 0 && (
                                        <div className={styles.section}>
                                            <div className={styles.sectionLabel}>
                                                {t('common.grouping')}
                                            </div>
                                            <Pill.Group>
                                                {groupingItems.map((item) =>
                                                    item.url ? (
                                                        <PillLink
                                                            className={styles.glassPill}
                                                            key={`grouping-${item.id}`}
                                                            onClick={() => setOpened(false)}
                                                            size="sm"
                                                            to={item.url}
                                                        >
                                                            {item.label}
                                                        </PillLink>
                                                    ) : (
                                                        <Pill
                                                            className={styles.glassPill}
                                                            key={`grouping-${item.id}`}
                                                            size="sm"
                                                        >
                                                            {item.label}
                                                        </Pill>
                                                    ),
                                                )}
                                            </Pill.Group>
                                        </div>
                                    )}

                                    {comment && (
                                        <div className={styles.section}>
                                            <Spoiler maxHeight={84}>
                                                <Text className={styles.comment} size="sm">
                                                    {replaceURLWithHTMLLinks(comment)}
                                                </Text>
                                            </Spoiler>
                                        </div>
                                    )}

                                    {album?.recordLabels && album.recordLabels.length > 0 && (
                                        <div className={styles.copyright}>
                                            {album.recordLabels.map((label) => (
                                                <div key={`copyright-${label}`}>
                                                    ℗
                                                    {album.releaseYear
                                                        ? ` ${album.releaseYear}`
                                                        : ''}{' '}
                                                    {label}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </Stack>
                            </motion.div>
                        )}
                    </AnimatePresence>,
                    document.body,
                )}
        </>
    );
};
