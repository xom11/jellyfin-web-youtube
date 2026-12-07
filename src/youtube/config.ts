import { normalizeId } from './utils/platform';

export type StatusKeyRuleType = 'prefix-library' | 'flat-prefix';

export interface StatusKeyRule {
    type: StatusKeyRuleType;
    prefix: string;
    libraryPrefix?: string;
    preserveSubdirsFor?: string[];
    flattenFolders?: Record<string, string>;
}

export interface StatusFeedConfig {
    url: string;
    pollIntervalMs?: number;
    label?: string;
    allLabel?: string;
    publishedLabel?: string;
    unpublishedLabel?: string;
    platformLabels?: Record<string, string>;
    keyRules?: StatusKeyRule[];
}

export interface LibrarySectionConfig {
    id?: string;
    nameMatch?: string;
    label?: string;
    icon?: string;
    color?: string;
    rgb?: string;
    strongColor?: string;
    folderDepth?: number;
    dividerBefore?: boolean;
}

export interface BrandingConfig {
    appTitle?: string;
    shortTitle?: string;
}

export interface YouTubeUiConfig {
    hideTopFavorites?: boolean;
    hideDesktopOverflowMore?: boolean;
    hideContinueWatching?: boolean;
}

export type ShortFormatIcon = 'youtube-shorts' | 'facebook-reels';

export interface ShortsConfig {
    enabled?: boolean;
    sourceLibraryIds?: string[];
    showInNav?: boolean;
    showHomeShelf?: boolean;
    label?: string;
    icon?: ShortFormatIcon;
}

export interface YouTubeWebConfig {
    branding?: BrandingConfig;
    ui?: YouTubeUiConfig;
    hiddenLibraryIds?: string[];
    sections?: LibrarySectionConfig[];
    statusFeed?: StatusFeedConfig;
    shorts?: ShortsConfig;
}

export const DEFAULT_YOUTUBE_CONFIG: YouTubeWebConfig = {
    branding: {
        appTitle: 'YouTube',
        shortTitle: 'YT'
    },
    ui: {
        hideTopFavorites: false,
        hideDesktopOverflowMore: false,
        hideContinueWatching: false
    },
    hiddenLibraryIds: [],
    sections: [],
    statusFeed: {
        url: '',
        pollIntervalMs: 60000,
        label: 'YouTube',
        allLabel: 'All',
        publishedLabel: 'Published',
        unpublishedLabel: 'Unpublished',
        keyRules: []
    },
    shorts: {
        enabled: true,
        sourceLibraryIds: [],
        showInNav: true,
        showHomeShelf: true,
        label: 'Shorts'
    }
};

const CONFIG_URL = 'data/config.json';
const CONFIG_TTL_MS = 60000;

let cachedConfig: YouTubeWebConfig = cloneDefaultConfig();
let lastLoadedAt = 0;
let hasLoaded = false;
let inFlightPromise: Promise<YouTubeWebConfig> | null = null;
let inFlightRequestId = 0;
let latestRequestId = 0;
const listeners = new Set<(cfg: YouTubeWebConfig) => void>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getTrimmedString(obj: Record<string, unknown>, key: string): string | undefined {
    const val = obj[key];
    if (typeof val !== 'string') {
        return undefined;
    }
    const trimmed = val.trim();
    return trimmed || undefined;
}

