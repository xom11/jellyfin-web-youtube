import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { CollectionType } from '@jellyfin/sdk/lib/generated-client/models/collection-type';
import React, { type FC } from 'react';

import LibraryIcon from 'apps/modern/components/LibraryIcon';

import type { ResolvedLibraryAppearance } from '../utils/configMatcher';

function hasNonAsciiChar(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        if (value.charCodeAt(i) > 127) {
            return true;
        }
    }
    return false;
}

export function renderLibraryGlyph(
    iconName: string,
    collectionType?: string | null,
    size = 18
): React.JSX.Element {
    const key = (iconName || '').trim().toLowerCase();

    if (iconName && hasNonAsciiChar(iconName)) {
        return <span aria-hidden='true'>{iconName}</span>;
    }

    if (collectionType === CollectionType.Playlists || key.indexOf('playlist') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z' />
            </svg>
        );
    }

    if (key.indexOf('hub') !== -1 || key.indexOf('network') !== -1 || key.indexOf('subnet') !== -1 || key.indexOf('share') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92 1.61 0 2.92-1.31 2.92-2.92s-1.31-2.92-2.92-2.92z' />
            </svg>
        );
    }

    if (key.indexOf('sigma') !== -1 || key.indexOf('math') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M18 4H6v2l6.5 6L6 18v2h12v-3h-7l5-5-5-5h7z' />
            </svg>
        );
    }

    if (key.indexOf('code') !== -1 || key.indexOf('terminal') !== -1 || key.indexOf('dev') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z' />
            </svg>
        );
    }

    if (key.indexOf('book') !== -1 || key.indexOf('school') !== -1 || key.indexOf('study') !== -1 || key.indexOf('learn') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M5 13.18v4L12 21l7-3.82v-4L12 17l-7-3.82zM12 3L1 9l11 6 9-4.91V17h2V9L12 3z' />
            </svg>
        );
    }

    if (key.indexOf('game') !== -1 || key.indexOf('sport') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M21.58 16.09l-1.09-7.66C20.21 6.46 18.52 5 16.53 5H7.47C5.48 5 3.79 6.46 3.51 8.43l-1.09 7.66C2.2 17.63 3.39 19 4.94 19c.68 0 1.32-.27 1.8-.75L9 16h6l2.25 2.25c.48.48 1.13.75 1.8.75 1.56 0 2.75-1.37 2.53-2.91zM11 11H9v2H8v-2H6v-1h2V8h1v2h2v1zm4-1c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1zm2 3c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z' />
            </svg>
        );
    }

    if (key.indexOf('camera') !== -1 || key.indexOf('photo') !== -1 || key.indexOf('vlog') !== -1 || key.indexOf('video') !== -1 || key.indexOf('play') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4z' />
            </svg>
        );
    }

    if (key.indexOf('film') !== -1 || key.indexOf('movie') !== -1 || collectionType === CollectionType.Movies) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z' />
            </svg>
        );
    }

    if (key.indexOf('tv') !== -1 || key.indexOf('show') !== -1 || collectionType === CollectionType.Tvshows) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M21 3H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5v2h8v-2h5a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 14H3V5h18v12z' />
            </svg>
        );
    }

    if (key.indexOf('music') !== -1 || key.indexOf('audio') !== -1 || collectionType === CollectionType.Music || collectionType === CollectionType.Musicvideos) {
        return (
            <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
                <path d='M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z' />
            </svg>
        );
    }

    return (
        <svg viewBox='0 0 24 24' width={size} height={size} fill='currentColor' aria-hidden='true'>
            <path d='M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z' />
        </svg>
    );
}

interface LibraryBrandIconProps {
    item: BaseItemDto;
    appearance?: ResolvedLibraryAppearance;
}

const LibraryBrandIcon: FC<LibraryBrandIconProps> = ({ item, appearance }) => {
    if (appearance?.hasCustomIcon) {
        return (
            <span className='jf-lib-icon-glyph' style={{ color: appearance.color }}>
                {renderLibraryGlyph(appearance.icon, item.CollectionType, 18)}
            </span>
        );
    }

    return <LibraryIcon item={item} />;
};

export default LibraryBrandIcon;
