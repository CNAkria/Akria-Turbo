/**
 * @file Akria-Turbo/chat-edit-turbo.js
 * @description Module Group 4: Smart Chat Floor Loading, Memory Loss Guard & Quick Edit Suite
 *   1. smartFloorLimitEnabled + initialLoadedFloors (default 35, 0~300, 0=unlimited):
 *      Auto-unlocks legacy Baibai chat_truncation===10 lock to 35 on first run & syncs UI cleanly.
 *   2. chatOffscreenRenderEnabled: content-visibility: auto + measured contain-intrinsic-size on
 *      historical messages (strictly excluding last 4 floors, streaming floors, and editing floors).
 *   3. chatLossMitigationEnabled: Snapshots multi-message chat in memory before reloads to protect
 *      against sudden single-greeting disk-read wipeouts.
 *   4. doubleClickEditEnabled: Desktop dblclick + mobile fast double-tap quick edit with scroll &
 *      interactive/Sigea-bubble misclick filtering.
 *   5. editBottomActionsEnabled: Large touch-friendly Confirm / Cancel bar below open .edit_textarea.
 *   6. editScrollGuardEnabled: Prevents mobile keyboard shrink from scrolling open edit box away.
 *   7. deleteThenQuickEditEnabled: Auto-commits open edit box before send/continue/regenerate + smooth
 *      post-delete quick edit ergonomics.
 *   8. generateAutoRetryEnabled + generateRetryMax (default 3, 1~10): Exponential backoff auto-retry
 *      on network drop / HTTP 5xx / 429 with cancelable banner; aborts instantly on Stop; never retries quiet.
 */

'use strict';

const STYLE_OFFSCREEN_ID = 'atb-style-chat-offscreen';
const RETRY_BANNER_ID    = 'atb-retry-banner';

const DOUBLE_TAP_EXCLUDE_SEL = [
    'a',
    'button',
    'input',
    'textarea',
    'select',
    'label',
    'summary',
    'code',
    'pre',
    '.copy-code-button',
    '.mes_buttons',
    '.mes_edit_buttons',
    '.extraMesButtons',
    '.swipe_left',
    '.swipe_right',
    '.swipes-counter',
    '.avatar',
    'img',
    '.sw-bubble',
    '.sw-comment-card',
    '[class*="sigea"]',
    '[class^="sw-"]',
    '.atb-edit-bottom-bar',
].join(',');

let _floorLimitActive    = false;
let _offscreenActive     = false;
let _lossGuardActive     = false;
let _dblClickActive      = false;
let _editBottomActive    = false;
let _editScrollActive    = false;
let _delQuickActive      = false;
let _autoRetryActive     = false;

let _offscreenObserver   = null;
let _offscreenHeights    = new Map();
let _offscreenRaf        = null;

let _lossBackups         = new Map();
let _lossCleanups        = [];

let _dblClickCleanups    = [];
let _editBottomObserver  = null;
let _editScrollCleanups  = [];
let _delQuickCleanups    = [];

let _retryCleanups       = [];
let _retryMax            = 3;
let _origFetch           = null;
let _wrappedFetch        = null;
let _retryController     = null;
let _mainGenInFlight     = false;
let _mainGenType         = 'normal';
let _mainGenSawError     = null;
let _mainGenStopped      = false;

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

// ============================================================================
// Pure Testable Helpers (exported for Node unit tests)
// ============================================================================

export function migrateChatTruncationIfLocked(powerUser, settings) {
    if (!settings || typeof settings !== 'object') return { unlocked: false, value: null };
    const desired = clampInt(settings.initialLoadedFloors, 0, 300, 35);
    let unlocked = false;

    if (!settings.floorLimitMigrated) {
        if (powerUser && Number(powerUser.chat_truncation) === 10) {
            powerUser.chat_truncation = desired === 10 ? 35 : desired;
            if (settings.initialLoadedFloors === 10) {
                settings.initialLoadedFloors = 35;
            }
            unlocked = true;
        }
        settings.floorLimitMigrated = true;
    }

    if (settings.smartFloorLimitEnabled !== false && powerUser) {
        const targetVal = clampInt(settings.initialLoadedFloors, 0, 300, 35);
        powerUser.chat_truncation = targetVal;
        return { unlocked, value: targetVal };
    }
    return { unlocked, value: powerUser?.chat_truncation ?? null };
}

