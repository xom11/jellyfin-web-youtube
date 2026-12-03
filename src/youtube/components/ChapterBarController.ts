import escapeHtml from 'escape-html';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import type { ApiClient } from 'jellyfin-apiclient';

import { playbackManager } from 'components/playback/playbackmanager';
import globalize from 'lib/globalize';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import Events from 'utils/events';

import {
    findChapterIndexByTicks,
    normalizeChapters,
    type NormalizedChapterSegment
} from '../utils/chapters';
import { formatDurationTicks } from '../utils/formatting';
import { isNativeAndroidShell, normalizeId } from '../utils/platform';
import './ChapterBar.scss';

interface CachedChapterEntry {
    ts: number;
    itemId: string;
    mediaSourceId: string;
    runTimeTicks: number;
    segments: NormalizedChapterSegment[];
}

interface SegmentElementPair {
    wrap: HTMLDivElement;
    buf: HTMLDivElement;
    fill: HTMLDivElement;
}

interface SliderWithChapters extends HTMLInputElement {
    dragging?: boolean;
    getBubbleHtml?: (percent: number, value?: number) => string | null;
    updateBubbleHtml?: (bubble: HTMLElement, value: number) => boolean;
}

interface ActiveChapterState {
    osdPage: HTMLElement;
    itemId: string;
    mediaSourceId: string;
    segments: NormalizedChapterSegment[];
    runTimeTicks: number;
    sliderContainer: HTMLElement;
    trackEl: HTMLDivElement;
    segEls: SegmentElementPair[];
    pillRow: HTMLElement;
    pillTextEl: HTMLElement | null;
    chaptersBtn: HTMLElement | null;
    activeIndex: number;
    hoverIndex: number;
    cleanupSlider: () => void;
    cleanupVideo: () => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_CLOSE_PATH = 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z';
const ICON_ARROW_PATH = 'M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z';
const ICON_CHAPTERS_PATH = 'M4 6h2v2H4V6zm0 5h2v2H4v-2zm0 5h2v2H4v-2zm4-10h12v2H8V6zm0 5h12v2H8v-2zm0 5h12v2H8v-2z';
const CHAPTER_CACHE_TTL_MS = 60_000;

function createSvgIcon(pathData: string): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    return svg;
}

function getCurrentPlayingItem(): BaseItemDto | null {
    try {
        const player = playbackManager.getCurrentPlayer();
        return player ? playbackManager.currentItem(player) : null;
    } catch {
        return null;
    }
}

function getCurrentMediaSourceId(fallbackItemId: string): string {
    try {
        const player = playbackManager.getCurrentPlayer() as { streamInfo?: { mediaSource?: { Id?: string } } } | null;
        return player?.streamInfo?.mediaSource?.Id || fallbackItemId;
    } catch {
        return fallbackItemId;
    }
}

function getChapterThumbUrl(
    apiClient: ApiClient | undefined,
    itemId: string,
    seg: NormalizedChapterSegment
): string {
    if (!apiClient || !itemId || !seg.imageTag || seg.apiIndex < 0) {
        return '';
    }
    const opts = {
        type: 'Chapter',
        index: seg.apiIndex,
        tag: seg.imageTag,
        maxWidth: 320
    };
    if (typeof apiClient.getScaledImageUrl === 'function') {
        return apiClient.getScaledImageUrl(itemId, opts);
    }
    if (typeof apiClient.getImageUrl === 'function') {
        return apiClient.getImageUrl(itemId, opts);
    }
    return '';
}

function seekToChapterTicks(ticks: number): void {
    const targetTicks = Math.max(0, Math.round(ticks));
    if (typeof playbackManager.seek === 'function') {
        try {
            playbackManager.seek(targetTicks);
            return;
        } catch {
            /* Fall back to direct <video> seek if playbackManager cannot seek. */
        }
    }
    const video = document.querySelector<HTMLVideoElement>('.videoPlayerContainer video');
    if (video && Number.isFinite(targetTicks)) {
        video.currentTime = targetTicks / 10_000_000;
    }
}

