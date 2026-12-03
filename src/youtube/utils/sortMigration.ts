export const SORT_MIGRATION_FLAG_KEY = 'jf_default_sort_v1';

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isLegacySortByKey(key: string): boolean {
    return (key.startsWith('items-') || key.indexOf('-items-') !== -1) && key.endsWith('-sortby');
}

function isLegacySortOrderKey(key: string): boolean {
    return (key.startsWith('items-') || key.indexOf('-items-') !== -1) && key.endsWith('-sortorder');
}

function dispatchLocalStorageEvent(key: string): void {
    try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof StorageEvent === 'function') {
            window.dispatchEvent(new StorageEvent('local-storage', { key }));
        }
    } catch {
        // Ignore jsdom or unsupported StorageEvent constructor issues
    }
}

function collectStorageKeys(storage: Storage): string[] {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key) {
            keys.push(key);
        }
    }
    return keys;
}

function migrateReactViewKey(storage: Storage, key: string): boolean {
    const rawValue = storage.getItem(key);
    if (!rawValue) {
        return false;
    }

    try {
        const parsed = JSON.parse(rawValue) as unknown;
        const hasSortFields = isPlainObject(parsed)
            && (Object.prototype.hasOwnProperty.call(parsed, 'SortBy')
            || Object.prototype.hasOwnProperty.call(parsed, 'SortOrder'));

        if (!hasSortFields) {
            return false;
        }

        parsed['SortBy'] = ['DateCreated'];
        parsed['SortOrder'] = 'Descending';
        storage.setItem(key, JSON.stringify(parsed));
        return true;
    } catch {
        return false;
    }
}

function recordUpdatedKey(updatedKeys: string[], key: string): void {
    if (updatedKeys.indexOf(key) === -1) {
        updatedKeys.push(key);
    }
}

function migrateKey(storage: Storage, key: string, updatedKeys: string[]): void {
    if (key.indexOf(' - ') !== -1) {
        if (migrateReactViewKey(storage, key)) {
            recordUpdatedKey(updatedKeys, key);
        }
        return;
    }

    if (isLegacySortByKey(key)) {
        storage.setItem(key, 'DateCreated');
        recordUpdatedKey(updatedKeys, key);

        const orderKey = key.slice(0, -'-sortby'.length) + '-sortorder';
        storage.setItem(orderKey, 'Descending');
        recordUpdatedKey(updatedKeys, orderKey);
        return;
    }

    if (isLegacySortOrderKey(key)) {
        storage.setItem(key, 'Descending');
        recordUpdatedKey(updatedKeys, key);
    }
}

function resolveTargetStorage(storage?: Storage): Storage | undefined {
    try {
        return storage || (typeof window !== 'undefined' ? window.localStorage : undefined);
    } catch {
        return undefined;
    }
}

export function migrateDefaultSortPreferences(storage?: Storage): boolean {
    const targetStorage = resolveTargetStorage(storage);
    if (!targetStorage) {
        return false;
    }

    try {
        if (targetStorage.getItem(SORT_MIGRATION_FLAG_KEY) === '1') {
            return false;
        }

        const keys = collectStorageKeys(targetStorage);
        const updatedKeys: string[] = [];

        for (const key of keys) {
            migrateKey(targetStorage, key, updatedKeys);
        }

        if (typeof window !== 'undefined' && targetStorage === window.localStorage) {
            for (const key of updatedKeys) {
                dispatchLocalStorageEvent(key);
            }
        }

        targetStorage.setItem(SORT_MIGRATION_FLAG_KEY, '1');
        return true;
    } catch {
        return false;
    }
}
