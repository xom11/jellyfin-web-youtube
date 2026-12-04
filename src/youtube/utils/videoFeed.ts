import type { Api } from '@jellyfin/sdk';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { getImageApi } from '@jellyfin/sdk/lib/utils/api/image-api';

import globalize from 'lib/globalize';

import type { YouTubeWebConfig } from '../config';
import { getItemStatusInfo, type StatusFeedEntry, type StatusFeedState } from '../statusFeed';

import { matchStatusKey } from './configMatcher';

export type VideoStatusState = 'published' | 'unpublished' | null;

export const FEED_ITEM_FIELDS: ItemFields[] = [
    ItemFields.Path,
    ItemFields.DateCreated,
    ItemFields.Width,
    ItemFields.Height,
    ItemFields.PrimaryImageAspectRatio,
    ItemFields.MediaSourceCount,
    ItemFields.ParentId
];

export function isVietnameseLocale(): boolean {
    try {
        const loc = globalize.getCurrentLocale?.() || document.documentElement.lang || '';
        return loc.toLowerCase().startsWith('vi');
    } catch {
        return false;
    }
}

export function getCardThumbnailUrl(
    api: Api | undefined,
    item: BaseItemDto,
    fillWidth = 640
): string | undefined {
    if (!api || !item.Id) {
        return undefined;
    }

    const imageApi = getImageApi(api);

    if (item.ImageTags?.Primary) {
        return imageApi.getItemImageUrl(item, ImageType.Primary, {
            fillWidth,
            quality: 90
        });
    }

    if (item.ImageTags?.Thumb) {
        return imageApi.getItemImageUrl(item, ImageType.Thumb, {
            fillWidth,
            quality: 90
        });
    }

    if (item.BackdropImageTags && item.BackdropImageTags.length > 0) {
        return imageApi.getItemImageUrlById(item.Id, ImageType.Backdrop, {
            fillWidth,
            quality: 90,
            tag: item.BackdropImageTags[0]
        });
    }

    if (item.ParentThumbItemId && item.ParentThumbImageTag) {
        return imageApi.getItemImageUrlById(item.ParentThumbItemId, ImageType.Thumb, {
            fillWidth,
            quality: 90,
            tag: item.ParentThumbImageTag
        });
    }

    if (item.ParentBackdropItemId && item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0) {
        return imageApi.getItemImageUrlById(item.ParentBackdropItemId, ImageType.Backdrop, {
            fillWidth,
            quality: 90,
            tag: item.ParentBackdropImageTags[0]
        });
    }

    return undefined;
}

export function getStatusForPath(
    rawPath: string | null | undefined,
    isStatusFeedActive: boolean,
    config: YouTubeWebConfig,
    statusFeed: StatusFeedState
): { statusInfo: StatusFeedEntry | null; statusState: VideoStatusState } {
    if (!isStatusFeedActive) {
        return { statusInfo: null, statusState: null };
    }
    const key = matchStatusKey(rawPath, config.statusFeed?.keyRules);
    if (!key) {
        return { statusInfo: null, statusState: null };
    }
    const info = getItemStatusInfo(rawPath, config, statusFeed);
    return {
        statusInfo: info,
        statusState: info ? 'published' : 'unpublished'
    };
}
