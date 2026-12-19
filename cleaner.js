/**
 * @file Akria-Turbo/cleaner.js
 * @description Module Group 5: List Acceleration, Translate Save Guard & Manual Historical Residue Cleaner
 *   1. fastChatFileListEnabled + welcomeDirectOpenEnabled:
 *      Offscreen paint isolation for Manage Chat Files list, DOM auto-clear when popup closes,
 *      and direct opening of welcome-screen recent chats without double rendering.
 *   2. characterPanelTurboEnabled:
 *      Chinese Pinyin IME compositionstart/end debounce on #rm_search_bar, lazy avatar loading
 *      for character/persona/welcome thumbnails, and hotswap favorites DOM cache.
 *   3. translateSaveGuardEnabled:
 *      Skips redundant translate-extension saveChat() writes on MESSAGE_UPDATED when auto-translate
 *      is off and the message has no cached translation fields.
 *   4. Manual Historical Residue & Cache Cleaner (STRICTLY USER-TRIGGERED, NEVER AUTO-DELETES):
 *      - Category 1: Legacy optimization plugin extensionSettings (baiBaiToolkit + regexListGroups,
 *        baibai_book, baibai_pen, baibai_exclude_settings, baibai_api_channels,
 *        MobileFocusInterceptor, vertin-tips, SPreset).
 *      - Category 2: Stale localStorage AlertWI_* / AlertRegex_* keys that do NOT belong to any
 *        currently installed character or OpenAI preset (active allow flags are strictly protected).
 *      - Category 3: Idle large legacy localStorage drafts (promptFlowData, spresetEditorDraftV2,
 *        spresetEditorSession, izumi_floating_window_*).
 */

'use strict';

const STYLE_CHAT_LIST_ID = 'atb-style-chat-list';