function getActiveVideoTicks(osdPage: HTMLElement, runTimeTicks: number): number {
    const slider = osdPage.querySelector<SliderWithChapters>('.osdPositionSlider');
    if (slider?.dragging && runTimeTicks > 0) {
        const pct = Math.max(0, Math.min(100, parseFloat(slider.value) || 0));
        return (pct / 100) * runTimeTicks;
    }

    const video = document.querySelector<HTMLVideoElement>('.videoPlayerContainer video');
    if (video && Number.isFinite(video.currentTime) && video.currentTime >= 0) {
        return video.currentTime * 10_000_000;
    }

    if (slider && runTimeTicks > 0) {
        const pct = Math.max(0, Math.min(100, parseFloat(slider.value) || 0));
        return (pct / 100) * runTimeTicks;
    }

    return 0;
}

function computeSegmentBufferedBounds(
    seg: NormalizedChapterSegment,
    bufferedRanges: Array<{ start?: number; end?: number }>
): { start: number; end: number } {
    let bufStart = seg.endTicks;
    let bufEnd = seg.startTicks;
    for (const range of bufferedRanges) {
        const rStart = Number(range.start) || 0;
        const rEnd = Number(range.end) || 0;
        if (rEnd > seg.startTicks && rStart < seg.endTicks) {
            bufStart = Math.min(bufStart, Math.max(seg.startTicks, rStart));
            bufEnd = Math.max(bufEnd, Math.min(seg.endTicks, rEnd));
        }
    }
    return { start: bufStart, end: bufEnd };
}

function getSafeBufferedRanges(): Array<{ start?: number; end?: number }> {
    try {
        const player = playbackManager.getCurrentPlayer();
        return (player ? playbackManager.getBufferedRanges(player) : null) || [];
    } catch {
        return [];
    }
}

