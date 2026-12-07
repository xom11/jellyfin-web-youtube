import React, { useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import { createPortal } from 'react-dom';
import Screenfull from 'screenfull';

import { clearBackdrop, setBackdropTransparency, TRANSPARENCY_LEVEL } from 'components/backdrop/backdrop';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import globalize from 'lib/globalize';
import { history as routerHistory } from 'RootAppRouter';
import Events from 'utils/events';

import { registerMiniPlayerHooks } from '../miniPlayerBus';
import { isNativeAndroidShell, isVideoRoute } from '../utils/platform';

import { isShortsWebPlayerActive } from './ShortsWebPlayerController';

import './MiniPlayerOverlay.scss';

interface MinimizeWindow extends Window {
    __jfMiniPlayerMinimizePending?: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_MINIMIZE_PATH = 'M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z';
const ICON_CLOSE_PATH = 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z';
const ICON_EXPAND_PATH = 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z';
const ICON_PLAY_PATH = 'M8 5v14l11-7z';
const ICON_PAUSE_PATH = 'M6 19h4V5H6v14zm8-14v14h4V5h-4z';

function setMinimizePendingFlag(pending: boolean): void {
    (window as MinimizeWindow).__jfMiniPlayerMinimizePending = pending;
}

function createSvgIcon(pathData: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    return svg;
}

function getCurrentPlayingTitle(): string {
    try {
        const player = playbackManager.getCurrentPlayer();
        const item = player ? playbackManager.currentItem(player) : null;
        return (item && item.Name) || '';
    } catch {
        return '';
    }
}

function hasActiveHtmlVideo(): boolean {
    const vc = document.querySelector<HTMLElement>('.videoPlayerContainer');
    const video = vc?.querySelector<HTMLVideoElement>('video');
    if (!vc || !video || video.ended || !(video.currentSrc || video.src)) {
        return false;
    }

    try {
        const player = playbackManager.getCurrentPlayer();
        return Boolean(player && player.isLocalPlayer && !player.isExternalPlayer && playbackManager.isPlayingVideo(player));
    } catch {
        return false;
    }
}

function resetContainerInlinePosition(el: HTMLElement): void {
    el.style.transform = '';
    el.style.opacity = '';
    el.style.transition = '';
    el.style.borderRadius = '';
    el.style.animation = '';
    el.style.removeProperty('right');
    el.style.removeProperty('bottom');
}

function restorePageFromVideoTransparency(): void {
    setBackdropTransparency(TRANSPARENCY_LEVEL.None);
    clearBackdrop(true);
    document.body.classList.remove('hide-scroll');
    document.documentElement.classList.remove('transparentDocument');
    const bg = document.querySelector('.backgroundContainer');
    if (bg) {
        bg.classList.remove('backgroundContainer-transparent');
    }
    const bd = document.querySelector('.backdropContainer');
    if (bd) {
        bd.classList.remove('hide');
    }
}

const MiniPlayerOverlay: FC = () => {
    const nativeAndroid = isNativeAndroidShell();
    const [miniContainer, setMiniContainer] = useState<HTMLElement | null>(null);
    const [title, setTitle] = useState('');
    const [isPaused, setIsPaused] = useState(false);
    const [progressPct, setProgressPct] = useState(0);

    const overlayRef = useRef<HTMLDivElement | null>(null);
    const miniActiveRef = useRef(false);
    const miniContainerRef = useRef<HTMLElement | null>(null);

    const leaveMiniModeUiOnly = useCallback(() => {
        miniActiveRef.current = false;
        const prevContainer = miniContainerRef.current;
        miniContainerRef.current = null;
        document.body.classList.remove('jf-mini-active');

        if (prevContainer) {
            prevContainer.classList.remove('jf-mini-mode', 'jf-mini-player');
            resetContainerInlinePosition(prevContainer);
        }

        const leftoverContainers = document.querySelectorAll<HTMLElement>('.videoPlayerContainer.jf-mini-mode, .videoPlayerContainer.jf-mini-player');
        for (const el of Array.from(leftoverContainers)) {
            el.classList.remove('jf-mini-mode', 'jf-mini-player');
            resetContainerInlinePosition(el);
        }

        setMiniContainer(null);
    }, []);

    const enterMiniMode = useCallback((): boolean => {
        if (nativeAndroid) {
            return false;
        }

        const vc = document.querySelector<HTMLElement>('.videoPlayerContainer');
        const video = vc?.querySelector<HTMLVideoElement>('video');
        if (!vc || !video || video.ended || !(video.currentSrc || video.src)) {
            return false;
        }

        leaveMiniModeUiOnly();
        resetContainerInlinePosition(vc);
        vc.classList.add('jf-mini-mode', 'jf-mini-player', 'videoPlayerContainer-onTop');
        restorePageFromVideoTransparency();
        document.body.classList.add('jf-mini-active');

        miniActiveRef.current = true;
        miniContainerRef.current = vc;

        const dur = video.duration;
        const pct = dur && Number.isFinite(dur) && dur > 0 ?
            Math.min(100, Math.max(0, (video.currentTime / dur) * 100)) :
            0;

        setTitle(getCurrentPlayingTitle());
        setIsPaused(video.paused);
        setProgressPct(pct);
        setMiniContainer(vc);
        return true;
    }, [leaveMiniModeUiOnly, nativeAndroid]);

    const minimizeActiveVideo = useCallback(() => {
        if (nativeAndroid || miniActiveRef.current || !hasActiveHtmlVideo()) {
            return;
        }

        if (Screenfull.isEnabled && Screenfull.isFullscreen) {
            void Screenfull.exit().catch(() => undefined);
        } else if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
            void document.exitFullscreen().catch(() => undefined);
        }

        setMinimizePendingFlag(true);
        enterMiniMode();

        if (routerHistory.location.key !== 'default' && window.history.length > 1) {
            void appRouter.back();
        } else {
            void appRouter.goHome();
        }
    }, [enterMiniMode, nativeAndroid]);

    const closeMiniPlayer = useCallback(() => {
        setMinimizePendingFlag(false);
        leaveMiniModeUiOnly();
        restorePageFromVideoTransparency();

        try {
            void Promise.resolve(playbackManager.stop()).catch(() => undefined);
        } catch {
            /* Ignore stop errors when player is already torn down. */
        }

        window.setTimeout(() => {
            if (!isVideoRoute() && !miniActiveRef.current && document.querySelector('.videoPlayerContainer')) {
                try {
                    const players = playbackManager.getPlayers() || [];
                    for (const player of players) {
                        if (player && typeof player.destroy === 'function') {
                            player.destroy();
                        }
                    }
                } catch {
                    /* Ignore cleanup errors on disconnected players. */
                }

                const staleContainers = document.querySelectorAll('.videoPlayerContainer');
                for (const el of Array.from(staleContainers)) {
                    el.remove();
                }
                restorePageFromVideoTransparency();
            }
        }, 150);
    }, [leaveMiniModeUiOnly]);

    const expandMiniPlayer = useCallback(() => {
        const vc = miniContainerRef.current || document.querySelector<HTMLElement>('.videoPlayerContainer');
        setMinimizePendingFlag(false);
        leaveMiniModeUiOnly();
        if (vc) {
            vc.classList.remove('videoPlayerContainer-onTop');
        }
        document.body.classList.add('hide-scroll');
        void appRouter.showVideoOsd();
    }, [leaveMiniModeUiOnly]);

    const toggleMiniPlayPause = useCallback(() => {
        if (typeof playbackManager.playPause === 'function') {
            playbackManager.playPause();
            return;
        }

        const container = miniContainerRef.current || document.querySelector<HTMLElement>('.videoPlayerContainer');
        const video = container?.querySelector<HTMLVideoElement>('video');
        if (video) {
            if (video.paused) {
                void video.play().catch(() => undefined);
            } else {
                video.pause();
            }
        }
    }, []);

    const handleExpandClick = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const overlay = overlayRef.current;
        if (overlay?.dataset.dragged === '1') {
            delete overlay.dataset.dragged;
            return;
        }
        expandMiniPlayer();
    }, [expandMiniPlayer]);

    const handleCloseClick = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        closeMiniPlayer();
    }, [closeMiniPlayer]);

    const handleTogglePlayPauseClick = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        toggleMiniPlayPause();
    }, [toggleMiniPlayPause]);

    const syncOsdMinimizeButton = useCallback((osdPage: Element | null) => {
        if (nativeAndroid || !osdPage) {
            return;
        }
        if (!hasActiveHtmlVideo()) {
            return;
        }

        const buttons = osdPage.querySelector('.videoOsdBottom .buttons');
        if (!buttons || buttons.querySelector('.jf-osd-minimize-btn')) {
            return;
        }

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'paper-icon-button-light autoSize jf-osd-minimize-btn';
        btn.title = 'Miniplayer';
        btn.setAttribute('aria-label', 'Miniplayer');
        btn.appendChild(createSvgIcon(ICON_MINIMIZE_PATH));
        btn.addEventListener('click', (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            minimizeActiveVideo();
        });

        const anchor = buttons.querySelector('.btnPip') || buttons.querySelector('.btnFullscreen');
        if (anchor && anchor.parentElement) {
            anchor.parentElement.insertBefore(btn, anchor);
        } else {
            buttons.appendChild(btn);
        }
    }, [minimizeActiveVideo, nativeAndroid]);

    // Subscribe to OSD lifecycle, playback events, and downward swipe-to-minimize gesture.
    useEffect(() => {
        if (nativeAndroid) {
            return undefined;
        }

        const onViewBeforeShow = (e: globalThis.Event) => {
            const target = e.target as HTMLElement | null;
            if (target?.id === 'videoOsdPage') {
                setMinimizePendingFlag(false);
                leaveMiniModeUiOnly();
                const vc = document.querySelector<HTMLElement>('.videoPlayerContainer');
                if (vc) {
                    vc.classList.remove('videoPlayerContainer-onTop');
                }
                syncOsdMinimizeButton(target);
            }
        };

        const onViewShow = (e: globalThis.Event) => {
            const target = e.target as HTMLElement | null;
            if (target?.id === 'videoOsdPage') {
                syncOsdMinimizeButton(target);
            } else if (miniActiveRef.current && !isVideoRoute()) {
                document.body.classList.remove('hide-scroll');
            }
        };

        const onPlaybackStart = () => {
            setMinimizePendingFlag(false);
            if (miniActiveRef.current && isVideoRoute()) {
                leaveMiniModeUiOnly();
            } else if (miniActiveRef.current) {
                setTitle(getCurrentPlayingTitle());
            }
            const osd = document.getElementById('videoOsdPage');
            if (osd) {
                syncOsdMinimizeButton(osd);
            }
        };

        const onPlayerChange = () => {
            if (miniActiveRef.current) {
                setTitle(getCurrentPlayingTitle());
            }
            const osd = document.getElementById('videoOsdPage');
            if (osd) {
                syncOsdMinimizeButton(osd);
            }
        };

        const onPlaybackStop = () => {
            setMinimizePendingFlag(false);
            leaveMiniModeUiOnly();
            if (!isVideoRoute()) {
                restorePageFromVideoTransparency();
            }
        };

        let downStartX = 0;
        let downStartY = 0;
        let downLock = 0;
        let downLastDy = 0;

        const onOsdTouchStart = (e: TouchEvent) => {
            if (!isVideoRoute() || miniActiveRef.current || isShortsWebPlayerActive() || e.touches.length !== 1) {
                return;
            }
            const target = e.target as Element | null;
            if (
                target
                && typeof target.closest === 'function'
                && target.closest(
                    '.videoOsdBottom, .osdHeader, .upNextContainer, .dialogContainer, .actionSheet, .selectionCommandsPanel, .jf-ch-drawer, .jf-ch-backdrop, .jf-ch-pill, .jf-web-shorts-rail, .mdl-slider, .sliderContainer, button, input, select, textarea, a'
                )
            ) {
                downLock = -1;
                return;
            }
            downStartX = e.touches[0].clientX;
            downStartY = e.touches[0].clientY;
            downLock = 0;
            downLastDy = 0;
        };

        const onOsdTouchMove = (e: TouchEvent) => {
            if (downLock === -1 || e.touches.length !== 1) {
                return;
            }
            if (!isVideoRoute() || miniActiveRef.current || isShortsWebPlayerActive()) {
                downLock = -1;
                return;
            }

            const dx = e.touches[0].clientX - downStartX;
            const dy = e.touches[0].clientY - downStartY;
            downLastDy = dy;

            if (downLock === 0) {
                if (Math.sqrt((dx * dx) + (dy * dy)) <= 12) {
                    return;
                }
                if (dy > 0 && dy > Math.abs(dx) * 1.3) {
                    downLock = 1;
                } else {
                    downLock = -1;
                    return;
                }
            }

            e.preventDefault();
            const vc = document.querySelector<HTMLElement>('.videoPlayerContainer');
            if (vc) {
                vc.style.transition = 'none';
                vc.style.transform = `translate3d(0, ${Math.min(dy * 0.45, 170)}px, 0) scale(${Math.max(0.78, 1 - (dy / 950))})`;
                vc.style.borderRadius = '14px';
            }
        };

        const endOsdSwipeDown = (e: TouchEvent) => {
            const wasLocked = downLock === 1;
            const dy = downLastDy;
            downLock = 0;

            const vc = document.querySelector<HTMLElement>('.videoPlayerContainer');
            if (vc && !miniActiveRef.current) {
                vc.style.transition = '';
                vc.style.transform = '';
                vc.style.borderRadius = '';
            }

            if (wasLocked && e.type === 'touchend' && isVideoRoute() && !miniActiveRef.current && dy > 72) {
                minimizeActiveVideo();
            }
        };

        const observer = new MutationObserver(() => {
            if (miniActiveRef.current && (!miniContainerRef.current || !miniContainerRef.current.isConnected)) {
                leaveMiniModeUiOnly();
                if (!isVideoRoute()) {
                    restorePageFromVideoTransparency();
                }
            }
            const osd = document.getElementById('videoOsdPage');
            if (osd && isVideoRoute()) {
                syncOsdMinimizeButton(osd);
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });

        document.addEventListener('viewbeforeshow', onViewBeforeShow, true);
        document.addEventListener('viewshow', onViewShow, true);
        document.addEventListener('touchstart', onOsdTouchStart, true);
        document.addEventListener('touchmove', onOsdTouchMove, { capture: true, passive: false });
        document.addEventListener('touchend', endOsdSwipeDown, true);
        document.addEventListener('touchcancel', endOsdSwipeDown, true);

        Events.on(playbackManager, 'playbackstart', onPlaybackStart);
        Events.on(playbackManager, 'playerchange', onPlayerChange);
        Events.on(playbackManager, 'playbackstop', onPlaybackStop);

        const initialOsd = document.getElementById('videoOsdPage');
        if (initialOsd) {
            syncOsdMinimizeButton(initialOsd);
        }

        return () => {
            observer.disconnect();
            document.removeEventListener('viewbeforeshow', onViewBeforeShow, true);
            document.removeEventListener('viewshow', onViewShow, true);
            document.removeEventListener('touchstart', onOsdTouchStart, true);
            document.removeEventListener('touchmove', onOsdTouchMove, true);
            document.removeEventListener('touchend', endOsdSwipeDown, true);
            document.removeEventListener('touchcancel', endOsdSwipeDown, true);

            Events.off(playbackManager, 'playbackstart', onPlaybackStart);
            Events.off(playbackManager, 'playerchange', onPlayerChange);
            Events.off(playbackManager, 'playbackstop', onPlaybackStop);

            leaveMiniModeUiOnly();
        };
    }, [leaveMiniModeUiOnly, minimizeActiveVideo, nativeAndroid, syncOsdMinimizeButton]);

    // Sync video progress/play-pause state and bind desktop drag + mobile swipe on the mini box.
    useEffect(() => {
        if (nativeAndroid || !miniContainer) {
            return undefined;
        }

        const video = miniContainer.querySelector<HTMLVideoElement>('video');
        const overlay = overlayRef.current;
        if (!video || !overlay) {
            return undefined;
        }

        const syncPlayState = () => {
            setIsPaused(video.paused);
        };

        const syncProgress = () => {
            const dur = video.duration;
            const pct = dur && Number.isFinite(dur) && dur > 0 ?
                Math.min(100, Math.max(0, (video.currentTime / dur) * 100)) :
                0;
            setProgressPct(pct);
        };

        const onEnded = () => {
            if (!miniContainer.isConnected || !video.currentSrc) {
                leaveMiniModeUiOnly();
            } else {
                syncPlayState();
            }
        };

        syncPlayState();
        syncProgress();

        video.addEventListener('play', syncPlayState);
        video.addEventListener('pause', syncPlayState);
        video.addEventListener('timeupdate', syncProgress);
        video.addEventListener('loadedmetadata', syncProgress);
        video.addEventListener('ended', onEnded);

        let mouseDragging = false;
        let mouseMoved = false;
        let dragStartX = 0;
        let dragStartY = 0;
        let dragStartRight = 0;
        let dragStartBottom = 0;
        let boxWidth = 340;
        let boxHeight = 192;

        const onWindowMouseMove = (e: MouseEvent) => {
            if (!mouseDragging) {
                return;
            }
            const dx = e.clientX - dragStartX;
            const dy = e.clientY - dragStartY;
            if (!mouseMoved && Math.sqrt((dx * dx) + (dy * dy)) <= 6) {
                return;
            }
            mouseMoved = true;
            overlay.dataset.dragged = '1';
            miniContainer.style.transition = 'none';

            const maxRight = Math.max(12, window.innerWidth - boxWidth - 12);
            const maxBottom = Math.max(12, window.innerHeight - boxHeight - 12);
            const nextRight = Math.min(maxRight, Math.max(12, dragStartRight - dx));
            const nextBottom = Math.min(maxBottom, Math.max(12, dragStartBottom - dy));

            miniContainer.style.setProperty('right', `${Math.round(nextRight)}px`, 'important');
            miniContainer.style.setProperty('bottom', `${Math.round(nextBottom)}px`, 'important');
        };

        const onWindowMouseUp = () => {
            if (!mouseDragging) {
                return;
            }
            mouseDragging = false;
            miniContainer.style.transition = '';
            window.removeEventListener('mousemove', onWindowMouseMove);
            window.removeEventListener('mouseup', onWindowMouseUp);

            if (mouseMoved) {
                window.setTimeout(() => {
                    delete overlay.dataset.dragged;
                }, 100);
            }
        };

        const onMouseDown = (e: MouseEvent) => {
            if (e.button !== 0) {
                return;
            }
            const target = e.target as Element | null;
            if (target?.closest?.('.jf-mini-btn')) {
                return;
            }
            const rect = miniContainer.getBoundingClientRect();
            mouseDragging = true;
            mouseMoved = false;
            dragStartX = e.clientX;
            dragStartY = e.clientY;
            dragStartRight = window.innerWidth - rect.right;
            dragStartBottom = window.innerHeight - rect.bottom;
            boxWidth = rect.width;
            boxHeight = rect.height;

            window.addEventListener('mousemove', onWindowMouseMove);
            window.addEventListener('mouseup', onWindowMouseUp);
        };

        let touchStartX = 0;
        let touchStartY = 0;
        let swipeLock: '' | 'down' | 'right' | 'up' | 'ignore' = '';
        let lastDx = 0;
        let lastDy = 0;

        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length !== 1) {
                return;
            }
            const target = e.target as Element | null;
            if (target?.closest?.('.jf-mini-btn')) {
                return;
            }
            touchStartX = e.touches[0].clientX;
            touchStartY = e.touches[0].clientY;
            swipeLock = '';
            lastDx = 0;
            lastDy = 0;
        };

        const onTouchMove = (e: TouchEvent) => {
            if (swipeLock === 'ignore' || e.touches.length !== 1) {
                return;
            }
            const dx = e.touches[0].clientX - touchStartX;
            const dy = e.touches[0].clientY - touchStartY;
            lastDx = dx;
            lastDy = dy;

            if (!swipeLock) {
                if (Math.sqrt((dx * dx) + (dy * dy)) <= 10) {
                    return;
                }
                if (dy > 0 && dy > Math.abs(dx) * 1.3) {
                    swipeLock = 'down';
                } else if (dx > 0 && dx > Math.abs(dy) * 1.3) {
                    swipeLock = 'right';
                } else if (dy < 0 && Math.abs(dy) > Math.abs(dx) * 1.3) {
                    swipeLock = 'up';
                } else {
                    swipeLock = 'ignore';
                    return;
                }
            }

            e.preventDefault();
            miniContainer.style.transition = 'none';

            if (swipeLock === 'down') {
                miniContainer.style.transform = `translate3d(0, ${Math.max(0, dy)}px, 0)`;
                miniContainer.style.opacity = String(Math.max(0.2, 1 - (dy / 160)));
            } else if (swipeLock === 'right') {
                miniContainer.style.transform = `translate3d(${Math.max(0, dx)}px, 0, 0)`;
                miniContainer.style.opacity = String(Math.max(0.2, 1 - (dx / 180)));
            } else {
                const clampedDy = Math.max(dy, -90);
                const scale = Math.min(1.08, 1 + (Math.abs(clampedDy) / 500));
                miniContainer.style.transform = `translate3d(0, ${clampedDy}px, 0) scale(${scale})`;
            }
        };

        const onTouchEnd = (e: TouchEvent) => {
            const prevLock = swipeLock;
            const dx = lastDx;
            const dy = lastDy;
            swipeLock = '';
            miniContainer.style.transition = '';
            miniContainer.style.transform = '';
            miniContainer.style.opacity = '';

            if (prevLock === 'down' || prevLock === 'right' || prevLock === 'up') {
                overlay.dataset.dragged = '1';
                window.setTimeout(() => {
                    delete overlay.dataset.dragged;
                }, 100);
            }

            if (e.type === 'touchend') {
                if ((prevLock === 'down' && dy > 64) || (prevLock === 'right' && dx > 72)) {
                    closeMiniPlayer();
                } else if (prevLock === 'up' && dy < -52) {
                    expandMiniPlayer();
                }
            }
        };

        overlay.addEventListener('mousedown', onMouseDown);
        overlay.addEventListener('touchstart', onTouchStart);
        overlay.addEventListener('touchmove', onTouchMove, { passive: false });
        overlay.addEventListener('touchend', onTouchEnd);
        overlay.addEventListener('touchcancel', onTouchEnd);

        return () => {
            video.removeEventListener('play', syncPlayState);
            video.removeEventListener('pause', syncPlayState);
            video.removeEventListener('timeupdate', syncProgress);
            video.removeEventListener('loadedmetadata', syncProgress);
            video.removeEventListener('ended', onEnded);

            window.removeEventListener('mousemove', onWindowMouseMove);
            window.removeEventListener('mouseup', onWindowMouseUp);
            overlay.removeEventListener('mousedown', onMouseDown);
            overlay.removeEventListener('touchstart', onTouchStart);
            overlay.removeEventListener('touchmove', onTouchMove);
            overlay.removeEventListener('touchend', onTouchEnd);
            overlay.removeEventListener('touchcancel', onTouchEnd);
        };
    }, [closeMiniPlayer, expandMiniPlayer, leaveMiniModeUiOnly, miniContainer, nativeAndroid]);

    useEffect(() => {
        if (nativeAndroid) {
            return undefined;
        }
        return registerMiniPlayerHooks({
            isActive: () => miniActiveRef.current,
            minimize: () => {
                if (miniActiveRef.current || !hasActiveHtmlVideo()) {
                    return false;
                }
                minimizeActiveVideo();
                return true;
            },
            expand: () => {
                if (!miniActiveRef.current) {
                    return false;
                }
                expandMiniPlayer();
                return true;
            }
        });
    }, [expandMiniPlayer, minimizeActiveVideo, nativeAndroid]);

    const progressStyle = useMemo(
        () => ({ width: `${progressPct.toFixed(2)}%` }),
        [progressPct]
    );

    if (nativeAndroid || !miniContainer) {
        return null;
    }

    const closeLabel = globalize.translate('ButtonClose');
    const playPauseLabel = isPaused ?
        globalize.translate('Play') :
        globalize.translate('ButtonPause');

    return createPortal(
        <div
            ref={overlayRef}
            className='jf-mini-overlay'
        >
            <button
                type='button'
                className='jf-mini-hitarea'
                aria-label='Expand'
                onClick={handleExpandClick}
            />
            <div className='jf-mini-top'>
                <span className='jf-mini-title'>{title}</span>
                <button
                    type='button'
                    className='jf-mini-btn'
                    title={closeLabel}
                    aria-label={closeLabel}
                    onClick={handleCloseClick}
                >
                    <svg viewBox='0 0 24 24' aria-hidden='true'>
                        <path d={ICON_CLOSE_PATH} />
                    </svg>
                </button>
            </div>
            <div className='jf-mini-bottom'>
                <button
                    type='button'
                    className='jf-mini-btn'
                    title={playPauseLabel}
                    aria-label={playPauseLabel}
                    onClick={handleTogglePlayPauseClick}
                >
                    <svg viewBox='0 0 24 24' aria-hidden='true'>
                        <path d={isPaused ? ICON_PLAY_PATH : ICON_PAUSE_PATH} />
                    </svg>
                </button>
                <button
                    type='button'
                    className='jf-mini-btn'
                    title='Expand'
                    aria-label='Expand'
                    onClick={handleExpandClick}
                >
                    <svg viewBox='0 0 24 24' aria-hidden='true'>
                        <path d={ICON_EXPAND_PATH} />
                    </svg>
                </button>
            </div>
            <div className='jf-mini-progress'>
                <div
                    className='jf-mini-progress-fill'
                    style={progressStyle}
                />
            </div>
        </div>,
        miniContainer
    );
};

export default MiniPlayerOverlay;