function cloneDefaultConfig(): YouTubeWebConfig {
    return {
        branding: {
            appTitle: DEFAULT_YOUTUBE_CONFIG.branding?.appTitle,
            shortTitle: DEFAULT_YOUTUBE_CONFIG.branding?.shortTitle
        },
        ui: {
            hideTopFavorites: Boolean(DEFAULT_YOUTUBE_CONFIG.ui?.hideTopFavorites),
            hideDesktopOverflowMore: Boolean(DEFAULT_YOUTUBE_CONFIG.ui?.hideDesktopOverflowMore),
            hideContinueWatching: Boolean(DEFAULT_YOUTUBE_CONFIG.ui?.hideContinueWatching)
        },
        hiddenLibraryIds: [],
        sections: [],
        statusFeed: {
            url: DEFAULT_YOUTUBE_CONFIG.statusFeed?.url || '',
            pollIntervalMs: DEFAULT_YOUTUBE_CONFIG.statusFeed?.pollIntervalMs,
            label: DEFAULT_YOUTUBE_CONFIG.statusFeed?.label,
            allLabel: DEFAULT_YOUTUBE_CONFIG.statusFeed?.allLabel,
            publishedLabel: DEFAULT_YOUTUBE_CONFIG.statusFeed?.publishedLabel,
            unpublishedLabel: DEFAULT_YOUTUBE_CONFIG.statusFeed?.unpublishedLabel,
            keyRules: []
        },
        shorts: {
            enabled: Boolean(DEFAULT_YOUTUBE_CONFIG.shorts?.enabled),
            sourceLibraryIds: [],
            showInNav: Boolean(DEFAULT_YOUTUBE_CONFIG.shorts?.showInNav),
            showHomeShelf: Boolean(DEFAULT_YOUTUBE_CONFIG.shorts?.showHomeShelf),
            label: DEFAULT_YOUTUBE_CONFIG.shorts?.label
        }
    };
}

function sanitizeNormalizedIdArray(rawIds: unknown): string[] | undefined {
    if (!Array.isArray(rawIds)) {
        return undefined;
    }

    const ids: string[] = [];
    for (const entry of rawIds) {
        if (typeof entry !== 'string') {
            continue;
        }
        const normalized = normalizeId(entry);
        if (normalized && ids.indexOf(normalized) === -1) {
            ids.push(normalized);
        }
    }
    return ids;
}

function sanitizeStringArray(rawValue: unknown): string[] | undefined {
    if (!Array.isArray(rawValue)) {
        return undefined;
    }

    const result: string[] = [];
    for (const entry of rawValue) {
        if (typeof entry === 'string' && entry.trim()) {
            result.push(entry.trim());
        }
    }
    return result;
}

function sanitizeStringRecord(rawValue: unknown): Record<string, string> | undefined {
    if (!isPlainObject(rawValue)) {
        return undefined;
    }

    const result: Record<string, string> = {};
    for (const key of Object.keys(rawValue)) {
        const val = getTrimmedString(rawValue, key);
        if (val) {
            result[key] = val;
        }
    }
    return result;
}

function sanitizeKeyRule(item: unknown): StatusKeyRule | null {
    if (!isPlainObject(item)) {
        return null;
    }

    const ruleType = item['type'];
    const prefix = item['prefix'];
    if ((ruleType !== 'prefix-library' && ruleType !== 'flat-prefix') || typeof prefix !== 'string' || !prefix) {
        return null;
    }

    const rule: StatusKeyRule = { type: ruleType, prefix };
    const libraryPrefix = getTrimmedString(item, 'libraryPrefix');
    if (libraryPrefix) {
        rule.libraryPrefix = libraryPrefix;
    }

    const subdirs = sanitizeStringArray(item['preserveSubdirsFor']);
    if (subdirs) {
        rule.preserveSubdirsFor = subdirs;
    }

    const flattenFolders = sanitizeStringRecord(item['flattenFolders']);
    if (flattenFolders) {
        rule.flattenFolders = flattenFolders;
    }

    return rule;
}

function sanitizeKeyRules(rawRules: unknown): StatusKeyRule[] {
    if (!Array.isArray(rawRules)) {
        return [];
    }

    const rules: StatusKeyRule[] = [];
    for (const item of rawRules) {
        const rule = sanitizeKeyRule(item);
        if (rule) {
            rules.push(rule);
        }
    }
    return rules;
}

const SECTION_STRING_KEYS: Array<keyof Omit<LibrarySectionConfig, 'id' | 'folderDepth' | 'dividerBefore'>> = [
    'nameMatch',
    'label',
    'icon',
    'color',
    'rgb',
    'strongColor'
];