export function shouldIgnoreDoubleTapTarget(target) {
    if (!target || typeof target !== 'object') return true;
    if (typeof target.closest === 'function') {
        if (target.closest(DOUBLE_TAP_EXCLUDE_SEL)) return true;
    }
    const tag = String(target.tagName || '').toUpperCase();
    if (['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'IMG'].includes(tag)) {
        return true;
    }
    const cls = String(target.className || '');
    if (/\b(?:sw-|sigea|mes_buttons|copy-code|swipe_)/i.test(cls)) {
        return true;
    }
    return false;
}

export function classifyRetryableError(status, err) {
    if (err) {
        const name = String(err.name || '');
        const msg = String(err.message || err || '');
        if (name === 'AbortError' || /\baborted\b/i.test(msg)) return false;
        if (/failed to fetch|networkerror|load failed|econnreset|etimedout|timeout|socket hang up/i.test(msg)) {
            return true;
        }
    }
    const code = Number(status);
    if (Number.isFinite(code)) {
        if (code === 429 || (code >= 500 && code <= 599)) return true;
        if (code >= 400 && code < 500) return false;
    }
    return false;
}

export function createRetryBackoffController({
    maxRetries = 3,
    baseDelayMs = 2000,
    maxDelayMs = 20000,
    scheduleFn = (fn, ms) => globalThis.setTimeout(fn, ms),
    clearFn = (id) => globalThis.clearTimeout(id),
    onAttempt = () => {},
    onStateChange = () => {},
} = {}) {
    let attempt = 0;
    let timerId = null;
    let canceled = false;

    const cancel = (reason = 'canceled') => {
        canceled = true;
        if (timerId !== null) {
            clearFn(timerId);
            timerId = null;
        }
        onStateChange({ state: 'canceled', attempt, maxRetries, reason });
    };

    const reset = () => {
        if (timerId !== null) {
            clearFn(timerId);
            timerId = null;
        }
        attempt = 0;
        canceled = false;
    };

    const scheduleNext = (errorLabel = '') => {
        if (canceled) return { scheduled: false, attempt, delayMs: 0 };
        if (attempt >= maxRetries) {
            onStateChange({ state: 'exhausted', attempt, maxRetries, errorLabel });
            return { scheduled: false, attempt, delayMs: 0 };
        }
        attempt += 1;
        const delayMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
        onStateChange({ state: 'waiting', attempt, maxRetries, delayMs, errorLabel });
        timerId = scheduleFn(() => {
            timerId = null;
            if (canceled) return;
            onStateChange({ state: 'retrying', attempt, maxRetries, delayMs, errorLabel });
            onAttempt(attempt);
        }, delayMs);
        return { scheduled: true, attempt, delayMs };
    };

    return {
        scheduleNext,
        cancel,
        reset,
        getAttempt: () => attempt,
        isPending: () => timerId !== null,
        isCanceled: () => canceled,
    };
}

function clampInt(val, min, max, fallback) {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

// ============================================================================
// 1. smartFloorLimitEnabled + initialLoadedFloors (10 -> 35 unlock)
// ============================================================================
function syncPowerUserFloorLimit(settings, saveSettingsFn) {
    const ctx = getCtx();
    const powerUser = ctx?.powerUserSettings || globalThis.power_user || null;
    const prevMigrated = Boolean(settings.floorLimitMigrated);
    const res = migrateChatTruncationIfLocked(powerUser, settings);

    if (settings.floorLimitMigrated !== prevMigrated || res.unlocked) {
        saveSettingsFn?.();
    }

    if (res.value !== null && typeof document !== 'undefined') {
        const slider = document.getElementById('chat_truncation');
        const counter = document.getElementById('chat_truncation_counter');
        if (slider && String(slider.value) !== String(res.value)) {
            slider.value = String(res.value);
        }
        if (counter && String(counter.value) !== String(res.value)) {
            counter.value = String(res.value);
        }
        ctx?.saveSettingsDebounced?.();
    }
    if (res.unlocked) {
        globalThis.toastr?.info?.(
            `已自动解除旧版 10 楼锁死，恢复初始加载档位为 ${res.value} 楼`,
            'CN的Akria极速引擎',
        );
    }
}

// ============================================================================
// 2. chatOffscreenRenderEnabled
// ============================================================================
function updateChatOffscreenClasses() {
    if (!_offscreenActive || typeof document === 'undefined') return;
    const chat = document.getElementById('chat');
    if (!chat) return;
    const messages = Array.from(chat.querySelectorAll(':scope > .mes'));
    const safeTailStart = Math.max(0, messages.length - 4);

    for (let i = 0; i < messages.length; i++) {
        const mes = messages[i];
        const mesId = mes.getAttribute('mesid') || String(i);
        const isTail = i >= safeTailStart;
        const isStreaming = mes.classList.contains('is_streaming') || (_mainGenInFlight && i === messages.length - 1);
        const isEditing = Boolean(mes.querySelector('.edit_textarea'));

        if (isTail || isStreaming || isEditing) {
            mes.classList.remove('atb-mes-offscreen');
            continue;
        }

        if (!mes.classList.contains('atb-mes-offscreen')) {
            const h = Math.round(mes.getBoundingClientRect().height);
            if (h > 30) {
                _offscreenHeights.set(mesId, h);
                mes.style.setProperty('--atb-mes-h', `${h}px`);
            } else if (_offscreenHeights.has(mesId)) {
                mes.style.setProperty('--atb-mes-h', `${_offscreenHeights.get(mesId)}px`);
            }
            mes.classList.add('atb-mes-offscreen');
        }
    }
}

function scheduleOffscreenSync() {
    if (!_offscreenActive || _offscreenRaf !== null) return;
    const sched = typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame
        : (fn) => globalThis.setTimeout(fn, 32);
    _offscreenRaf = sched(() => {
        _offscreenRaf = null;
        updateChatOffscreenClasses();
    });
}

function activateChatOffscreenRender() {
    if (_offscreenActive || typeof document === 'undefined') return;
    _offscreenActive = true;
    injectStyle(STYLE_OFFSCREEN_ID, `
#chat > .mes.atb-mes-offscreen {
    content-visibility: auto;
    contain-intrinsic-size: auto var(--atb-mes-h, 240px);
    contain: layout style;
}
#chat {
    overflow-anchor: auto;
}
`);
    updateChatOffscreenClasses();
    const chat = document.getElementById('chat');
    if (chat && typeof MutationObserver === 'function') {
        _offscreenObserver = new MutationObserver(() => scheduleOffscreenSync());
        _offscreenObserver.observe(chat, { childList: true, subtree: true });
    }
}

function deactivateChatOffscreenRender() {
    if (!_offscreenActive) return;
    _offscreenActive = false;
    if (_offscreenObserver) {
        _offscreenObserver.disconnect();
        _offscreenObserver = null;
    }
    if (_offscreenRaf !== null && typeof globalThis.cancelAnimationFrame === 'function') {
        try { globalThis.cancelAnimationFrame(_offscreenRaf); } catch {}
        _offscreenRaf = null;
    }
    removeStyle(STYLE_OFFSCREEN_ID);
    if (typeof document !== 'undefined') {
        for (const el of document.querySelectorAll('#chat > .mes.atb-mes-offscreen')) {
            el.classList.remove('atb-mes-offscreen');
            el.style.removeProperty('--atb-mes-h');
        }
    }
    _offscreenHeights.clear();
}

// ============================================================================
// 3. chatLossMitigationEnabled
// ============================================================================
function snapshotCurrentChatInMemory() {
    const ctx = getCtx();
    const chatId = ctx?.getCurrentChatId?.();
    const chat = ctx?.chat;
    if (!chatId || !Array.isArray(chat) || chat.length < 2) return;
    try {
        const clone = JSON.parse(JSON.stringify(chat));
        _lossBackups.set(String(chatId), {
            chatId: String(chatId),
            count: clone.length,
            savedAt: Date.now(),
            messages: clone,
        });
        // Keep last 5 chats in memory
        if (_lossBackups.size > 5) {
            const oldestKey = _lossBackups.keys().next().value;
            _lossBackups.delete(oldestKey);
        }
        globalThis.__atbChatLossBackups = _lossBackups;
    } catch {}
}

function activateChatLossMitigation() {
    if (_lossGuardActive) return;
    _lossGuardActive = true;
    snapshotCurrentChatInMemory();

    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (!es || !et) return;

    let userDeletingOrResetting = false;
    const markSafe = () => {
        userDeletingOrResetting = true;
        globalThis.setTimeout(() => { userDeletingOrResetting = false; }, 3000);
    };

    const onSnapshotEvent = () => {
        if (_lossGuardActive) snapshotCurrentChatInMemory();
    };

    const onChatChanged = () => {
        if (!_lossGuardActive) return;
        const curCtx = getCtx();
        const chatId = String(curCtx?.getCurrentChatId?.() || '');
        const chat = curCtx?.chat;
        if (!chatId || !Array.isArray(chat)) return;

        const backup = _lossBackups.get(chatId);
        if (backup && !userDeletingOrResetting && chat.length <= 1 && backup.count >= 3 && (Date.now() - backup.savedAt) < 120_000) {
            // Sudden anomalous wipeout on reload of the exact same chat file -> restore from memory snapshot
            chat.splice(0, chat.length, ...JSON.parse(JSON.stringify(backup.messages)));
            curCtx.saveChat?.();
            globalThis.toastr?.warning?.(
                `检测到聊天「${chatId}」重载异常仅剩 1 楼，已从内存备份自动恢复全部 ${backup.count} 楼`,
                'CN的Akria极速引擎',
            );
            return;
        }
        snapshotCurrentChatInMemory();
    };

    const pairs = [
        [et.MESSAGE_RECEIVED, onSnapshotEvent],
        [et.MESSAGE_SENT, onSnapshotEvent],
        [et.MESSAGE_UPDATED, onSnapshotEvent],
        [et.MESSAGE_DELETED, markSafe],
        [et.CHAT_CHANGED, onChatChanged],
    ];
    for (const [ev, fn] of pairs) {
        if (!ev) continue;
        es.on(ev, fn);
        _lossCleanups.push(() => {
            try { es.removeListener?.(ev, fn); es.off?.(ev, fn); } catch {}
        });
    }
}

function deactivateChatLossMitigation() {
    if (!_lossGuardActive) return;
    _lossGuardActive = false;
    for (const fn of _lossCleanups) {
        try { fn(); } catch {}
    }
    _lossCleanups = [];
}

// ============================================================================
// 4. doubleClickEditEnabled (Desktop dblclick + Mobile safe double-tap)
// ============================================================================
function triggerEditOnMes(mesEl) {
    if (!mesEl || mesEl.querySelector('.edit_textarea')) return;
    const editBtn = mesEl.querySelector('.mes_edit');
    if (editBtn instanceof HTMLElement) {
        editBtn.click();
    }
}

function activateDoubleClickEdit() {
    if (_dblClickActive || typeof document === 'undefined') return;
    _dblClickActive = true;

    const onDblClick = (ev) => {
        if (!_dblClickActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const mesText = target.closest('#chat .mes .mes_text');
        if (!mesText) return;
        if (shouldIgnoreDoubleTapTarget(target)) return;
        const mes = mesText.closest('.mes');
        if (mes) triggerEditOnMes(mes);
    };

    let touchStartX = 0;
    let touchStartY = 0;
    let touchMoved = false;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let lastTapMes = null;

    const onTouchStart = (ev) => {
        if (!_dblClickActive || ev.touches.length !== 1) return;
        touchStartX = ev.touches[0].clientX;
        touchStartY = ev.touches[0].clientY;
        touchMoved = false;
    };

    const onTouchMove = (ev) => {
        if (!_dblClickActive || !ev.touches.length) return;
        if (Math.hypot(ev.touches[0].clientX - touchStartX, ev.touches[0].clientY - touchStartY) > 16) {
            touchMoved = true;
        }
    };

    const onTouchEnd = (ev) => {
        if (!_dblClickActive || touchMoved) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const mesText = target.closest('#chat .mes .mes_text');
        if (!mesText || shouldIgnoreDoubleTapTarget(target)) return;
        const mes = mesText.closest('.mes');
        if (!mes) return;

        const now = Date.now();
        const touch = ev.changedTouches?.[0];
        const x = touch ? touch.clientX : touchStartX;
        const y = touch ? touch.clientY : touchStartY;

        if (lastTapMes === mes && (now - lastTapTime) <= 320 && Math.hypot(x - lastTapX, y - lastTapY) <= 36) {
            lastTapTime = 0;
            lastTapMes = null;
            triggerEditOnMes(mes);
            return;
        }
        lastTapTime = now;
        lastTapX = x;
        lastTapY = y;
        lastTapMes = mes;
    };

    document.addEventListener('dblclick', onDblClick, false);
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('touchmove', onTouchMove, { passive: true });
    document.addEventListener('touchend', onTouchEnd, { passive: true });

    _dblClickCleanups.push(() => {
        document.removeEventListener('dblclick', onDblClick, false);
        document.removeEventListener('touchstart', onTouchStart);
        document.removeEventListener('touchmove', onTouchMove);
        document.removeEventListener('touchend', onTouchEnd);
    });
}

function deactivateDoubleClickEdit() {
    if (!_dblClickActive) return;
    _dblClickActive = false;
    for (const fn of _dblClickCleanups) {
        try { fn(); } catch {}
    }
    _dblClickCleanups = [];
}

// ============================================================================
// 5. editBottomActionsEnabled (Confirm / Cancel big buttons below edit textarea)
// ============================================================================
function syncEditBottomBars() {
    if (!_editBottomActive || typeof document === 'undefined') return;
    const chat = document.getElementById('chat');
    if (!chat) return;

    for (const ta of chat.querySelectorAll('.mes textarea.edit_textarea')) {
        const mes = ta.closest('.mes');
        if (!mes || mes.querySelector('.atb-edit-bottom-bar')) continue;

        const bar = document.createElement('div');
        bar.className = 'atb-edit-bottom-bar';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'atb-edit-bottom-btn is-cancel';
        cancelBtn.textContent = '✕ 取消';
        cancelBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            mes.querySelector('.mes_edit_cancel')?.click();
        });

        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'atb-edit-bottom-btn is-confirm';
        okBtn.textContent = '✓ 确认保存';
        okBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            mes.querySelector('.mes_edit_done')?.click();
        });

        bar.append(cancelBtn, okBtn);
        ta.insertAdjacentElement('afterend', bar);
    }

    // Remove orphaned bars when editing closes
    for (const bar of chat.querySelectorAll('.atb-edit-bottom-bar')) {
        const mes = bar.closest('.mes');
        if (!mes || !mes.querySelector('textarea.edit_textarea')) {
            bar.remove();
        }
    }
}

