import { createTheme, ThemeProvider } from '@mui/material/styles';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { CollectionType } from '@jellyfin/sdk/lib/generated-client/models/collection-type';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockApiFns = vi.hoisted(() => ({
    getItems: vi.fn(),
    getResumeItems: vi.fn(),
    play: vi.fn(async () => undefined),
    getItemImageUrl: vi.fn(() => 'https://example.invalid/thumb.jpg'),
    getItemImageUrlById: vi.fn(() => 'https://example.invalid/thumb.jpg')
}));

const mockViewsState = vi.hoisted((): { items: BaseItemDto[] } => ({
    items: []
}));

vi.mock('@jellyfin/sdk/lib/utils/api/library-api', () => ({
    getLibraryApi: () => ({
        getItems: mockApiFns.getItems,
        getResumeItems: mockApiFns.getResumeItems
    })
}));

vi.mock('@jellyfin/sdk/lib/utils/api/image-api', () => ({
    getImageApi: () => ({
        getItemImageUrl: mockApiFns.getItemImageUrl,
        getItemImageUrlById: mockApiFns.getItemImageUrlById
    })
}));

vi.mock('hooks/api/useUserViews', () => ({
    useUserViews: () => ({
        data: { Items: mockViewsState.items },
        isPending: false
    })
}));

vi.mock('hooks/useApi', () => ({
    useApi: () => ({
        api: { basePath: 'https://example.invalid' },
        user: { Id: 'user-1' },
        __legacyApiClient__: {
            serverId: () => 'srv-1'
        }
    })
}));

vi.mock('hooks/useCurrentTab', () => ({
    default: () => ({ activeTab: 0 })
}));

vi.mock('hooks/useWebConfig', () => ({
    useWebConfig: () => ({ menuLinks: [] })
}));

vi.mock('apps/modern/features/libraries/hooks/api/useAncestors', () => ({
    useAncestors: () => ({ data: [] })
}));

vi.mock('apps/modern/components/LibraryIcon', () => ({
    default: () => React.createElement('span', { className: 'mock-lib-icon' })
}));

vi.mock('apps/modern/components/drawers/DrawerHeaderLink', () => ({
    default: () => React.createElement('span', { className: 'mock-drawer-header' })
}));

vi.mock('components/itemContextMenu', () => ({
    default: { show: vi.fn(async () => undefined) }
}));

vi.mock('components/playback/playbackmanager', () => ({
    playbackManager: {
        play: mockApiFns.play
    }
}));

vi.mock('components/router/appRouter', () => ({
    appRouter: {
        getRouteUrl: (item: BaseItemDto) => `#/details?id=${item.Id || ''}`
    }
}));

vi.mock('lib/globalize', () => ({
    default: {
        translate: (key: string) => (key === 'HeaderContinueWatching' ? 'Tiếp tục xem' : key),
        getCurrentLocale: () => 'vi'
    }
}));

vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: {
        currentApiClient: () => ({
            serverId: () => 'srv-1',
            getCurrentUserId: () => 'user-1'
        }),
        getApiClient: () => ({
            serverId: () => 'srv-1',
            getCurrentUserId: () => 'user-1'
        }),
        getApi: () => ({ basePath: 'https://example.invalid' })
    }
}));

vi.mock('utils/events', () => ({
    default: {
        on: vi.fn(),
        off: vi.fn(),
        trigger: vi.fn()
    }
}));

vi.mock('utils/query/queryClient', () => ({
    queryClient: {
        invalidateQueries: vi.fn(async () => undefined)
    }
}));

vi.mock('components/Page', () => ({
    default: ({ children }: { children?: React.ReactNode }) => React.createElement('div', { className: 'mock-page' }, children)
}));

import MainDrawerContent from 'apps/modern/components/drawers/MainDrawerContent';
import UserViewNav from 'apps/modern/components/AppToolbar/userViews/UserViewNav';
import ShortsRoute from 'apps/modern/routes/shorts';

import { loadYouTubeConfig } from '../../config';
import { mountLegacyCardEnhancer } from '../../components/LegacyCardEnhancer';
import ShortsPage from '../../components/ShortsPage';
import YouTubeHome from '../../components/YouTubeHome';

function createTestQueryClient(): QueryClient {
    return new QueryClient({
        defaultOptions: {
            queries: {
                retry: false
            }
        }
    });
}

async function flushUi(ticks = 5): Promise<void> {
    for (let i = 0; i < ticks; i++) {
        await act(async () => {
            await Promise.resolve();
            await new Promise(resolve => window.setTimeout(resolve, 0));
        });
    }
}

