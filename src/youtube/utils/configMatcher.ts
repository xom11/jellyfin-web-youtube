import type { LibrarySectionConfig, StatusKeyRule, YouTubeWebConfig } from '../config';
import { normalizeId } from './platform';

interface PaletteEntry {
    color: string;
    rgb: string;
    strongColor: string;
}

const FALLBACK_PALETTE: PaletteEntry[] = [
    { color: '#ff0033', rgb: '255, 0, 51', strongColor: '#ff4e45' },
    { color: '#3ea6ff', rgb: '62, 166, 255', strongColor: '#65b8ff' },
    { color: '#2ba640', rgb: '43, 166, 64', strongColor: '#48c75e' },
    { color: '#f9a825', rgb: '249, 168, 37', strongColor: '#ffc107' },
    { color: '#ab47bc', rgb: '171, 71, 188', strongColor: '#ce93d8' },
    { color: '#26a69a', rgb: '38, 166, 154', strongColor: '#4db6ac' }
];

function trimLeadingSlashes(value: string): string {
    let start = 0;
    while (start < value.length && value.charAt(start) === '/') {
        start++;
    }
    return start === 0 ? value : value.slice(start);
}

function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charAt(end - 1) === '/') {
        end--;
    }
    return end === value.length ? value : value.slice(0, end);
}

function extractFileStem(normalizedPath: string): string {
    const lastSlash = normalizedPath.lastIndexOf('/');
    const baseName = lastSlash !== -1 ? normalizedPath.slice(lastSlash + 1) : normalizedPath;

    if (!baseName) {
        return '';
    }

    const dotIndex = baseName.lastIndexOf('.');
    return dotIndex > 0 ? baseName.slice(0, dotIndex) : baseName;
}

function matchPrefixLibraryRule(
    normalized: string,
    stem: string,
    rule: StatusKeyRule
): string {
    const rulePrefix = rule.prefix.replace(/\\/g, '/');
    const prefixWithSlash = rulePrefix.endsWith('/') ? rulePrefix : `${rulePrefix}/`;
    if (!normalized.startsWith(prefixWithSlash)) {
        return '';
    }

    const remainder = trimLeadingSlashes(normalized.slice(prefixWithSlash.length));
    const firstSlash = remainder.indexOf('/');
    if (firstSlash <= 0) {
        return '';
    }

    const lib = remainder.slice(0, firstSlash);
    const rel = remainder.slice(firstSlash + 1);
    if (!rel) {
        return '';
    }

    const preserveSubdirs = Array.isArray(rule.preserveSubdirsFor)
        && rule.preserveSubdirsFor.indexOf(lib) !== -1
        && rel.indexOf('/') !== -1;

    if (!preserveSubdirs) {
        return `${lib}/${stem}`;
    }

    const sub = rel.slice(0, rel.lastIndexOf('/'));
    const flatKey = `${lib}/${sub}`;
    const hasFlattened = Boolean(
        rule.flattenFolders
        && Object.prototype.hasOwnProperty.call(rule.flattenFolders, flatKey)
    );
    const flattened = hasFlattened ? trimTrailingSlashes(rule.flattenFolders![flatKey]) : '';
    return flattened ? `${flattened}/${stem}` : `${lib}/${sub}/${stem}`;
}

function matchFlatPrefixRule(
    normalized: string,
    stem: string,
    rule: StatusKeyRule
): string {
    const rulePrefix = rule.prefix.replace(/\\/g, '/');
    if (!rule.libraryPrefix || normalized.indexOf(rulePrefix) === -1) {
        return '';
    }

    const cleanLibPrefix = trimTrailingSlashes(rule.libraryPrefix);
    return cleanLibPrefix ? `${cleanLibPrefix}/${stem}` : '';
}

export function matchStatusKey(
    rawPath: string | null | undefined,
    keyRules?: StatusKeyRule[]
): string {
    if (!rawPath || !keyRules || keyRules.length === 0) {
        return '';
    }

    const normalized = rawPath.replace(/\\/g, '/').trim();
    const stem = normalized ? extractFileStem(normalized) : '';
    if (!stem) {
        return '';
    }

    for (const rule of keyRules) {
        if (!rule || !rule.prefix) {
            continue;
        }

        const matched = rule.type === 'prefix-library' ?
            matchPrefixLibraryRule(normalized, stem, rule) :
            matchFlatPrefixRule(normalized, stem, rule);

        if (matched) {
            return matched;
        }
    }

    return '';
}