function activateEditBottomActions() {
    if (_editBottomActive || typeof document === 'undefined') return;
    _editBottomActive = true;
    syncEditBottomBars();

    const chat = document.getElementById('chat') || document.body;
    if (chat && typeof MutationObserver === 'function') {
        _editBottomObserver = new MutationObserver(() => {
            if (_editBottomActive) syncEditBottomBars();
        });
        _editBottomObserver.observe(chat, { childList: true, subtree: true });
    }
}

function deactivateEditBottomActions() {
    if (!_editBottomActive) return;
    _editBottomActive = false;
    if (_editBottomObserver) {
        _editBottomObserver.disconnect();
        _editBottomObserver = null;
    }
    if (typeof document !== 'undefined') {
        for (const bar of document.querySelectorAll('.atb-edit-bottom-bar')) {
            bar.remove();
        }
    }
}

// ============================================================================
// 6. editScrollGuardEnabled
// ============================================================================
function activateEditScrollGuard() {
    if (_editScrollActive || typeof window === 'undefined' || typeof document === 'undefined') return;
    _editScrollActive = true;

    let lockedScrollTop = null;
    let lockUntil = 0;

    const captureEditAnchor = () => {
        const active = document.activeElement;
        if (!(active instanceof HTMLTextAreaElement) || !active.classList.contains('edit_textarea')) return;
        const chat = document.getElementById('chat');
        if (!chat) return;
        lockedScrollTop = chat.scrollTop;
        lockUntil = Date.now() + 450;
    };

    const onViewportResize = () => {
        if (!_editScrollActive) return;
        const active = document.activeElement;
        if (!(active instanceof HTMLTextAreaElement) || !active.classList.contains('edit_textarea')) return;
        const chat = document.getElementById('chat');
        if (!chat || lockedScrollTop === null) return;
        if (Date.now() <= lockUntil) {
            const targetTop = lockedScrollTop;
            (globalThis.requestAnimationFrame || ((fn) => globalThis.setTimeout(fn, 16)))(() => {
                if (_editScrollActive && document.activeElement === active && chat.isConnected) {
                    chat.scrollTop = targetTop;
                }
            });
        }
    };

    document.addEventListener('focusin', captureEditAnchor, true);
    window.visualViewport?.addEventListener?.('resize', onViewportResize);
    window.addEventListener('resize', onViewportResize);

    _editScrollCleanups.push(() => {
        document.removeEventListener('focusin', captureEditAnchor, true);
        window.visualViewport?.removeEventListener?.('resize', onViewportResize);
        window.removeEventListener('resize', onViewportResize);
    });
}

