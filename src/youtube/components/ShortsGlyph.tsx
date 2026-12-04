import React, { type FC } from 'react';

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
 * Red YouTube play badge icon.
 */
export const YouTubeLogoSvg: FC = () => (
    <svg viewBox='0 0 24 17' aria-hidden='true'>
        <rect width='24' height='17' rx='4.2' fill='#ff0033' />
        <path d='M9.8 12.2V4.8L16 8.5l-6.2 3.7z' fill='#ffffff' />
    </svg>
);
