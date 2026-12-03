import classNames from 'classnames';
import React, { type FC, useCallback } from 'react';

export type StatusFilterValue = 'all' | 'unpublished' | 'published';

export interface StatusFilterCounts {
    all: number;
    unpublished: number;
    published: number;
}

export interface StatusFilterBarProps {
    value: StatusFilterValue;
    onChange: (next: StatusFilterValue) => void;
    counts?: StatusFilterCounts;
    allLabel?: string;
    unpublishedLabel?: string;
    publishedLabel?: string;
    feedLabel?: string;
    compact?: boolean;
    floating?: boolean;
    className?: string;
}

interface FilterOption {
    id: StatusFilterValue;
    label: string;
    count?: number;
}

/**
 * Pill filter control for toggling All / Unpublished / Published items when a status feed is active.
 */
export const StatusFilterBar: FC<StatusFilterBarProps> = ({
    value,
    onChange,
    counts,
    allLabel = 'All',
    unpublishedLabel = 'Unpublished',
    publishedLabel = 'Published',
    feedLabel,
    compact = false,
    floating = false,
    className
}) => {
    const handleChipClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const nextValue = event.currentTarget.dataset.statusFilter as StatusFilterValue | undefined;
        if (nextValue) {
            onChange(nextValue);
        }
    }, [ onChange ]);

    const options: FilterOption[] = [
        {
            id: 'all',
            label: allLabel,
            count: counts?.all
        },
        {
            id: 'unpublished',
            label: unpublishedLabel,
            count: counts?.unpublished
        },
        {
            id: 'published',
            label: publishedLabel,
            count: counts?.published
        }
    ];

    return (
        <div
            className={classNames(
                'yt-status-filter-bar',
                {
                    'yt-status-filter-bar--compact': compact,
                    'yt-status-filter-bar--floating': floating
                },
                className
            )}
            role='group'
            aria-label={feedLabel || 'Status filter'}
        >
            {floating && feedLabel && (
                <span className='yt-status-filter-title'>{feedLabel}</span>
            )}

            {options.map(option => {
                const isActive = value === option.id;
                const showCount = typeof option.count === 'number'
                    && (option.id !== 'all' || !compact);

                return (
                    <button
                        key={option.id}
                        type='button'
                        data-status-filter={option.id}
                        onClick={handleChipClick}
                        aria-pressed={isActive}
                        className={classNames(
                            'yt-status-filter-chip',
                            `yt-status-filter-chip--${option.id}`,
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

export default StatusFilterBar;