function deactivateEditScrollGuard() {
    if (!_editScrollActive) return;
    _editScrollActive = false;
    for (const fn of _editScrollCleanups) {
        try { fn(); } catch {}
    }
    _editScrollCleanups = [];
}

// ============================================================================
// 7. deleteThenQuickEditEnabled (auto-commit open edits + post-delete flow)
// ============================================================================
function commitAnyOpenEdits() {
    if (typeof document === 'undefined') return 0;
    let count = 0;
    for (const doneBtn of document.querySelectorAll('#chat .mes .mes_edit_done')) {
        const mes = doneBtn.closest('.mes');
        if (mes && mes.querySelector('textarea.edit_textarea')) {
            doneBtn.click();
            count++;
        }
    }
    return count;
}

function activateDeleteThenQuickEdit() {
    if (_delQuickActive || typeof document === 'undefined') return;
    _delQuickActive = true;

    const onActionClick = (ev) => {
        if (!_delQuickActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        if (target.closest('#send_but, #option_continue, #option_regenerate')) {
            commitAnyOpenEdits();
        }
    };

    const onKeyDown = (ev) => {
        if (!_delQuickActive) return;
        if (ev.key === 'Enter' && !ev.shiftKey && ev.target?.id === 'send_textarea') {
            commitAnyOpenEdits();
        }
    };

    document.addEventListener('click', onActionClick, true);
    document.addEventListener('keydown', onKeyDown, true);

    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (es && et?.MESSAGE_DELETED) {
        const onDeleted = () => {
            if (!_delQuickActive) return;
            globalThis.setTimeout(() => {
                if (!_delQuickActive) return;
                const lastMes = document.querySelector('#chat > .mes:last-child');
                if (lastMes) {
                    lastMes.classList.remove('atb-mes-offscreen');
                }
            }, 60);
        };
        es.on(et.MESSAGE_DELETED, onDeleted);
        _delQuickCleanups.push(() => {
            try { es.removeListener?.(et.MESSAGE_DELETED, onDeleted); es.off?.(et.MESSAGE_DELETED, onDeleted); } catch {}
        });
    }

    _delQuickCleanups.push(() => {
        document.removeEventListener('click', onActionClick, true);
        document.removeEventListener('keydown', onKeyDown, true);
    });
}

function deactivateDeleteThenQuickEdit() {
    if (!_delQuickActive) return;
    _delQuickActive = false;
    for (const fn of _delQuickCleanups) {
        try { fn(); } catch {}
    }
    _delQuickCleanups = [];
}

// ============================================================================
// 8. generateAutoRetryEnabled + generateRetryMax
// ============================================================================
function removeRetryBanner() {
    if (typeof document !== 'undefined') {
        document.getElementById(RETRY_BANNER_ID)?.remove();
    }
}

function showRetryBanner(text, onCancel) {
    if (typeof document === 'undefined' || !document.body) return;
    let el = document.getElementById(RETRY_BANNER_ID);
    if (!el) {
        el = document.createElement('div');
        el.id = RETRY_BANNER_ID;
        document.body.appendChild(el);
    }
    el.innerHTML = '';
    const msg = document.createElement('span');
    msg.textContent = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '取消重试';
    btn.addEventListener('click', () => onCancel?.());
    el.append(msg, btn);
}

function triggerNativeMainRetry(genType) {
    const ctx = getCtx();
    if (typeof ctx?.generate === 'function') {
        try {
            void ctx.generate(genType || 'normal');
            return;
        } catch {}
    }
    if (genType === 'continue') {
        document.getElementById('option_continue')?.click();
    } else if (genType === 'regenerate') {
        document.getElementById('option_regenerate')?.click();
    } else {
        document.getElementById('option_regenerate')?.click();
    }
}

function activateGenerateAutoRetry(maxRetries) {
    _retryMax = clampInt(maxRetries, 1, 10, 3);
    if (_autoRetryActive) return;
    _autoRetryActive = true;

    _retryController = createRetryBackoffController({
        maxRetries: _retryMax,
        baseDelayMs: 2000,
        onStateChange: (st) => {
            if (st.state === 'waiting') {
                const sec = Math.round(st.delayMs / 1000);
                showRetryBanner(
                    `生成遇到异常（${st.errorLabel || '5xx/网络中断'}），${sec}s 后自动重试（${st.attempt}/${st.maxRetries}）`,
                    () => {
                        _retryController?.cancel('user_button');
                        removeRetryBanner();
                    },
                );
            } else {
                removeRetryBanner();
            }
        },
        onAttempt: () => {
            if (!_autoRetryActive) return;
            triggerNativeMainRetry(_mainGenType);
        },
    });

    // Observe HTTP 5xx / 429 / network drops ONLY during tracked non-quiet main chat generation
    if (typeof globalThis.fetch === 'function' && !_wrappedFetch) {
        const orig = globalThis.fetch;
        const wrapped = async function atbRetryFetchObserver(...args) {
            const url = String(args[0]?.url || args[0] || '');
            const isGenApi = /\/api\/(?:backends\/|openai|generate|anthropic|google|openrouter|claude)/i.test(url);
            try {
                const res = await orig.apply(this, args);
                if (_autoRetryActive && _mainGenInFlight && isGenApi && !res.ok && classifyRetryableError(res.status, null)) {
                    _mainGenSawError = `HTTP ${res.status}`;
                }
                return res;
            } catch (err) {
                if (_autoRetryActive && _mainGenInFlight && isGenApi && classifyRetryableError(null, err)) {
                    _mainGenSawError = err?.message || '网络中断';
                }
                throw err;
            }
        };
        globalThis.fetch = wrapped;
        _origFetch = orig;
        _wrappedFetch = wrapped;
    }

    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;

    const onGenStart = (type, _params, dryRun) => {
        if (!_autoRetryActive) return;
        // Never touch quiet or dryRun generations from other plugins
        if (dryRun || type === 'quiet') return;
        _mainGenInFlight = true;
        _mainGenType = String(type || 'normal');
        _mainGenSawError = null;
        _mainGenStopped = false;
        removeRetryBanner();
    };

    const onGenStopped = () => {
        _mainGenStopped = true;
        _mainGenInFlight = false;
        _mainGenSawError = null;
        _retryController?.cancel('generation_stopped');
        removeRetryBanner();
    };

    const onGenEnded = () => {
        if (!_autoRetryActive) return;
        const wasMain = _mainGenInFlight;
        const sawErr = _mainGenSawError;
        const stopped = _mainGenStopped;
        _mainGenInFlight = false;
        _mainGenSawError = null;

        if (!wasMain || stopped) return;
        if (sawErr) {
            _retryController?.scheduleNext(sawErr);
        } else {
            _retryController?.reset();
            removeRetryBanner();
        }
    };

    const onStopBtnClick = (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (target?.closest('#mes_stop')) {
            _retryController?.cancel('stop_button');
            removeRetryBanner();
        }
    };

    if (es && et) {
        const pairs = [
            [et.GENERATION_STARTED, onGenStart],
            [et.GENERATION_STOPPED, onGenStopped],
            [et.GENERATION_ENDED, onGenEnded],
        ];
        for (const [ev, fn] of pairs) {
            if (!ev) continue;
            es.on(ev, fn);
            _retryCleanups.push(() => {
                try { es.removeListener?.(ev, fn); es.off?.(ev, fn); } catch {}
            });
        }
    }

    if (typeof document !== 'undefined') {
        document.addEventListener('click', onStopBtnClick, true);
        _retryCleanups.push(() => document.removeEventListener('click', onStopBtnClick, true));
    }

    _retryCleanups.push(() => {
        _retryController?.cancel('deactivate');
        _retryController = null;
        removeRetryBanner();
        if (_wrappedFetch && globalThis.fetch === _wrappedFetch && _origFetch) {
            globalThis.fetch = _origFetch;
        }
        _origFetch = null;
        _wrappedFetch = null;
    });
}

function deactivateGenerateAutoRetry() {
    if (!_autoRetryActive) return;
    _autoRetryActive = false;
    _mainGenInFlight = false;
    _mainGenSawError = null;
    for (const fn of _retryCleanups) {
        try { fn(); } catch {}
    }
    _retryCleanups = [];
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncChatEditTurbo(settings, saveSettingsFn = null) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('smartFloorLimit', () => {
        _floorLimitActive = Boolean(enabled && settings?.smartFloorLimitEnabled !== false);
        if (_floorLimitActive) syncPowerUserFloorLimit(settings, saveSettingsFn);
    });
    run('chatOffscreen', () => {
        if (enabled && settings?.chatOffscreenRenderEnabled !== false) activateChatOffscreenRender();
        else deactivateChatOffscreenRender();
    });
    run('chatLoss', () => {
        if (enabled && settings?.chatLossMitigationEnabled !== false) activateChatLossMitigation();
        else deactivateChatLossMitigation();
    });
    run('dblClickEdit', () => {
        if (enabled && settings?.doubleClickEditEnabled !== false) activateDoubleClickEdit();
        else deactivateDoubleClickEdit();
    });
    run('editBottom', () => {
        if (enabled && settings?.editBottomActionsEnabled !== false) activateEditBottomActions();
        else deactivateEditBottomActions();
    });
    run('editScroll', () => {
        if (enabled && settings?.editScrollGuardEnabled !== false) activateEditScrollGuard();
        else deactivateEditScrollGuard();
    });
    run('delQuickEdit', () => {
        if (enabled && settings?.deleteThenQuickEditEnabled !== false) activateDeleteThenQuickEdit();
        else deactivateDeleteThenQuickEdit();
    });
    run('autoRetry', () => {
        if (enabled && settings?.generateAutoRetryEnabled !== false) {
            const desiredMax = clampInt(settings?.generateRetryMax, 1, 10, 3);
            if (_autoRetryActive && _retryMax !== desiredMax) {
                deactivateGenerateAutoRetry();
            }
            activateGenerateAutoRetry(desiredMax);
        } else {
            deactivateGenerateAutoRetry();
        }
    });
}

export function deactivateChatEditTurbo() {
    _floorLimitActive = false;
    try { deactivateChatOffscreenRender(); } catch {}
    try { deactivateChatLossMitigation(); } catch {}
    try { deactivateDoubleClickEdit(); } catch {}
    try { deactivateEditBottomActions(); } catch {}
    try { deactivateEditScrollGuard(); } catch {}
    try { deactivateDeleteThenQuickEdit(); } catch {}
    try { deactivateGenerateAutoRetry(); } catch {}
}

export function getChatEditTurboState() {
    return {
        floorLimitActive: _floorLimitActive,
        offscreenActive: _offscreenActive,
        lossGuardActive: _lossGuardActive,
        dblClickActive: _dblClickActive,
        editBottomActive: _editBottomActive,
        editScrollActive: _editScrollActive,
        delQuickActive: _delQuickActive,
        autoRetryActive: _autoRetryActive,
        retryMax: _retryMax,
    };
}
