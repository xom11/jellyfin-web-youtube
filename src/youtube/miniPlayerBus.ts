export interface MiniPlayerBusHooks {
    isActive: () => boolean;
    minimize: () => boolean;
    expand: () => boolean;
}

let activeHooks: MiniPlayerBusHooks | null = null;

export function registerMiniPlayerHooks(hooks: MiniPlayerBusHooks): () => void {
    activeHooks = hooks;
    return () => {
        if (activeHooks === hooks) {
            activeHooks = null;
        }
    };
}

export function isMiniPlayerActive(): boolean {
    return Boolean(activeHooks?.isActive());
}

export function toggleMiniPlayer(): boolean {
    if (!activeHooks) {
        return false;
    }

    if (activeHooks.isActive()) {
        return activeHooks.expand();
    }

    return activeHooks.minimize();
}