export const LEGACY_EXTENSION_SETTING_KEYS = Object.freeze([
    'baiBaiToolkit',
    'baibai_book',
    'baibai_pen',
    'baibai_exclude_settings',
    'baibai_api_channels',
    'MobileFocusInterceptor',
    'vertin-tips',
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

let _chatListActive      = false;
let _welcomeDirectActive = false;
let _charPanelActive     = false;
let _translateGuardActive = false;

let _chatListObserver    = null;
let _welcomeCleanups     = [];
let _charPanelCleanups   = [];
let _charLazyObserver    = null;
let _origSaveChat        = null;
let _wrappedSaveChat     = null;
let _translateCleanups   = [];

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

function injectStyle(id, cssText) {
    if (typeof document === 'undefined') return;
    let el = document.getElementById(id);
    if (!el) {
        el = document.createElement('style');
        el.id = id;
        (document.head || document.documentElement).appendChild(el);
    }
    if (el.textContent !== cssText) el.textContent = cssText;
}

function removeStyle(id) {
    if (typeof document === 'undefined') return;
    document.getElementById(id)?.remove();
}

function utf8Bytes(str) {
    const s = String(str ?? '');
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(s).length;
    }
    return s.length * 2;
}

export function formatBytesCompact(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

// ============================================================================
// 1. fastChatFileListEnabled + welcomeDirectOpenEnabled
// ============================================================================
function activateFastChatFileList() {
    if (_chatListActive || typeof document === 'undefined') return;
    _chatListActive = true;
    injectStyle(STYLE_CHAT_LIST_ID, `
#select_chat_div .select_chat_block_wrapper,
.select_chat_block_wrapper,
.chatBackupsList .chatBackupsListItem {
    content-visibility: auto;
    contain-intrinsic-size: auto 64px;
    contain: layout style;
}
`);

    const popup = document.getElementById('shadow_select_chat_popup') || document.body;
    if (popup && typeof MutationObserver === 'function') {
        _chatListObserver = new MutationObserver(() => {
            if (!_chatListActive) return;
            const shadow = document.getElementById('shadow_select_chat_popup');
            if (!shadow) return;
            const hidden = shadow.style.display === 'none' || shadow.classList.contains('displayNone');
            if (hidden) {
                const list = document.getElementById('select_chat_div');
                if (list && list.childElementCount > 0) {
                    list.innerHTML = '';
                }
            }
        });
        _chatListObserver.observe(popup, { attributes: true, attributeFilter: ['style', 'class'], subtree: false });
    }
}

function deactivateFastChatFileList() {
    if (!_chatListActive) return;
    _chatListActive = false;
    if (_chatListObserver) {
        _chatListObserver.disconnect();
        _chatListObserver = null;
    }
    removeStyle(STYLE_CHAT_LIST_ID);
}

function activateWelcomeDirectOpen() {
    if (_welcomeDirectActive || typeof document === 'undefined') return;
    _welcomeDirectActive = true;

    const onClickCapture = async (ev) => {
        if (!_welcomeDirectActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        if (target.closest('button, a, .recentChatDelete, .recentChatRename, .fa-trash, .fa-pencil')) return;

        const card = target.closest('.recentChat[data-avatar][data-file]');
        if (!(card instanceof HTMLElement)) return;
        const avatar = card.getAttribute('data-avatar');
        const file = card.getAttribute('data-file');
        const group = card.getAttribute('data-group');
        if (!avatar || !file || group) return;

        const ctx = getCtx();
        const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
        const charIdx = chars.findIndex(c => c && c.avatar === avatar);
        if (charIdx < 0) return;

        // Open directly if target character is already active to skip double welcome-to-default render
        if (ctx.characterId === charIdx && typeof ctx.openCharacterChat === 'function') {
            ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
            try {
                await ctx.openCharacterChat(file);
            } catch (err) {
                console.warn('[Akria-Turbo:welcomeDirectOpen]', err);
            }
        }
    };

    document.addEventListener('click', onClickCapture, true);
    _welcomeCleanups.push(() => document.removeEventListener('click', onClickCapture, true));
}

function deactivateWelcomeDirectOpen() {
    if (!_welcomeDirectActive) return;
    _welcomeDirectActive = false;
    for (const fn of _welcomeCleanups) {
        try { fn(); } catch {}
    }
    _welcomeCleanups = [];
}

// ============================================================================
// 2. characterPanelTurboEnabled (IME debounce + avatar lazy load + hotswap cache)
// ============================================================================
function applyLazyAvatars(root = document) {
    if (!root?.querySelectorAll) return;
    const imgs = root.querySelectorAll(
        '#rm_print_characters_block img, #user_avatar_block img, .recentChat img, #hotswap img',
    );
    for (const img of imgs) {
        if (img.getAttribute('loading') !== 'lazy') img.setAttribute('loading', 'lazy');
        if (img.getAttribute('decoding') !== 'async') img.setAttribute('decoding', 'async');
    }
}

function activateCharacterPanelTurbo() {
    if (_charPanelActive || typeof document === 'undefined') return;
    _charPanelActive = true;

    // A. Chinese Pinyin IME composition debounce on #rm_search_bar
    let isComposing = false;
    let searchTimer = null;

    const onCompStart = (ev) => {
        if (ev.target?.id === 'rm_search_bar') isComposing = true;
    };
    const onCompEnd = (ev) => {
        if (ev.target?.id !== 'rm_search_bar') return;
        isComposing = false;
        const el = ev.target;
        globalThis.setTimeout(() => {
            if (_charPanelActive && el?.isConnected) {
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }, 0);
    };
    const onInputCapture = (ev) => {
        if (!_charPanelActive || ev.target?.id !== 'rm_search_bar') return;
        if (isComposing) {
            ev.stopImmediatePropagation();
            return;
        }
        if (!ev._atbDebounced) {
            ev.stopImmediatePropagation();
            if (searchTimer !== null) globalThis.clearTimeout(searchTimer);
            const el = ev.target;
            searchTimer = globalThis.setTimeout(() => {
                searchTimer = null;
                if (!_charPanelActive || !el?.isConnected) return;
                const synthetic = new Event('input', { bubbles: true });
                synthetic._atbDebounced = true;
                el.dispatchEvent(synthetic);
            }, 130);
        }
    };

    document.addEventListener('compositionstart', onCompStart, true);
    document.addEventListener('compositionend', onCompEnd, true);
    document.addEventListener('input', onInputCapture, true);

    // B. Lazy loading on character / persona / welcome thumbnails
    applyLazyAvatars(document);
    if (typeof MutationObserver === 'function' && document.body) {
        _charLazyObserver = new MutationObserver((mutations) => {
            if (!_charPanelActive) return;
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === 1) applyLazyAvatars(node);
                }
            }
        });
        const targets = [
            document.getElementById('rm_print_characters_block'),
            document.getElementById('user_avatar_block'),
            document.getElementById('hotswap'),
        ].filter(Boolean);
        for (const t of targets) {
            _charLazyObserver.observe(t, { childList: true, subtree: true });
        }
    }

    // C. Favorites hotswap DOM fingerprint cache
    const hotswapEl = document.getElementById('hotswap');
    let lastFavSig = '';
    if (hotswapEl) {
        const ctx = getCtx();
        const computeFavSig = () => {
            const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
            return chars.filter(c => c?.fav).map(c => `${c.avatar}:${c.name}`).join('|');
        };
        lastFavSig = computeFavSig();
        hotswapEl.dataset.atbFavSig = lastFavSig;
    }

    _charPanelCleanups.push(() => {
        if (searchTimer !== null) {
            globalThis.clearTimeout(searchTimer);
            searchTimer = null;
        }
        document.removeEventListener('compositionstart', onCompStart, true);
        document.removeEventListener('compositionend', onCompEnd, true);
        document.removeEventListener('input', onInputCapture, true);
        if (_charLazyObserver) {
            _charLazyObserver.disconnect();
            _charLazyObserver = null;
        }
        if (hotswapEl) delete hotswapEl.dataset.atbFavSig;
    });
}

function deactivateCharacterPanelTurbo() {
    if (!_charPanelActive) return;
    _charPanelActive = false;
    for (const fn of _charPanelCleanups) {
        try { fn(); } catch {}
    }
    _charPanelCleanups = [];
}

// ============================================================================
// 3. translateSaveGuardEnabled
// ============================================================================
function activateTranslateSaveGuard() {
    if (_translateGuardActive) return;
    _translateGuardActive = true;

    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (!ctx || !es || !et?.MESSAGE_UPDATED) return;

    let suppressWindowUntil = 0;

    const onMsgUpdated = (mesId) => {
        if (!_translateGuardActive) return;
        const tr = ctx.extensionSettings?.translate;
        const autoMode = String(tr?.auto_mode || 'none').toLowerCase();
        if (autoMode !== 'none' && autoMode !== '') return;

        const msg = Array.isArray(ctx.chat) ? ctx.chat[Number(mesId)] : null;
        if (!msg) return;
        const hasCachedTranslation = Boolean(msg.extra?.display_text || msg.extra?.reasoning_display_text);
        if (!hasCachedTranslation) {
            suppressWindowUntil = Date.now() + 80;
        }
    };

    if (typeof ctx.saveChat === 'function' && !_wrappedSaveChat) {
        const orig = ctx.saveChat;
        const wrapped = function atbGuardedSaveChat(...args) {
            if (_translateGuardActive && Date.now() <= suppressWindowUntil) {
                const stack = new Error().stack || '';
                if (/extensions\/translate\//i.test(stack)) {
                    return Promise.resolve();
                }
            }
            return orig.apply(this, args);
        };
        try {
            ctx.saveChat = wrapped;
            _origSaveChat = orig;
            _wrappedSaveChat = wrapped;
        } catch {}
    }

    es.on(et.MESSAGE_UPDATED, onMsgUpdated);
    _translateCleanups.push(() => {
        try { es.removeListener?.(et.MESSAGE_UPDATED, onMsgUpdated); es.off?.(et.MESSAGE_UPDATED, onMsgUpdated); } catch {}
        if (_wrappedSaveChat && ctx.saveChat === _wrappedSaveChat && _origSaveChat) {
            try { ctx.saveChat = _origSaveChat; } catch {}
        }
        _origSaveChat = null;
        _wrappedSaveChat = null;
    });
}

function deactivateTranslateSaveGuard() {
    if (!_translateGuardActive) return;
    _translateGuardActive = false;
    for (const fn of _translateCleanups) {
        try { fn(); } catch {}
    }
    _translateCleanups = [];
}

// ============================================================================
// 4. Manual Historical Residue Scanner & Selective Cleaner (ZERO AUTO-DELETE)
// ============================================================================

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
        if (Array.isArray(c.data?.extensions?.world_info_extra_books)) {
            for (const b of c.data.extensions.world_info_extra_books) addToken(b);
        }
    }

    // Active presets from context or DOM #settings_preset_openai
    try {
        const pm = ctx?.getPresetManager?.('openai');
        const presets = pm?.getAllPresets?.();
        if (Array.isArray(presets)) {
            for (const p of presets) addToken(p);
        }
    } catch {}
    if (ctx?.openai_setting_names && typeof ctx.openai_setting_names === 'object') {
        for (const k of Object.keys(ctx.openai_setting_names)) addToken(k);
    }
    if (Array.isArray(ctx?.activePresetNames)) {
        for (const p of ctx.activePresetNames) addToken(p);
    }
    if (typeof document !== 'undefined') {
        const sel = document.getElementById('settings_preset_openai');
        if (sel instanceof HTMLSelectElement) {
            for (const opt of Array.from(sel.options || [])) {
                addToken(opt.textContent);
                addToken(opt.value);
            }
        }
    }
    return tokens;
}

