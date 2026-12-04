import classNames from 'classnames';
import React, { type FC, useCallback } from 'react';

import type { VideoFormatFilterValue } from '../utils/shorts';

export interface FormatFilterCounts {
    all: number;
    long: number;
    short: number;
}

export interface FormatFilterBarProps {
    value: VideoFormatFilterValue;
    onChange: (next: VideoFormatFilterValue) => void;
    counts?: FormatFilterCounts;
    allLabel?: string;
    longLabel?: string;
    shortLabel?: string;
    compact?: boolean;
    className?: string;
}

interface FormatOption {
    id: VideoFormatFilterValue;
    label: string;
    count?: number;
}

/**
 * Pill filter control for toggling All / Long Videos / Shorts across home and library views.
 */
export const FormatFilterBar: FC<FormatFilterBarProps> = ({
    value,
    onChange,
    counts,
    allLabel = 'Tất cả',
    longLabel = 'Video dài',
    shortLabel = 'Shorts',
    compact = false,
    className
}) => {
    const handleChipClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const nextValue = event.currentTarget.dataset.formatFilter as VideoFormatFilterValue | undefined;
        if (nextValue) {
            onChange(nextValue);
        }
    }, [ onChange ]);

    const options: FormatOption[] = [
        {
            id: 'all',
            label: allLabel,
            count: counts?.all
        },
        {
            id: 'long',
            label: longLabel,
            count: counts?.long
        },
        {
            id: 'short',
            label: shortLabel,
            count: counts?.short
        }
    ];

    return (
        <div
            className={classNames(
                'yt-status-filter-bar yt-format-filter-bar',
                { 'yt-status-filter-bar--compact': compact },
                className
            )}
            role='group'
            aria-label='Format filter'
        >
            {options.map(option => {
                const isActive = value === option.id;
                const showCount = typeof option.count === 'number';

                return (
                    <button
                        key={option.id}
                        type='button'
                        data-format-filter={option.id}
                        onClick={handleChipClick}
                        aria-pressed={isActive}
                        className={classNames(
                            'yt-status-filter-chip',
                            `yt-format-filter-chip--${option.id}`,
                            { 'is-active': isActive }
                        )}
                    >
                        <span>{option.label}</span>
                        {showCount && (
                            <span className='yt-status-filter-count'>{option.count}</span>
                        )}
                    </button>
                );
            })}
        </div>
    );
};

export default FormatFilterBar;