export function mountChapterBarController(): () => void {
    if (isNativeAndroidShell()) {
        return () => undefined;
    }

    const chaptersByItemId = new Map<string, CachedChapterEntry>();
    let activeState: ActiveChapterState | null = null;
    let drawerBackdrop: HTMLDivElement | null = null;
    let drawerEl: HTMLElement | null = null;
    let syncSeq = 0;

    const closeChaptersDrawer = () => {
        if (drawerBackdrop) {
            drawerBackdrop.remove();
            drawerBackdrop = null;
        }
        if (drawerEl) {
            drawerEl.remove();
            drawerEl = null;
        }
    };

    const updateDrawerActiveRow = (activeIndex: number) => {
        if (!drawerEl) {
            return;
        }
        const rows = drawerEl.querySelectorAll('.jf-ch-row');
        let idx = 0;
        for (const row of Array.from(rows)) {
            row.classList.toggle('is-active', idx === activeIndex);
            idx += 1;
        }
    };

    const renderChapterBarProgress = (ticks: number) => {
        if (!activeState || !activeState.segments.length) {
            return;
        }
        const { segments, segEls, pillTextEl } = activeState;
        const bufferedRanges = getSafeBufferedRanges();

        for (let i = 0; i < segments.length; i += 1) {
            const seg = segments[i];
            const elPair = segEls[i];
            if (!elPair) {
                continue;
            }
            const span = Math.max(1, seg.endTicks - seg.startTicks);
            const ratio = Math.max(0, Math.min(1, (ticks - seg.startTicks) / span));
            elPair.fill.style.width = `${(ratio * 100).toFixed(2)}%`;

            const bounds = computeSegmentBufferedBounds(seg, bufferedRanges);
            if (bounds.end > bounds.start) {
                const leftPct = ((bounds.start - seg.startTicks) / span) * 100;
                const widthPct = ((bounds.end - bounds.start) / span) * 100;
                elPair.buf.style.left = `${leftPct.toFixed(2)}%`;
                elPair.buf.style.width = `${widthPct.toFixed(2)}%`;
            } else {
                elPair.buf.style.left = '0%';
                elPair.buf.style.width = '0%';
            }
        }

        const activeIdx = findChapterIndexByTicks(segments, ticks);
        if (activeIdx !== activeState.activeIndex) {
            activeState.activeIndex = activeIdx;
            if (pillTextEl && activeIdx >= 0 && segments[activeIdx]) {
                pillTextEl.textContent = `Chapters: ${segments[activeIdx].name}`;
            }
            updateDrawerActiveRow(activeIdx);
        }
    };

    const setHoveredSegment = (hoverIdx: number) => {
        if (!activeState || activeState.hoverIndex === hoverIdx) {
            return;
        }
        activeState.hoverIndex = hoverIdx;
        for (let i = 0; i < activeState.segEls.length; i += 1) {
            activeState.segEls[i].wrap.classList.toggle('is-hovered', i === hoverIdx);
        }
    };

    const teardownVideoChapters = () => {
        if (!activeState) {
            return;
        }
        const st = activeState;
        activeState = null;
        st.cleanupSlider();
        st.cleanupVideo();
        st.sliderContainer.classList.remove('jf-has-chapters');
        const tracks = st.sliderContainer.querySelectorAll('.jf-ch-track');
        for (const el of Array.from(tracks)) {
            el.remove();
        }
        st.pillRow.classList.add('hide');
        if (st.chaptersBtn) {
            st.chaptersBtn.classList.add('hide');
        }
    };

    const openChaptersDrawer = (osdPage: HTMLElement) => {
        const st = activeState;
        if (!st || !st.segments.length) {
            return;
        }
        closeChaptersDrawer();

        const apiClient = ServerConnections.currentApiClient() || window.ApiClient;
        const currentTicks = getActiveVideoTicks(osdPage, st.runTimeTicks);
        const activeIdx = findChapterIndexByTicks(st.segments, currentTicks);

        const backdrop = document.createElement('div');
        backdrop.className = 'jf-ch-backdrop';
        backdrop.addEventListener('click', (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            closeChaptersDrawer();
        });

        const drawer = document.createElement('aside');
        drawer.className = 'jf-ch-drawer';
        drawer.setAttribute('role', 'dialog');
        drawer.setAttribute('aria-label', 'Chapters');

        const head = document.createElement('div');
        head.className = 'jf-ch-drawer-head';

        const title = document.createElement('h3');
        title.className = 'jf-ch-drawer-title';
        title.textContent = `Chapters (${st.segments.length})`;

        const closeLabel = globalize.translate('ButtonClose');
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'jf-ch-drawer-close';
        closeBtn.title = closeLabel;
        closeBtn.setAttribute('aria-label', closeLabel);
        closeBtn.appendChild(createSvgIcon(ICON_CLOSE_PATH));
        closeBtn.addEventListener('click', (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            closeChaptersDrawer();
        });

        head.appendChild(title);
        head.appendChild(closeBtn);

        const list = document.createElement('div');
        list.className = 'jf-ch-list';

        let activeRow: HTMLButtonElement | null = null;
        for (let idx = 0; idx < st.segments.length; idx += 1) {
            const seg = st.segments[idx];
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'jf-ch-row';
            if (idx === activeIdx) {
                row.classList.add('is-active');
                activeRow = row;
            }

            const thumb = document.createElement('div');
            thumb.className = 'jf-ch-row-thumb';
            const thumbUrl = getChapterThumbUrl(apiClient, st.mediaSourceId || st.itemId, seg);
            if (thumbUrl) {
                const img = document.createElement('img');
                img.loading = 'lazy';
                img.alt = seg.name;
                img.src = thumbUrl;
                thumb.appendChild(img);
            } else {
                const num = document.createElement('span');
                num.className = 'jf-ch-row-num';
                num.textContent = `#${idx + 1}`;
                thumb.appendChild(num);
            }

            const meta = document.createElement('div');
            meta.className = 'jf-ch-row-meta';

            const nameEl = document.createElement('span');
            nameEl.className = 'jf-ch-row-title';
            nameEl.textContent = seg.name;

            const timeEl = document.createElement('span');
            timeEl.className = 'jf-ch-row-time';
            timeEl.textContent = formatDurationTicks(seg.startTicks) || '0:00';

            meta.appendChild(nameEl);
            meta.appendChild(timeEl);
            row.appendChild(thumb);
            row.appendChild(meta);

            row.addEventListener('click', (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                seekToChapterTicks(seg.startTicks);
                renderChapterBarProgress(seg.startTicks);
                closeChaptersDrawer();
            });
            list.appendChild(row);
        }

        drawer.appendChild(head);
        drawer.appendChild(list);
        document.body.appendChild(backdrop);
        document.body.appendChild(drawer);
        drawerBackdrop = backdrop;
        drawerEl = drawer;

        if (activeRow) {
            const rowToFocus = activeRow;
            window.requestAnimationFrame(() => {
                try {
                    rowToFocus.scrollIntoView({ block: 'center' });
                } catch {
                    /* Ignore scroll errors on detached drawers. */
                }
            });
        }
    };

    const ensureOsdContainers = (osdPage: HTMLElement) => {
        const controls = osdPage.querySelector<HTMLElement>('.osdControls');
        const sliderContainer = osdPage.querySelector<HTMLElement>('.videoOsdBottom .sliderContainer');
        if (!controls || !sliderContainer) {
            return null;
        }

        let pillRow = controls.querySelector<HTMLElement>('.jf-ch-pill-row');
        if (!pillRow) {
            pillRow = document.createElement('div');
            pillRow.className = 'jf-ch-pill-row hide';

            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'jf-ch-pill';
            pill.title = 'Chapters';

            const dot = document.createElement('span');
            dot.className = 'jf-ch-pill-dot';

            const text = document.createElement('span');
            text.className = 'jf-ch-pill-text';

            const chev = document.createElement('span');
            chev.className = 'jf-ch-pill-chev';
            chev.appendChild(createSvgIcon(ICON_ARROW_PATH));

            pill.appendChild(dot);
            pill.appendChild(text);
            pill.appendChild(chev);
            pill.addEventListener('click', (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                openChaptersDrawer(osdPage);
            });
            pillRow.appendChild(pill);

            const sliderRow = sliderContainer.parentElement;
            if (sliderRow && sliderRow.parentElement === controls) {
                controls.insertBefore(pillRow, sliderRow);
            } else {
                controls.appendChild(pillRow);
            }
        }

        const buttons = osdPage.querySelector('.videoOsdBottom .buttons');
        let chaptersBtn = buttons?.querySelector<HTMLElement>('.jf-osd-chapters-btn') || null;
        if (buttons && !chaptersBtn) {
            chaptersBtn = document.createElement('button');
            (chaptersBtn as HTMLButtonElement).type = 'button';
            chaptersBtn.className = 'paper-icon-button-light autoSize jf-osd-chapters-btn hide';
            chaptersBtn.title = 'Chapters';
            chaptersBtn.setAttribute('aria-label', 'Chapters');
            chaptersBtn.appendChild(createSvgIcon(ICON_CHAPTERS_PATH));
            chaptersBtn.addEventListener('click', (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                openChaptersDrawer(osdPage);
            });

            const anchor = buttons.querySelector('.jf-osd-minimize-btn')
                || buttons.querySelector('.btnPip')
                || buttons.querySelector('.btnFullscreen');
            if (anchor && anchor.parentElement) {
                anchor.parentElement.insertBefore(chaptersBtn, anchor);
            } else {
                buttons.appendChild(chaptersBtn);
            }
        }

        return {
            sliderContainer,
            pillRow,
            pillTextEl: pillRow.querySelector<HTMLElement>('.jf-ch-pill-text'),
            chaptersBtn
        };
    };

    const fetchChaptersForItem = async (item: BaseItemDto): Promise<CachedChapterEntry | null> => {
        if (!item.Id) {
            return null;
        }
        const nid = normalizeId(item.Id);
        const now = Date.now();
        const cached = chaptersByItemId.get(nid);
        if (cached && now - cached.ts < CHAPTER_CACHE_TTL_MS) {
            return cached;
        }

        let fullItem = item;
        const hasChapters = Array.isArray(item.Chapters) && item.Chapters.length >= 2;
        const hasRunTime = typeof item.RunTimeTicks === 'number' && item.RunTimeTicks > 0;
        if (!hasChapters || !hasRunTime) {
            const apiClient = item.ServerId ?
                ServerConnections.getApiClient(item.ServerId) :
                ServerConnections.currentApiClient();
            const userId = apiClient?.getCurrentUserId();
            if (apiClient && userId) {
                try {
                    fullItem = (await apiClient.getItem(userId, item.Id)) || item;
                } catch {
                    /* Keep initial playback item metadata if fetch fails. */
                }
            }
        }

        const player = playbackManager.getCurrentPlayer();
        const fallbackDuration = player ? Number(playbackManager.duration(player) || 0) : 0;
        const runTimeTicks = Number(fullItem.RunTimeTicks || item.RunTimeTicks || fallbackDuration || 0);
        const segments = normalizeChapters(fullItem.Chapters, runTimeTicks);
        const entry: CachedChapterEntry = {
            ts: Date.now(),
            itemId: fullItem.Id || item.Id,
            mediaSourceId: getCurrentMediaSourceId(fullItem.Id || item.Id),
            runTimeTicks,
            segments
        };
        chaptersByItemId.set(nid, entry);
        return entry;
    };

    const syncVideoChaptersUi = async (osdPage: HTMLElement | null): Promise<void> => {
        if (!osdPage || !osdPage.isConnected || isNativeAndroidShell()) {
            return;
        }
        syncSeq += 1;
        const seq = syncSeq;
        const item = getCurrentPlayingItem();
        if (!item || !item.Id) {
            teardownVideoChapters();
            return;
        }

        const resolved = await fetchChaptersForItem(item);
        if (seq !== syncSeq || !osdPage.isConnected) {
            return;
        }
        if (!resolved || resolved.segments.length < 2) {
            teardownVideoChapters();
            return;
        }

        const ui = ensureOsdContainers(osdPage);
        if (!ui) {
            return;
        }

        teardownVideoChapters();

        const { segments, runTimeTicks } = resolved;
        const { sliderContainer, pillRow, pillTextEl, chaptersBtn } = ui;
        const slider = sliderContainer.querySelector<SliderWithChapters>('.osdPositionSlider');
        if (!slider) {
            return;
        }

        const track = document.createElement('div');
        track.className = 'jf-ch-track';
        const segEls: SegmentElementPair[] = segments.map((seg) => {
            const wrap = document.createElement('div');
            wrap.className = 'jf-ch-seg';
            const dur = Math.max(1, seg.endTicks - seg.startTicks);
            wrap.style.flex = `${dur} 0 0%`;

            const buf = document.createElement('div');
            buf.className = 'jf-ch-seg-buf';
            const fill = document.createElement('div');
            fill.className = 'jf-ch-seg-fill';

            wrap.appendChild(buf);
            wrap.appendChild(fill);
            track.appendChild(wrap);
            return { wrap, buf, fill };
        });

        sliderContainer.appendChild(track);
        sliderContainer.classList.add('jf-has-chapters');
        pillRow.classList.remove('hide');
        if (chaptersBtn) {
            chaptersBtn.classList.remove('hide');
        }

        const apiClient = (item.ServerId ?
            ServerConnections.getApiClient(item.ServerId) :
            ServerConnections.currentApiClient()) || window.ApiClient;
        const origGetBubbleHtml = slider.getBubbleHtml;
        const origUpdateBubbleHtml = slider.updateBubbleHtml;

        slider.updateBubbleHtml = (bubble: HTMLElement, value: number): boolean => {
            const handled = origUpdateBubbleHtml ? origUpdateBubbleHtml.call(slider, bubble, value) : false;
            if (!handled) {
                return false;
            }
            const ticks = (Math.max(0, Math.min(100, Number(value) || 0)) / 100) * runTimeTicks;
            const segIdx = findChapterIndexByTicks(segments, ticks);
            const seg = segIdx >= 0 ? segments[segIdx] : null;
            const dimName = bubble.querySelector<HTMLElement>('.chapterThumbText.chapterThumbText-dim');
            if (dimName && seg) {
                dimName.textContent = seg.name;
            }
            return true;
        };

        slider.getBubbleHtml = (percent: number): string | null => {
            const pct = Math.max(0, Math.min(100, Number(percent) || 0));
            const ticks = (pct / 100) * runTimeTicks;
            const segIdx = findChapterIndexByTicks(segments, ticks);
            const seg = segIdx >= 0 ? segments[segIdx] : null;
            if (!seg) {
                return origGetBubbleHtml ? origGetBubbleHtml.call(slider, percent) : null;
            }

            const thumbUrl = getChapterThumbUrl(apiClient, resolved.mediaSourceId || resolved.itemId, seg);
            const timeText = formatDurationTicks(ticks) || '0:00';
            let html = '<div class="chapterThumbContainer chapterBubblePosition">';
            if (thumbUrl) {
                html += `<img class="chapterThumb" src="${escapeHtml(thumbUrl)}" alt="" />`;
                html += '<div class="chapterThumbTextContainer">';
            } else {
                html += '<div class="chapterThumbTextContainer chapterBubblePosition">';
            }
            html += `<div class="chapterThumbText chapterThumbText-dim">${escapeHtml(seg.name)}</div>`;
            html += `<h2 class="chapterThumbText">${escapeHtml(timeText)}</h2>`;
            html += '</div></div>';
            return html;
        };

        const computeHoverIdx = (clientX: number): number => {
            const rect = track.getBoundingClientRect();
            if (!rect || rect.width <= 0) {
                return -1;
            }
            const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
            return findChapterIndexByTicks(segments, pct * runTimeTicks);
        };

        const onMouseMove = (e: MouseEvent) => {
            setHoveredSegment(computeHoverIdx(e.clientX));
        };

        const onMouseLeave = () => {
            setHoveredSegment(-1);
        };

        const onTouchMove = (e: TouchEvent) => {
            if (e.touches.length === 1) {
                setHoveredSegment(computeHoverIdx(e.touches[0].clientX));
            }
        };

        const onSliderInput = () => {
            const pct = Math.max(0, Math.min(100, parseFloat(slider.value) || 0));
            const ticks = (pct / 100) * runTimeTicks;
            renderChapterBarProgress(ticks);
            setHoveredSegment(findChapterIndexByTicks(segments, ticks));
        };

        const onSliderChange = () => {
            const pct = Math.max(0, Math.min(100, parseFloat(slider.value) || 0));
            renderChapterBarProgress((pct / 100) * runTimeTicks);
            setHoveredSegment(-1);
        };

        sliderContainer.addEventListener('mousemove', onMouseMove);
        sliderContainer.addEventListener('mouseleave', onMouseLeave);
        slider.addEventListener('touchmove', onTouchMove, { passive: true });
        slider.addEventListener('touchend', onMouseLeave);
        slider.addEventListener('touchcancel', onMouseLeave);
        slider.addEventListener('input', onSliderInput);
        slider.addEventListener('change', onSliderChange);

        const video = document.querySelector<HTMLVideoElement>('.videoPlayerContainer video');
        const onVideoTick = () => {
            renderChapterBarProgress(getActiveVideoTicks(osdPage, runTimeTicks));
        };
        if (video) {
            video.addEventListener('timeupdate', onVideoTick);
            video.addEventListener('seeked', onVideoTick);
            video.addEventListener('loadedmetadata', onVideoTick);
        }

        activeState = {
            osdPage,
            itemId: resolved.itemId,
            mediaSourceId: resolved.mediaSourceId,
            segments,
            runTimeTicks,
            sliderContainer,
            trackEl: track,
            segEls,
            pillRow,
            pillTextEl,
            chaptersBtn,
            activeIndex: -1,
            hoverIndex: -1,
            cleanupSlider: () => {
                sliderContainer.removeEventListener('mousemove', onMouseMove);
                sliderContainer.removeEventListener('mouseleave', onMouseLeave);
                slider.removeEventListener('touchmove', onTouchMove);
                slider.removeEventListener('touchend', onMouseLeave);
                slider.removeEventListener('touchcancel', onMouseLeave);
                slider.removeEventListener('input', onSliderInput);
                slider.removeEventListener('change', onSliderChange);
                slider.getBubbleHtml = origGetBubbleHtml;
                slider.updateBubbleHtml = origUpdateBubbleHtml;
            },
            cleanupVideo: () => {
                if (!video) {
                    return;
                }
                video.removeEventListener('timeupdate', onVideoTick);
                video.removeEventListener('seeked', onVideoTick);
                video.removeEventListener('loadedmetadata', onVideoTick);
            }
        };

        renderChapterBarProgress(getActiveVideoTicks(osdPage, runTimeTicks));
    };

    const onOsdViewShow = (e: globalThis.Event) => {
        const target = e.target as HTMLElement | null;
        if (target?.id === 'videoOsdPage') {
            void syncVideoChaptersUi(target);
        }
    };

    const onViewBeforeHide = (e: globalThis.Event) => {
        const target = e.target as HTMLElement | null;
        if (target?.id === 'videoOsdPage') {
            closeChaptersDrawer();
            teardownVideoChapters();
        }
    };

    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && drawerEl) {
            e.preventDefault();
            e.stopPropagation();
            closeChaptersDrawer();
        }
    };

    const onPlayerRefresh = () => {
        const osd = document.getElementById('videoOsdPage');
        if (osd) {
            void syncVideoChaptersUi(osd);
        }
    };

    const onPlaybackStop = () => {
        closeChaptersDrawer();
        teardownVideoChapters();
    };

    document.addEventListener('viewbeforeshow', onOsdViewShow, true);
    document.addEventListener('viewshow', onOsdViewShow, true);
    document.addEventListener('viewbeforehide', onViewBeforeHide, true);
    document.addEventListener('keydown', onKeyDown);

    Events.on(playbackManager, 'playbackstart', onPlayerRefresh);
    Events.on(playbackManager, 'playerchange', onPlayerRefresh);
    Events.on(playbackManager, 'playbackstop', onPlaybackStop);

    const existingOsd = document.getElementById('videoOsdPage');
    if (existingOsd) {
        void syncVideoChaptersUi(existingOsd);
    }

    return () => {
        syncSeq += 1;
        document.removeEventListener('viewbeforeshow', onOsdViewShow, true);
        document.removeEventListener('viewshow', onOsdViewShow, true);
        document.removeEventListener('viewbeforehide', onViewBeforeHide, true);
        document.removeEventListener('keydown', onKeyDown);

        Events.off(playbackManager, 'playbackstart', onPlayerRefresh);
        Events.off(playbackManager, 'playerchange', onPlayerRefresh);
        Events.off(playbackManager, 'playbackstop', onPlaybackStop);

        closeChaptersDrawer();
        teardownVideoChapters();
    };
}