function makeTestLibraries(): BaseItemDto[] {
    return [
        {
            Id: 'lib-main',
            Name: 'yt-code',
            CollectionType: CollectionType.Homevideos
        },
        {
            Id: 'lib-hidden-short',
            Name: 'yt-game-short',
            CollectionType: CollectionType.Homevideos
        }
    ];
}

function makeTestVideos(): BaseItemDto[] {
    return [
        {
            Id: 'vid-long',
            Name: 'Long Tutorial Video',
            ParentId: 'lib-main',
            Width: 1920,
            Height: 1080,
            RunTimeTicks: 600 * 10_000_000,
            DateCreated: '2026-12-06T10:00:00Z',
            UserData: { Key: 'vid-long', PlaybackPositionTicks: 120 * 10_000_000 }
        },
        {
            Id: 'vid-short',
            Name: 'Portrait Clip',
            ParentId: 'lib-main',
            Width: 1080,
            Height: 1920,
            RunTimeTicks: 40 * 10_000_000,
            DateCreated: '2026-12-07T10:00:00Z'
        }
    ];
}

describe('hideContinueWatching and disabled shorts integration', () => {
    let container: HTMLDivElement;
    let root: Root | null = null;
    let unmountEnhancer: (() => void) | null = null;

    beforeEach(() => {
        (globalThis as Record<string, unknown>)['IS_REACT_ACT_ENVIRONMENT'] = true;
        vi.clearAllMocks();
        window.sessionStorage.clear();
        window.location.hash = '#/home';

        mockViewsState.items = makeTestLibraries();
        const videos = makeTestVideos();

        mockApiFns.getItems.mockImplementation(async (params: { parentId?: string; ids?: string[] }) => {
            if (Array.isArray(params.ids)) {
                return {
                    data: {
                        Items: videos.filter(v => params.ids?.includes(v.Id || ''))
                    }
                };
            }
            if (params.parentId === 'lib-hidden-short') {
                return {
                    data: {
                        Items: [{
                            Id: 'extra-short-1',
                            Name: 'Extra Hidden Short',
                            ParentId: 'lib-hidden-short',
                            Width: 1080,
                            Height: 1920,
                            RunTimeTicks: 30 * 10_000_000,
                            DateCreated: '2026-12-07T11:00:00Z'
                        }],
                        TotalRecordCount: 1
                    }
                };
            }
            return {
                data: {
                    Items: videos,
                    TotalRecordCount: videos.length
                }
            };
        });

        mockApiFns.getResumeItems.mockResolvedValue({
            data: {
                Items: [videos[0]]
            }
        });

        container = document.createElement('div');
        document.body.appendChild(container);
    });

    afterEach(async () => {
        unmountEnhancer?.();
        unmountEnhancer = null;
        if (root) {
            await act(async () => {
                root?.unmount();
            });
            root = null;
        }
        document.body.innerHTML = '';
        window.sessionStorage.clear();
        window.location.hash = '';
        vi.unstubAllGlobals();
    });

    it('hides Continue Watching, omits getResumeItems, and removes all Shorts UI in YouTubeHome when disabled', async () => {
        window.sessionStorage.setItem('jfYtHomeFormatFilter', 'short');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ui: { hideContinueWatching: true },
                hiddenLibraryIds: ['lib-hidden-short'],
                shorts: {
                    enabled: false,
                    showInNav: false,
                    showHomeShelf: false,
                    sourceLibraryIds: ['lib-hidden-short']
                }
            })
        }));
        await loadYouTubeConfig(true);

        const queryClient = createTestQueryClient();
        await act(async () => {
            root = createRoot(container);
            root.render(
                <QueryClientProvider client={queryClient}>
                    <YouTubeHome />
                </QueryClientProvider>
            );
        });
        await flushUi(6);

        expect(mockApiFns.getResumeItems).not.toHaveBeenCalled();
        expect(container.textContent).not.toContain('Tiếp tục xem');
        expect(container.textContent).not.toContain('Continue Watching');
        expect(container.querySelector('.yt-format-filter-bar')).toBeNull();
        expect(container.querySelector('.jf-hl-shorts-sub')).toBeNull();
        expect(container.querySelector('.jf-hl-short-badge')).toBeNull();
        expect(container.querySelector('.jf-hl-short-card')).toBeNull();
        expect(container.querySelector('.jf-hl-count')?.textContent).toBe('2 video');
        expect(container.textContent).toContain('Long Tutorial Video');
        expect(container.textContent).toContain('Portrait Clip');
        expect(container.textContent).not.toContain('Extra Hidden Short');

        const portraitCardLink = container.querySelector<HTMLAnchorElement>('a[data-item-id="vid-short"]');
        expect(portraitCardLink).not.toBeNull();
        await act(async () => {
            portraitCardLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        });
        expect(mockApiFns.play).toHaveBeenCalledWith({
            items: [expect.objectContaining({ Id: 'vid-short' })],
            startPositionTicks: 0,
            fullscreen: true
        });
    });

    it('renders Continue Watching and Shorts UI normally when hideContinueWatching is false and shorts.enabled is true', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ui: { hideContinueWatching: false },
                hiddenLibraryIds: ['lib-hidden-short'],
                shorts: {
                    enabled: true,
                    showInNav: true,
                    showHomeShelf: true,
                    sourceLibraryIds: ['lib-hidden-short']
                }
            })
        }));
        await loadYouTubeConfig(true);

        const queryClient = createTestQueryClient();
        await act(async () => {
            root = createRoot(container);
            root.render(
                <QueryClientProvider client={queryClient}>
                    <YouTubeHome />
                </QueryClientProvider>
            );
        });
        await flushUi(6);

        expect(mockApiFns.getResumeItems).toHaveBeenCalledTimes(1);
        expect(container.textContent).toContain('Tiếp tục xem');
        expect(container.querySelector('.yt-format-filter-bar')).not.toBeNull();
        expect(container.querySelector('.jf-hl-shorts-sub')).not.toBeNull();
        const counts = Array.from(container.querySelectorAll('.jf-hl-count')).map(el => el.textContent);
        expect(counts).toContain('1 video · 1 Shorts');
    });

    it('hides Shorts navigation links in UserViewNav and MainDrawerContent when shorts.enabled is false', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                shorts: {
                    enabled: false,
                    showInNav: true
                }
            })
        }));
        await loadYouTubeConfig(true);

        const theme = createTheme();
        const queryClient = createTestQueryClient();
        await act(async () => {
            root = createRoot(container);
            root.render(
                <ThemeProvider theme={theme}>
                    <QueryClientProvider client={queryClient}>
                        <MemoryRouter initialEntries={['/home']}>
                            <UserViewNav />
                            <MainDrawerContent />
                        </MemoryRouter>
                    </QueryClientProvider>
                </ThemeProvider>
            );
        });
        await flushUi(4);

        expect(container.querySelector('a[href="/shorts"]')).toBeNull();
        expect(container.textContent).not.toContain('Shorts');
    });

    it('redirects away from #/shorts and skips Shorts library fetches in ShortsPage and ShortsRoute when disabled', async () => {
        window.location.hash = '#/shorts';

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                shorts: {
                    enabled: false
                }
            })
        }));
        await loadYouTubeConfig(true);

        const queryClient = createTestQueryClient();
        await act(async () => {
            root = createRoot(container);
            root.render(
                <QueryClientProvider client={queryClient}>
                    <ShortsPage />
                </QueryClientProvider>
            );
        });
        await flushUi(4);

        expect(mockApiFns.getItems).not.toHaveBeenCalled();
        expect(window.location.hash).toBe('#/home');
        expect(container.querySelector('.jf-shorts-root')).toBeNull();

        await act(async () => {
            root?.render(
                <QueryClientProvider client={queryClient}>
                    <MemoryRouter initialEntries={['/shorts']}>
                        <Routes>
                            <Route path='/shorts' element={<ShortsRoute />} />
                            <Route path='/home' element={<div data-testid='home-target'>Home Target</div>} />
                        </Routes>
                    </MemoryRouter>
                </QueryClientProvider>
            );
        });
        await flushUi(4);

        expect(container.querySelector('[data-testid="home-target"]')?.textContent).toBe('Home Target');
        expect(container.querySelector('.jf-shorts-root')).toBeNull();
    });

    it('disables Shorts badges and FormatFilterBar in LegacyCardEnhancer when shorts.enabled is false', async () => {
        window.location.hash = '#/list?parentId=lib-main';
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                shorts: {
                    enabled: false
                }
            })
        }));
        await loadYouTubeConfig(true);

        const cardWrap = document.createElement('div');
        cardWrap.innerHTML = [
            '<div class="card" data-id="vid-long" data-serverid="srv-1" data-type="Video"><div class="cardScalable"></div></div>',
            '<div class="card" data-id="vid-short" data-serverid="srv-1" data-type="Video"><div class="cardScalable"></div></div>'
        ].join('');
        document.body.appendChild(cardWrap);

        unmountEnhancer = mountLegacyCardEnhancer();
        await act(async () => {
            await new Promise(resolve => window.setTimeout(resolve, 140));
            await Promise.resolve();
            await new Promise(resolve => window.setTimeout(resolve, 140));
        });

        const shortCard = document.querySelector('.card[data-id="vid-short"]');
        expect(shortCard?.getAttribute('data-yt-format')).toBeNull();
        expect(document.querySelector('.jf-yt-card-badge-short')).toBeNull();
        expect(document.querySelector('.yt-format-filter-bar')).toBeNull();
    });
});