function sanitizeSection(item: unknown): LibrarySectionConfig | null {
    if (!isPlainObject(item)) {
        return null;
    }

    const section: LibrarySectionConfig = {};
    if (typeof item['id'] === 'string') {
        const normalized = normalizeId(item['id']);
        if (normalized) {
            section.id = normalized;
        }
    }

    for (const key of SECTION_STRING_KEYS) {
        const val = getTrimmedString(item, key);
        if (val) {
            section[key] = val;
        }
    }

    const folderDepth = item['folderDepth'];
    if (typeof folderDepth === 'number' && Number.isFinite(folderDepth)) {
        section.folderDepth = folderDepth;
    }

    if (typeof item['dividerBefore'] === 'boolean') {
        section.dividerBefore = item['dividerBefore'];
    }

    return section;
}

function sanitizeSections(rawSections: unknown): LibrarySectionConfig[] {
    if (!Array.isArray(rawSections)) {
        return [];
    }

    const sections: LibrarySectionConfig[] = [];
    for (const item of rawSections) {
        const section = sanitizeSection(item);
        if (section) {
            sections.push(section);
        }
    }
    return sections;
}

function mergeBranding(rawBranding: unknown, merged: YouTubeWebConfig): void {
    if (!isPlainObject(rawBranding)) {
        return;
    }

    const appTitle = getTrimmedString(rawBranding, 'appTitle');
    if (appTitle) {
        merged.branding!.appTitle = appTitle;
    }

    const shortTitle = getTrimmedString(rawBranding, 'shortTitle');
    if (shortTitle) {
        merged.branding!.shortTitle = shortTitle;
    }
}

function mergeHiddenLibraryIds(rawHidden: unknown, merged: YouTubeWebConfig): void {
    const hiddenIds = sanitizeNormalizedIdArray(rawHidden);
    if (hiddenIds) {
        merged.hiddenLibraryIds = hiddenIds;
    }
}

function mergeShortsConfig(rawShorts: unknown, merged: YouTubeWebConfig): void {
    if (!isPlainObject(rawShorts)) {
        return;
    }

    if (typeof rawShorts['enabled'] === 'boolean') {
        merged.shorts!.enabled = rawShorts['enabled'];
    }
    if (typeof rawShorts['showInNav'] === 'boolean') {
        merged.shorts!.showInNav = rawShorts['showInNav'];
    }
    if (typeof rawShorts['showHomeShelf'] === 'boolean') {
        merged.shorts!.showHomeShelf = rawShorts['showHomeShelf'];
    }

    const label = getTrimmedString(rawShorts, 'label');
    if (label) {
        merged.shorts!.label = label;
    }

    const icon = rawShorts['icon'];
    if (icon === 'facebook-reels' || icon === 'youtube-shorts') {
        merged.shorts!.icon = icon;
    }

    const sourceIds = sanitizeNormalizedIdArray(rawShorts['sourceLibraryIds']);
    if (sourceIds) {
        merged.shorts!.sourceLibraryIds = sourceIds;
    }
}

function mergeStatusFeed(rawFeed: unknown, merged: YouTubeWebConfig): void {
    if (!isPlainObject(rawFeed)) {
        return;
    }

    if (typeof rawFeed['url'] === 'string') {
        merged.statusFeed!.url = rawFeed['url'].trim();
    }

    const pollInterval = rawFeed['pollIntervalMs'];
    if (typeof pollInterval === 'number' && Number.isFinite(pollInterval) && pollInterval > 0) {
        merged.statusFeed!.pollIntervalMs = pollInterval;
    }

    const label = getTrimmedString(rawFeed, 'label');
    if (label) {
        merged.statusFeed!.label = label;
    }

    const allLabel = getTrimmedString(rawFeed, 'allLabel');
    if (allLabel) {
        merged.statusFeed!.allLabel = allLabel;
    }

    const publishedLabel = getTrimmedString(rawFeed, 'publishedLabel');
    if (publishedLabel) {
        merged.statusFeed!.publishedLabel = publishedLabel;
    }

    const unpublishedLabel = getTrimmedString(rawFeed, 'unpublishedLabel');
    if (unpublishedLabel) {
        merged.statusFeed!.unpublishedLabel = unpublishedLabel;
    }

    const platformLabels = sanitizeStringRecord(rawFeed['platformLabels']);
    if (platformLabels && Object.keys(platformLabels).length > 0) {
        merged.statusFeed!.platformLabels = platformLabels;
    }

    merged.statusFeed!.keyRules = sanitizeKeyRules(rawFeed['keyRules']);
}

