import type { ApiClient } from 'jellyfin-apiclient';

export interface NativeAndroidBridge {
    isEnabled?: () => boolean;
}

declare global {
    interface Window {
        NativePlayer?: NativeAndroidBridge;
        ExternalPlayer?: NativeAndroidBridge;
        ApiClient: ApiClient;
        Emby?: {
            Page?: {
                showItem?: (item: unknown, options?: unknown) => void;
            };
        };
        dashboardVersion?: string;
        Dashboard?: {
            navigate?: (url: string, preserveQueryString?: boolean) => Promise<void> | void;
            logout?: () => void;
            getCurrentUserId?: () => string;
            serverAddress?: () => string;
        };
    }
}

export function isNativeAndroidShell(): boolean {
    if (typeof window === 'undefined') {
        return false;
    }

    return Boolean(window.NativePlayer?.isEnabled?.() || window.ExternalPlayer?.isEnabled?.());
}

export function normalizeId(id: string | null | undefined): string {
    if (!id) {
        return '';
    }

    return id.trim().replace(/-/g, '').toLowerCase();
}

export function isJellyfinItem4K(
    item: { Width?: number | null; Height?: number | null } | null | undefined
): boolean {
    if (!item) {
        return false;
    }

    const w = typeof item.Width === 'number' && Number.isFinite(item.Width) ? item.Width : 0;
    const h = typeof item.Height === 'number' && Number.isFinite(item.Height) ? item.Height : 0;

    return Math.max(w, h) >= 3800;
}

export function getResolutionLabel(
    item: { Width?: number | null; Height?: number | null } | null | undefined
): string {
    if (!item) {
        return '';
    }

    const w = typeof item.Width === 'number' && Number.isFinite(item.Width) ? item.Width : 0;
    const h = typeof item.Height === 'number' && Number.isFinite(item.Height) ? item.Height : 0;

    if (w <= 0 || h <= 0) {
        return '';
    }

    return `${Math.round(w)}\u00d7${Math.round(h)}`;
}

export interface VideoRouteParams {
    itemId: string;
    serverId?: string;
}

function trimTrailingSlashes(value: string): string {
    let end = value.length;
    while (end > 0 && value.charAt(end - 1) === '/') {
        end--;
    }
    return end === value.length ? value : value.slice(0, end);
}

export function parseVideoRouteHash(hashOrUrl: string): VideoRouteParams | null {
    if (!hashOrUrl) {
        return null;
    }

    let target = hashOrUrl.trim();
    const hashIndex = target.indexOf('#');

    if (hashIndex !== -1) {
        const hashPart = target.slice(hashIndex + 1);
        if (hashPart.indexOf('/video') !== -1 || hashPart.indexOf('video?') !== -1) {
            target = hashPart;
        }
    }

    if (target.startsWith('!')) {
        target = target.slice(1);
    }

    const queryIndex = target.indexOf('?');
    if (queryIndex === -1) {
        return null;
    }

    const routePath = trimTrailingSlashes(target.slice(0, queryIndex)).toLowerCase();
    if (
        routePath !== '/video'
        && routePath !== 'video'
        && routePath !== '/video.html'
        && !routePath.endsWith('/video')
        && !routePath.endsWith('/video.html')
    ) {
        return null;
    }

    const queryString = target.slice(queryIndex + 1).split('#')[0];
    const params = new URLSearchParams(queryString);
    const itemId = (params.get('id') || '').trim();

    if (!itemId) {
        return null;
    }

    const serverId = (params.get('serverId') || '').trim();

    return serverId ? { itemId, serverId } : { itemId };
}

function getCurrentRoutePath(): string {
    if (typeof window === 'undefined' || !window.location) {
        return '';
    }

    let path = window.location.hash || '';
    if (path.startsWith('#')) {
        path = path.slice(1);
    }
    if (path.startsWith('!')) {
        path = path.slice(1);
    }

    if (!path) {
        path = window.location.pathname || '';
    }

    const queryIndex = path.indexOf('?');
    if (queryIndex !== -1) {
        path = path.slice(0, queryIndex);
    }

    path = path.toLowerCase();
    if (path.length > 1 && path.endsWith('/')) {
        path = path.slice(0, -1);
    }

    return path;
}

export function isHomeRoute(): boolean {
    const path = getCurrentRoutePath();
    return (
        path === '/home'
        || path === '/home.html'
        || path === '/'
        || path === ''
        || path === '/index.html'
    );
}

export function isVideoRoute(): boolean {
    const path = getCurrentRoutePath();
    return path === '/video' || path === '/video.html';
}

export function isAuthRoute(): boolean {
    const path = getCurrentRoutePath();
    return (
        path === '/login'
        || path === '/login.html'
        || path === '/selectserver'
        || path === '/selectserver.html'
        || path === '/addserver'
        || path === '/addserver.html'
        || path === '/forgotpassword'
        || path === '/forgotpassword.html'
        || path === '/forgotpasswordpin'
    );
}
