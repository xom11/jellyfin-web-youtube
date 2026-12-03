import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

export interface LeafTopicEntry {
    id: string;
    folder: BaseItemDto;
    eyebrow: string;
    title: string;
    count: number;
    videos: BaseItemDto[];
    videoPaths: string[];
}

export function cleanTopicSegment(segment: string): string {
    const raw = String(segment || '').trim();
    if (!raw) {
        return '';
    }

    let i = 0;
    while (i < raw.length && raw.charCodeAt(i) >= 48 && raw.charCodeAt(i) <= 57) {
        i++;
    }
    if (i === 0) {
        return raw;
    }

    while (i < raw.length && raw.charAt(i) === ' ') {
        i++;
    }
    if (i >= raw.length || raw.charAt(i) !== '-') {
        return raw;
    }

    i++;
    while (i < raw.length && raw.charAt(i) === ' ') {
        i++;
    }
    const stripped = raw.slice(i).trim();
    return stripped || raw;
}

function normalizePath(path: string | null | undefined): string {
    const clean = String(path || '').replace(/\\/g, '/');
    let end = clean.length;
    while (end > 0 && clean.charAt(end - 1) === '/') {
        end--;
    }
    return end === clean.length ? clean : clean.slice(0, end);
}

function parentDir(normPath: string): string {
    const idx = normPath.lastIndexOf('/');
    return idx > 0 ? normPath.slice(0, idx) : '';
}

function getDateValue(item: BaseItemDto): number {
    const raw = item.DateCreated || item.PremiereDate || '';
    if (!raw) {
        return 0;
    }
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function sortVideosNewestFirst(videos: BaseItemDto[]): BaseItemDto[] {
    return videos.slice().sort((a, b) => {
        const diff = getDateValue(b) - getDateValue(a);
        if (diff !== 0) {
            return diff;
        }
        return String(a.Name || '').localeCompare(String(b.Name || ''), 'vi', {
            numeric: true,
            sensitivity: 'base'
        });
    });
}

export function buildLeafTopicEntries(
    libName: string,
    directItems: BaseItemDto[],
    allFolders: BaseItemDto[],
    allVideos: BaseItemDto[] = []
): LeafTopicEntry[] {
    const directFolders = directItems.filter(item => Boolean(item.IsFolder && item.Id));
    if (directFolders.length === 0) {
        return [];
    }

    const sortedVideos = sortVideosNewestFirst(allVideos);
    const directWithPath = directFolders.filter(item => Boolean(normalizePath(item.Path)));

    if (directWithPath.length === 0) {
        return directFolders
            .filter(folder => (folder.RecursiveItemCount ?? folder.ChildCount ?? 0) > 0)
            .sort((a, b) => String(a.Name || '').localeCompare(String(b.Name || ''), 'vi', {
                numeric: true,
                sensitivity: 'base'
            }))
            .map(folder => {
                const folderVideos = sortedVideos.filter(video => video.ParentId === folder.Id);
                const videoPaths = folderVideos
                    .map(video => video.Path || '')
                    .filter(Boolean);
                const count = folder.RecursiveItemCount ?? folder.ChildCount ?? folderVideos.length;
                return {
                    id: folder.Id || '',
                    folder,
                    eyebrow: String(libName || '').toUpperCase(),
                    title: cleanTopicSegment(folder.Name || 'Folder'),
                    count,
                    videos: folderVideos,
                    videoPaths
                };
            });
    }

    const rootPrefix = parentDir(normalizePath(directWithPath[0].Path));
    const normalizedFolders = allFolders
        .filter(folder => Boolean(folder.Id && normalizePath(folder.Path)))
        .map(folder => ({
            folder,
            normPath: normalizePath(folder.Path)
        }))
        .filter(({ normPath }) => !rootPrefix || normPath.startsWith(`${rootPrefix}/`));

    const leaves = normalizedFolders.filter(({ normPath, folder }) => {
        const hasChildFolder = normalizedFolders.some(
            other => other.normPath.startsWith(`${normPath}/`)
        );
        if (hasChildFolder) {
            return false;
        }
        const count = folder.RecursiveItemCount ?? folder.ChildCount ?? 0;
        return count > 0;
    });

    leaves.sort((a, b) => {
        const relA = rootPrefix ? a.normPath.slice(rootPrefix.length + 1) : a.normPath;
        const relB = rootPrefix ? b.normPath.slice(rootPrefix.length + 1) : b.normPath;
        return relA.localeCompare(relB, 'vi', {
            numeric: true,
            sensitivity: 'base'
        });
    });

    const leafRecords = leaves.map(({ folder, normPath }) => ({
        folder,
        normPath,
        prefix: `${normPath}/`,
        videos: [] as BaseItemDto[],
        videoPaths: [] as string[]
    }));

    const byDepth = leafRecords.slice().sort((a, b) => b.prefix.length - a.prefix.length);

    for (const video of sortedVideos) {
        const videoNormPath = normalizePath(video.Path);
        if (!videoNormPath) {
            continue;
        }
        const owner = byDepth.find(leaf => videoNormPath.startsWith(leaf.prefix));
        if (owner) {
            owner.videos.push(video);
            if (video.Path) {
                owner.videoPaths.push(String(video.Path));
            }
        }
    }

    const fallbackEyebrow = String(libName || 'LIBRARY').toUpperCase();

    return leafRecords.map(({ folder, normPath, videos, videoPaths }) => {
        const rel = rootPrefix ? normPath.slice(rootPrefix.length + 1) : (folder.Name || '');
        const parts = rel
            .split('/')
            .filter(Boolean)
            .map(cleanTopicSegment)
            .filter(Boolean);

        const eyebrow = parts.length >= 2 ? parts.slice(0, -1).join(' \u00b7 ') : fallbackEyebrow;
        const title = parts.length >= 1 ?
            parts[parts.length - 1] :
            cleanTopicSegment(folder.Name || 'Folder');
        const count = folder.RecursiveItemCount ?? folder.ChildCount ?? videos.length;

        return {
            id: folder.Id || '',
            folder,
            eyebrow,
            title,
            count,
            videos,
            videoPaths
        };
    });
}