function mergeUiConfig(rawUi: unknown, merged: YouTubeWebConfig): void {
    if (!isPlainObject(rawUi)) {
        return;
    }

    if (typeof rawUi['hideTopFavorites'] === 'boolean') {
        merged.ui!.hideTopFavorites = rawUi['hideTopFavorites'];
    }
    if (typeof rawUi['hideDesktopOverflowMore'] === 'boolean') {
        merged.ui!.hideDesktopOverflowMore = rawUi['hideDesktopOverflowMore'];
    }
    if (typeof rawUi['hideContinueWatching'] === 'boolean') {
        merged.ui!.hideContinueWatching = rawUi['hideContinueWatching'];
    }
}

function mergeConfig(raw: unknown): YouTubeWebConfig {
    const merged = cloneDefaultConfig();
    if (!isPlainObject(raw)) {
        return merged;
    }

    mergeBranding(raw['branding'], merged);
    mergeUiConfig(raw['ui'], merged);
    mergeHiddenLibraryIds(raw['hiddenLibraryIds'], merged);

    if (Array.isArray(raw['sections'])) {
        merged.sections = sanitizeSections(raw['sections']);
    }

    mergeStatusFeed(raw['statusFeed'], merged);
    mergeShortsConfig(raw['shorts'], merged);
    return merged;
}

function notifyListeners(config: YouTubeWebConfig): void {
    listeners.forEach((listener) => {
        try {
            listener(config);
        } catch {
            // Ignore listener errors to avoid breaking other subscribers
        }
    });
}

export function getCachedYouTubeConfig(): YouTubeWebConfig {
    return cachedConfig;
}

export function hasYouTubeConfigLoaded(): boolean {
    return hasLoaded;
}

export function subscribeYouTubeConfig(listener: (cfg: YouTubeWebConfig) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export async function loadYouTubeConfig(force?: boolean): Promise<YouTubeWebConfig> {
    const now = Date.now();
    if (!force && hasLoaded && now - lastLoadedAt < CONFIG_TTL_MS) {
        return cachedConfig;
    }

    if (!force && inFlightPromise) {
        return inFlightPromise;
    }

    if (typeof fetch !== 'function') {
        hasLoaded = true;
        lastLoadedAt = Date.now();
        return cachedConfig;
    }

    const requestId = ++latestRequestId;
    const prevSignature = JSON.stringify(cachedConfig);
    inFlightRequestId = requestId;

    const requestPromise = (async () => {
        try {
            const response = await fetch(CONFIG_URL, { cache: 'no-store' });
            if (!response.ok) {
                if (requestId === latestRequestId) {
                    hasLoaded = true;
                    lastLoadedAt = Date.now();
                }
                return cachedConfig;
            }

            const raw = (await response.json()) as unknown;
            const nextConfig = mergeConfig(raw);
            if (requestId === latestRequestId) {
                cachedConfig = nextConfig;
                hasLoaded = true;
                lastLoadedAt = Date.now();
                if (JSON.stringify(nextConfig) !== prevSignature) {
                    notifyListeners(cachedConfig);
                }
            }
            return cachedConfig;
        } catch {
            if (requestId === latestRequestId) {
                hasLoaded = true;
                lastLoadedAt = Date.now();
            }
            return cachedConfig;
        } finally {
            if (inFlightRequestId === requestId) {
                inFlightPromise = null;
            }
        }
    })();

    inFlightPromise = requestPromise;
    return requestPromise;
}