function isAlertKeyForActiveEntity(key, activeTokens) {
    const suffix = String(key).replace(/^Alert(?:WI|Regex)_/, '').trim();
    if (!suffix) return true;
    const suffixLower = suffix.toLowerCase();
    const suffixNoExt = suffix.replace(/\.(png|jpg|jpeg|webp|json|charx)$/i, '').toLowerCase();

    if (activeTokens.has(suffix) || activeTokens.has(suffixLower) || activeTokens.has(suffixNoExt)) {
        return true;
    }
    for (const tok of activeTokens) {
        if (tok.length >= 3 && (suffixLower === tok || suffixLower.includes(tok) || tok.includes(suffixNoExt))) {
            return true;
        }
    }
    return false;
}

export function scanCleanableResidue(ctx = getCtx(), storage = globalThis.localStorage) {
    const extSettings = ctx?.extensionSettings || {};

    // Category 1: Legacy optimization plugin extensionSettings
    const legacyExtItems = [];
    let legacyExtBytes = 0;
    let baiBaiRegexGroupsCount = 0;
    for (const key of LEGACY_EXTENSION_SETTING_KEYS) {
        if (!Object.hasOwn(extSettings, key) || extSettings[key] === undefined) continue;
        let serialized = '';
        try { serialized = JSON.stringify(extSettings[key]); } catch { serialized = ''; }
        const bytes = utf8Bytes(serialized);
        if (key === 'baiBaiToolkit' && extSettings[key]?.regexListGroups && typeof extSettings[key].regexListGroups === 'object') {
            baiBaiRegexGroupsCount = Object.keys(extSettings[key].regexListGroups).length;
        }
        legacyExtItems.push({ key, bytes });
        legacyExtBytes += bytes;
    }

    // Category 2 & 3: localStorage scan
    const activeTokens = collectActiveEntityTokens(ctx);
    const staleAlertItems = [];
    const protectedAlertItems = [];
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
                    protectedAlertItems.push({ key, bytes });
                } else {
                    staleAlertItems.push({ key, bytes });
                    staleAlertBytes += bytes;
                }
                continue;
            }

            if (
                LEGACY_DRAFT_EXACT_KEYS.includes(key)
                || LEGACY_DRAFT_PREFIXES.some(p => key.startsWith(p))
            ) {
                legacyDraftItems.push({ key, bytes });
                legacyDraftBytes += bytes;
            }
        }
    }

    return {
        legacyExtSettings: {
            items: legacyExtItems,
            count: legacyExtItems.length,
            bytes: legacyExtBytes,
            baiBaiRegexGroupsCount,
        },
        staleAlertFlags: {
            items: staleAlertItems,
            count: staleAlertItems.length,
            bytes: staleAlertBytes,
            protectedCount: protectedAlertItems.length,
        },
        legacyLocalStorageDrafts: {
            items: legacyDraftItems,
            count: legacyDraftItems.length,
            bytes: legacyDraftBytes,
        },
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

    return {
        removedCount,
        freedBytes,
        removedKeys,
        protectedAlertCount: scan.staleAlertFlags.protectedCount,
    };
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncCleanerRuntime(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('fastChatList', () => {
        if (enabled && settings?.fastChatFileListEnabled !== false) activateFastChatFileList();
        else deactivateFastChatFileList();
    });
    run('welcomeDirectOpen', () => {
        if (enabled && settings?.welcomeDirectOpenEnabled !== false) activateWelcomeDirectOpen();
        else deactivateWelcomeDirectOpen();
    });
    run('charPanelTurbo', () => {
        if (enabled && settings?.characterPanelTurboEnabled !== false) activateCharacterPanelTurbo();
        else deactivateCharacterPanelTurbo();
    });
    run('translateSaveGuard', () => {
        if (enabled && settings?.translateSaveGuardEnabled !== false) activateTranslateSaveGuard();
        else deactivateTranslateSaveGuard();
    });
}

export function deactivateCleanerRuntime() {
    try { deactivateFastChatFileList(); } catch {}
    try { deactivateWelcomeDirectOpen(); } catch {}
    try { deactivateCharacterPanelTurbo(); } catch {}
    try { deactivateTranslateSaveGuard(); } catch {}
}

export function getCleanerRuntimeState() {
    return {
        chatListActive: _chatListActive,
        welcomeDirectActive: _welcomeDirectActive,
        charPanelActive: _charPanelActive,
        translateGuardActive: _translateGuardActive,
    };
}