export interface ResolvedLibraryAppearance {
    id: string;
    label: string;
    icon: string;
    hasCustomIcon: boolean;
    dividerBefore: boolean;
    color: string;
    rgb: string;
    strongColor: string;
    folderDepth: number;
    order: number;
}

function hashString(input: string): number {
    let hash = 0;
    for (let i = 0; i < input.length; i++) {
        hash = ((hash * 31) + input.charCodeAt(i)) | 0;
    }
    return Math.abs(hash);
}

function hexToRgb(hex: string): string {
    const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
    if (!match) {
        return '';
    }
    const raw = match[1];
    const r = parseInt(raw.slice(0, 2), 16);
    const g = parseInt(raw.slice(2, 4), 16);
    const b = parseInt(raw.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
}

function findSectionById(
    id: string,
    sections: LibrarySectionConfig[]
): { section: LibrarySectionConfig | null; index: number } {
    if (!id) {
        return { section: null, index: -1 };
    }

    for (let i = 0; i < sections.length; i++) {
        if (sections[i].id && normalizeId(sections[i].id) === id) {
            return { section: sections[i], index: i };
        }
    }

    return { section: null, index: -1 };
}

function findSectionByName(
    libName: string,
    sections: LibrarySectionConfig[]
): { section: LibrarySectionConfig | null; index: number } {
    const lowerName = libName.trim().toLowerCase();
    if (!lowerName) {
        return { section: null, index: -1 };
    }

    let partialIndex = -1;
    for (let i = 0; i < sections.length; i++) {
        const matchText = sections[i].nameMatch?.trim().toLowerCase();
        if (!matchText) {
            continue;
        }
        if (matchText === lowerName) {
            return { section: sections[i], index: i };
        }
        if (partialIndex === -1 && lowerName.indexOf(matchText) !== -1) {
            partialIndex = i;
        }
    }

    return partialIndex !== -1 ?
        { section: sections[partialIndex], index: partialIndex } :
        { section: null, index: -1 };
}

function findMatchedSection(
    id: string,
    libName: string,
    sections: LibrarySectionConfig[]
): { section: LibrarySectionConfig | null; index: number } {
    const byId = findSectionById(id, sections);
    return byId.index !== -1 ? byId : findSectionByName(libName, sections);
}

export function resolveLibraryAppearance(
    lib: { Id?: string | null; Name?: string | null },
    config: YouTubeWebConfig,
    fallbackIndex?: number
): ResolvedLibraryAppearance {
    const id = normalizeId(lib.Id);
    const rawName = (lib.Name || '').trim();
    const sections = config.sections || [];
    const matched = findMatchedSection(id, rawName, sections);
    const sec = matched.section;

    const hasFallbackIndex = typeof fallbackIndex === 'number' && Number.isFinite(fallbackIndex);
    const safeFallbackIndex = hasFallbackIndex ? Math.floor(fallbackIndex) : 0;
    const paletteIdx = hasFallbackIndex ?
        Math.abs(safeFallbackIndex) % FALLBACK_PALETTE.length :
        hashString(id || rawName) % FALLBACK_PALETTE.length;
    const palette = FALLBACK_PALETTE[paletteIdx];

    const color = sec?.color || palette.color;
    const derivedRgb = sec?.color ? hexToRgb(sec.color) : '';
    const rgb = sec?.rgb || derivedRgb || palette.rgb;
    const strongColor = sec?.strongColor || sec?.color || palette.strongColor;
    const label = sec?.label || rawName || 'Library';
    const icon = sec?.icon || 'folder';
    const hasCustomIcon = Boolean(sec?.icon);
    const dividerBefore = Boolean(sec?.dividerBefore);
    const folderDepth = typeof sec?.folderDepth === 'number'
        && Number.isFinite(sec.folderDepth)
        && sec.folderDepth >= 0 ?
        sec.folderDepth :
        0;
    const order = matched.index !== -1 ? matched.index : sections.length + safeFallbackIndex;

    return {
        id,
        label,
        icon,
        hasCustomIcon,
        dividerBefore,
        color,
        rgb,
        strongColor,
        folderDepth,
        order
    };
}

export function isLibraryHidden(
    libId: string | null | undefined,
    config: YouTubeWebConfig
): boolean {
    const norm = normalizeId(libId);
    if (!norm) {
        return false;
    }

    const hiddenIds = config.hiddenLibraryIds || [];
    for (const hiddenId of hiddenIds) {
        if (normalizeId(hiddenId) === norm) {
            return true;
        }
    }

    return false;
}
