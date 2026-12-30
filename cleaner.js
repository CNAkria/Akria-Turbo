/**
 * @file Akria-Turbo/cleaner.js
 * @description Akria-Turbo v2.0.0: Manual Historical Residue & Legacy Settings Cleaner
 *              (STRICTLY USER-TRIGGERED, ZERO AUTO-DELETION).
 *              Helps reclaim hundreds of KB from settings.json (which is serialized on
 *              every saveSettingsDebounced) after retiring BaiBai / MFI / luker-reply-queue.
 */

'use strict';

export const LEGACY_EXTENSION_SETTING_KEYS = Object.freeze([
    'baiBaiToolkit',
    'baibai_book',
    'baibai_pen',
    'baibai_exclude_settings',
    'baibai_api_channels',
    'MobileFocusInterceptor',
    'vertin-tips',
    'luker_live_notifier',
    'luker_reply_queue',
    'SPreset',
]);

export const LEGACY_DRAFT_EXACT_KEYS = Object.freeze([
    'promptFlowData',
    'spresetEditorDraftV2',
    'spresetEditorSession',
]);

export const LEGACY_DRAFT_PREFIXES = Object.freeze([
    'izumi_floating_window_',
]);

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

function utf8Bytes(str) {
    const s = String(str ?? '');
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    return s.length * 2;
}

export function formatBytesCompact(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function collectActiveEntityTokens(ctx) {
    const tokens = new Set();
    const addToken = (raw) => {
        const s = String(raw || '').trim();
        if (!s) return;
        tokens.add(s);
        tokens.add(s.toLowerCase());
        const noExt = s.replace(/\.(png|jpg|jpeg|webp|json|charx)$/i, '');
        if (noExt) {
            tokens.add(noExt);
            tokens.add(noExt.toLowerCase());
        }
    };

    const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    for (const c of chars) {
        if (!c) continue;
        addToken(c.name);
        addToken(c.avatar);
        addToken(c.data?.name);
        addToken(c.data?.character_book?.name);
    }

    try {
        const pm = ctx?.getPresetManager?.('openai');
        for (const p of (pm?.getAllPresets?.() || [])) addToken(p);
    } catch {}
    if (ctx?.openai?.settingNames && typeof ctx.openai.settingNames === 'object') {
        for (const k of Object.keys(ctx.openai.settingNames)) addToken(k);
    }
    return tokens;
}

function isAlertKeyForActiveEntity(key, activeTokens) {
    const suffix = String(key).replace(/^Alert(?:WI|Regex)_/, '').trim();
    if (!suffix) return true;
    const lower = suffix.toLowerCase();
    const noExt = suffix.replace(/\.(png|jpg|jpeg|webp|json|charx)$/i, '').toLowerCase();
    if (activeTokens.has(suffix) || activeTokens.has(lower) || activeTokens.has(noExt)) return true;
    for (const tok of activeTokens) {
        if (tok.length >= 3 && (lower === tok || lower.includes(tok) || tok.includes(noExt))) return true;
    }
    return false;
}

export function scanCleanableResidue(ctx = getCtx(), storage = globalThis.localStorage) {
    const extSettings = ctx?.extensionSettings || {};
    const legacyExtItems = [];
    let legacyExtBytes = 0;

    for (const key of LEGACY_EXTENSION_SETTING_KEYS) {
        if (!Object.hasOwn(extSettings, key) || extSettings[key] === undefined) continue;
        let serialized = '';
        try { serialized = JSON.stringify(extSettings[key]); } catch {}
        const bytes = utf8Bytes(serialized);
        legacyExtItems.push({ key, bytes });
        legacyExtBytes += bytes;
    }

    const activeTokens = collectActiveEntityTokens(ctx);
    const staleAlertItems = [];
    let protectedCount = 0;
    let staleAlertBytes = 0;

    const legacyDraftItems = [];
    let legacyDraftBytes = 0;

    if (storage && typeof storage.length === 'number' && typeof storage.key === 'function') {
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (!key) continue;
            const val = storage.getItem(key) ?? '';
            const bytes = utf8Bytes(key) + utf8Bytes(val);

            if (key.startsWith('AlertWI_') || key.startsWith('AlertRegex_')) {
                if (isAlertKeyForActiveEntity(key, activeTokens)) {
                    protectedCount++;
                } else {
                    staleAlertItems.push({ key, bytes });
                    staleAlertBytes += bytes;
                }
                continue;
            }
            if (LEGACY_DRAFT_EXACT_KEYS.includes(key) || LEGACY_DRAFT_PREFIXES.some(p => key.startsWith(p))) {
                legacyDraftItems.push({ key, bytes });
                legacyDraftBytes += bytes;
            }
        }
    }

    return {
        legacyExtSettings: { items: legacyExtItems, count: legacyExtItems.length, bytes: legacyExtBytes },
        staleAlertFlags: { items: staleAlertItems, count: staleAlertItems.length, bytes: staleAlertBytes, protectedCount },
        legacyLocalStorageDrafts: { items: legacyDraftItems, count: legacyDraftItems.length, bytes: legacyDraftBytes },
        totalBytes: legacyExtBytes + staleAlertBytes + legacyDraftBytes,
        totalCount: legacyExtItems.length + staleAlertItems.length + legacyDraftItems.length,
    };
}

export function executeResidueCleanup(
    ctx = getCtx(),
    storage = globalThis.localStorage,
    selection = { legacyExtSettings: false, staleAlertFlags: false, legacyLocalStorageDrafts: false },
    saveSettingsFn = null,
) {
    const scan = scanCleanableResidue(ctx, storage);
    let removedCount = 0;
    let freedBytes = 0;
    const removedKeys = [];

    if (selection.legacyExtSettings && ctx?.extensionSettings) {
        for (const item of scan.legacyExtSettings.items) {
            if (Object.hasOwn(ctx.extensionSettings, item.key)) {
                delete ctx.extensionSettings[item.key];
                removedCount++;
                freedBytes += item.bytes;
                removedKeys.push(`extensionSettings.${item.key}`);
            }
        }
        if (removedCount > 0) {
            if (typeof saveSettingsFn === 'function') saveSettingsFn();
            else ctx.saveSettingsDebounced?.();
        }
    }

    if (selection.staleAlertFlags && storage && typeof storage.removeItem === 'function') {
        for (const item of scan.staleAlertFlags.items) {
            try {
                storage.removeItem(item.key);
                removedCount++;
                freedBytes += item.bytes;
                removedKeys.push(`localStorage.${item.key}`);
            } catch {}
        }
    }

    if (selection.legacyLocalStorageDrafts && storage && typeof storage.removeItem === 'function') {
        for (const item of scan.legacyLocalStorageDrafts.items) {
            try {
                storage.removeItem(item.key);
                removedCount++;
                freedBytes += item.bytes;
                removedKeys.push(`localStorage.${item.key}`);
            } catch {}
        }
    }

    return { removedCount, freedBytes, removedKeys, protectedAlertCount: scan.staleAlertFlags.protectedCount };
}
