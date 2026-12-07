import React, { type FC } from 'react';

import type { ShortFormatIcon } from '../config';
import type { StatusPlatform } from '../statusFeed';

interface SvgProps {
    size?: number;
    className?: string;
}

/**
 * Red YouTube Shorts play-lightning badge icon.
 */
export const ShortsLogoSvg: FC<SvgProps> = ({ size = 18, className }) => (
    <svg
        viewBox='0 0 24 24'
        width={size}
        height={size}
        className={className}
        aria-hidden='true'
    >
        <path
            d='M17.77 10.32l-1.2-.5L18 9.06a3.74 3.74 0 0 0-3.5-6.62L6.5 6.67A3.74 3.74 0 0 0 6.22 13.3l1.2.5-1.42.76a3.74 3.74 0 0 0 3.5 6.62l8-4.23a3.74 3.74 0 0 0 .27-6.63z'
            fill='#ff0033'
        />
        <path d='M10 15V9l5 3-5 3z' fill='#ffffff' />
    </svg>
);

/**
 * Monochrome Shorts nav glyph tinted by currentColor.
 */
export const ShortsNavIcon: FC<SvgProps> = ({ size = 18, className }) => (
    <svg
        viewBox='0 0 24 24'
        width={size}
        height={size}
        className={className}
        fill='currentColor'
        aria-hidden='true'
    >
        <path d='M17.77 10.32l-1.2-.5L18 9.06a3.74 3.74 0 0 0-3.5-6.62L6.5 6.67A3.74 3.74 0 0 0 6.22 13.3l1.2.5-1.42.76a3.74 3.74 0 0 0 3.5 6.62l8-4.23a3.74 3.74 0 0 0 .27-6.63zM10 15V9l5 3-5 3z' />
    </svg>
);

/**
 * Facebook Reels clapperboard badge icon (#1877f2).
 */
export const FacebookReelsLogoSvg: FC<SvgProps> = ({ size = 18, className }) => (
    <svg
        viewBox='0 0 24 24'
        width={size}
        height={size}
        className={className}
        aria-hidden='true'
    >
        <rect x='1' y='1' width='22' height='22' rx='6' fill='#1877f2' />
        <path
            d='M1 8.2h22M8.2 1l2.5 7.2M14.3 1l2.5 7.2'
            stroke='#ffffff'
            strokeWidth='1.5'
            strokeOpacity='0.92'
            fill='none'
        />
        <path d='M9.6 11.7v7.6l6.6-3.8-6.6-3.8z' fill='#ffffff' />
    </svg>
);

/**
 * Monochrome Facebook Reels nav glyph tinted by currentColor.
 */
export const FacebookReelsNavIcon: FC<SvgProps> = ({ size = 18, className }) => (
    <svg
        viewBox='0 0 24 24'
        width={size}
        height={size}
        className={className}
        fill='none'
        aria-hidden='true'
    >
        <rect x='2.5' y='2.5' width='19' height='19' rx='5' stroke='currentColor' strokeWidth='1.9' />
        <path d='M2.8 8.5h18.4M8.5 2.7l2.2 5.8M14.2 2.7l2.2 5.8' stroke='currentColor' strokeWidth='1.7' />
        <path d='M9.8 11.8v6.8l5.8-3.4-5.8-3.4z' fill='currentColor' />
    </svg>
);

/**
 * Red YouTube play badge icon.
 */
export const YouTubeLogoSvg: FC = () => (
    <svg viewBox='0 0 24 17' aria-hidden='true'>
        <rect width='24' height='17' rx='4.2' fill='#ff0033' />
        <path d='M9.8 12.2V4.8L16 8.5l-6.2 3.7z' fill='#ffffff' />
    </svg>
);

/**
 * Platform status badge matching either YouTube or Facebook Reels.
 */
export const PublishedPlatformBadgeSvg: FC<{ platform?: StatusPlatform }> = ({ platform }) => (
    platform === 'facebook-reels' ? <FacebookReelsLogoSvg size={20} /> : <YouTubeLogoSvg />
);

/**
 * Colored logo for short-form video surfaces (YouTube Shorts or Facebook Reels).
 */
export const ShortFormatLogoSvg: FC<SvgProps & { icon?: ShortFormatIcon }> = ({ icon, size = 18, className }) => (
    icon === 'facebook-reels' ?
        <FacebookReelsLogoSvg size={size} className={className} /> :
        <ShortsLogoSvg size={size} className={className} />
);

/**
 * Monochrome nav icon for short-form video surfaces (YouTube Shorts or Facebook Reels).
 */
export const ShortFormatNavIcon: FC<SvgProps & { icon?: ShortFormatIcon }> = ({ icon, size = 18, className }) => (
    icon === 'facebook-reels' ?
        <FacebookReelsNavIcon size={size} className={className} /> :
        <ShortsNavIcon size={size} className={className} />
);
