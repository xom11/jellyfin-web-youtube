const TICKS_PER_SECOND = 10000000;

function pad2(value: number): string {
    return value < 10 ? `0${value}` : String(value);
}

export function formatClockSeconds(sec: number): string {
    const safeSec = typeof sec === 'number' && Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
    const hours = Math.floor(safeSec / 3600);
    const minutes = Math.floor((safeSec % 3600) / 60);
    const seconds = safeSec % 60;

    if (hours > 0) {
        return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
    }

    return `${minutes}:${pad2(seconds)}`;
}

export function formatDurationTicks(ticks: number | null | undefined): string {
    if (ticks == null || typeof ticks !== 'number' || !Number.isFinite(ticks) || ticks <= 0) {
        return '';
    }

    return formatClockSeconds(Math.floor(ticks / TICKS_PER_SECOND));
}

export function formatShortDate(isoDate: string | null | undefined): string {
    if (!isoDate) {
        return '';
    }

    const trimmed = isoDate.trim();
    if (!trimmed) {
        return '';
    }

    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (dateOnlyMatch) {
        return `${dateOnlyMatch[3]}/${dateOnlyMatch[2]}/${dateOnlyMatch[1]}`;
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
        return '';
    }

    return `${pad2(parsed.getDate())}/${pad2(parsed.getMonth() + 1)}/${parsed.getFullYear()}`;
}

interface RelativeUnitRule {
    maxSeconds: number;
    divisor: number;
    singular: string;
    plural: string;
}

const RELATIVE_UNIT_RULES: RelativeUnitRule[] = [
    { maxSeconds: 3600, divisor: 60, singular: '1 minute ago', plural: 'minutes ago' },
    { maxSeconds: 86400, divisor: 3600, singular: '1 hour ago', plural: 'hours ago' },
    { maxSeconds: 604800, divisor: 86400, singular: '1 day ago', plural: 'days ago' },
    { maxSeconds: 2592000, divisor: 604800, singular: '1 week ago', plural: 'weeks ago' },
    { maxSeconds: 31536000, divisor: 2592000, singular: '1 month ago', plural: 'months ago' }
];

function formatRelativeElapsed(diffSeconds: number): string {
    if (diffSeconds < 60) {
        return 'just now';
    }

    for (const rule of RELATIVE_UNIT_RULES) {
        if (diffSeconds < rule.maxSeconds) {
            const count = Math.floor(diffSeconds / rule.divisor);
            return count === 1 ? rule.singular : `${count} ${rule.plural}`;
        }
    }

    const years = Math.floor(diffSeconds / 31536000);
    return years === 1 ? '1 year ago' : `${years} years ago`;
}

export function formatRelativeDate(isoDate: string | null | undefined): string {
    if (!isoDate) {
        return '';
    }

    const parsed = new Date(isoDate.trim());
    if (Number.isNaN(parsed.getTime())) {
        return '';
    }

    const diffSeconds = Math.floor((Date.now() - parsed.getTime()) / 1000);
    if (diffSeconds < 0) {
        return diffSeconds > -60 ? 'just now' : formatShortDate(isoDate);
    }

    return formatRelativeElapsed(diffSeconds);
}

export interface WatchProgressInfo {
    played: boolean;
    positionTicks: number;
    pct: number;
}

export function getWatchProgress(
    item: {
        RunTimeTicks?: number | null;
        UserData?: {
            Played?: boolean;
            PlaybackPositionTicks?: number | null;
            PlayedPercentage?: number | null;
        } | null;
    } | null | undefined
): WatchProgressInfo {
    if (!item || !item.UserData) {
        return {
            played: false,
            positionTicks: 0,
            pct: 0
        };
    }

    const userData = item.UserData;
    const played = Boolean(userData.Played);
    const positionTicks = typeof userData.PlaybackPositionTicks === 'number'
        && Number.isFinite(userData.PlaybackPositionTicks)
        && userData.PlaybackPositionTicks > 0 ?
        userData.PlaybackPositionTicks :
        0;

    if (played) {
        return {
            played: true,
            positionTicks,
            pct: 100
        };
    }

    const runTimeTicks = typeof item.RunTimeTicks === 'number'
        && Number.isFinite(item.RunTimeTicks)
        && item.RunTimeTicks > 0 ?
        item.RunTimeTicks :
        0;

    let rawPct = 0;
    if (
        typeof userData.PlayedPercentage === 'number'
        && Number.isFinite(userData.PlayedPercentage)
        && userData.PlayedPercentage > 0
    ) {
        rawPct = userData.PlayedPercentage;
    } else if (positionTicks > 0 && runTimeTicks > 0) {
        rawPct = (positionTicks / runTimeTicks) * 100;
    }

    const pct = rawPct > 0 && rawPct < 100 ? Math.min(99.5, Math.max(1.5, rawPct)) : 0;

    return {
        played: false,
        positionTicks,
        pct
    };
}
