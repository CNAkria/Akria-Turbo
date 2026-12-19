/**
 * @file Akria-Turbo/mobile-keyboard-guard.js
 * @description Module Group 3: Mobile Keyboard, Long-Paste & Viewport Stability Lock
 *              Deduplicated consolidation of MFI's 8 core protections + Baibai keyboard speedups:
 *   1. mobileFocusGuardEnabled: Blocks programmatic focus()/jQuery.focus() soft-keyboard popups
 *      unless preceded by a real user touch/click on an input within 500ms.
 *   2. pastePerformanceEnabled: Coalesces large/segmented mobile keyboard pastes in beforeinput
 *      with visibility:hidden + rAF flush to prevent freeze.
 *   3. externalKeyboardFreezeEnabled: Freezes main layout pixel height when an external Android
 *      floating app opens the IME while ST has no focused editable element.
 *   4. innerUiKeyboardLockEnabled: Freezes background #chat while typing inside upper drawers/popups.
 *   5. nativeHasCssFixEnabled: Removes ST's style.css global :has() z-index invalidation rules
 *      and replicates z-index: 4005 via lightweight inline sync (restores rules 100% on deactivate).
 *   6. chatKeyboardScanReductionEnabled + inputResizeGuardEnabled: Cuts redundant focus scans
 *      on chat load and coalesces #send_textarea resize layout measurements via rAF.
 *   7. tokenCounterProgressiveEnabled: Batches large Token Counter highlight DOM inserts into
 *      content-visibility groups + progressive frames so big prompts never freeze the UI.
 */

'use strict';

const STYLE_SCAN_ID   = 'atb-style-chat-scan';
const STYLE_TOKEN_ID  = 'atb-style-token-prog';
const INPUT_TAGS      = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

const TARGET_HAS_SELECTOR = [
    'body:has(.drawer-content.maximized) #top-settings-holder:has(.drawer-content.openDrawer:not(.fillLeft):not(.fillRight))',
    'body:has(.drawer-content.open) #top-settings-holder:has(.drawer-content.openDrawer:not(.fillLeft):not(.fillRight))',
    'body:has(#character_popup.open) #top-settings-holder:has(.drawer-content.openDrawer:not(.fillLeft):not(.fillRight))',
].join(', ');

let _focusActive         = false;
let _pasteActive         = false;
let _extKbActive         = false;
let _innerUiActive       = false;
let _hasFixActive        = false;
let _scanReduceActive    = false;
let _inputResizeActive   = false;
let _tokenProgActive     = false;

// Focus guard teardown refs
let _focusCleanups       = [];
let _origElemFocus       = null;
let _wrappedElemFocus    = null;
let _origJqFocus         = null;
let _wrappedJqFocus      = null;

// Paste teardown refs
let _pasteCleanups       = [];

// External / Inner UI keyboard freeze refs
let _extKbCleanups       = [];
let _innerUiCleanups     = [];

// Native :has() stylesheet patch refs
let _patchedHasRules     = [];
let _hasObserver         = null;
let _hasOrigInlineZ      = null;
let _hasInlineManaged    = false;

// Input resize & scan refs
let _scanCleanups        = [];
let _resizeCleanups      = [];

// Token counter progressive refs
let _tokenObserver       = null;
let _origAppendChild     = null;
let _origInsertBefore    = null;
let _tokenPatched        = false;

function isMobileEnv() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (typeof ctx?.isMobile === 'function') return Boolean(ctx.isMobile());
    } catch {}
    if (typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')) {
        return true;
    }
    return typeof window !== 'undefined' && window.innerWidth <= 860;
}

function isEditableElement(el) {
    if (!el || el.nodeType !== 1) return false;
    return INPUT_TAGS.has(el.tagName) || Boolean(el.isContentEditable);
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
// Pure Testable Helpers
// ============================================================================

export function shouldAllowMobileFocus(el, state, now = Date.now()) {
    if (!el || !INPUT_TAGS.has(String(el.tagName || '').toUpperCase())) return true;
    if (state?.allowOnceElement && state.allowOnceElement === el) return true;
    const delta = now - Number(state?.lastTouchTime || 0);
    return delta >= 0 && delta < 500 && Boolean(state?.wasTouchOnInput);
}

export function shouldBufferPasteBurst(recentEvents, insertLen, now = Date.now()) {
    if (insertLen >= 5000) return true;
    const windowEvents = (recentEvents || []).filter(e => (now - e.t) <= 200);
    const totalCount = windowEvents.length + 1;
    const hasMultiChar = insertLen > 3 || windowEvents.some(e => e.len > 3);
    return totalCount >= 3 && hasMultiChar;
}

// ============================================================================
// 1. mobileFocusGuardEnabled
// ============================================================================
function activateMobileFocusGuard() {
    if (_focusActive || typeof document === 'undefined') return;
    if (!isMobileEnv() && !globalThis.__ATB_FORCE_MOBILE__) return;
    _focusActive = true;

    const touchState = { lastTouchTime: 0, wasTouchOnInput: false, allowOnceElement: null };

    const onUserTouch = (ev) => {
        touchState.lastTouchTime = Date.now();
        const t = ev.target instanceof Element ? ev.target : null;
        touchState.wasTouchOnInput = Boolean(
            t && (isEditableElement(t) || t.closest('input, textarea, select, [contenteditable="true"], label')),
        );
    };

    document.addEventListener('touchstart', onUserTouch, { passive: true, capture: true });
    document.addEventListener('pointerdown', onUserTouch, { passive: true, capture: true });
    document.addEventListener('mousedown', onUserTouch, { capture: true });

    if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.focus === 'function') {
        const origFocus = HTMLElement.prototype.focus;
        const wrappedFocus = function atbFocusGuard(options) {
            if (!_focusActive) return origFocus.call(this, options);
            if (shouldAllowMobileFocus(this, touchState, Date.now())) {
                return origFocus.call(this, options);
            }
            if (!this.isConnected) return origFocus.call(this, options);
            try {
                const cs = globalThis.getComputedStyle?.(this);
                if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) {
                    return origFocus.call(this, options);
                }
            } catch {}
            return undefined;
        };
        HTMLElement.prototype.focus = wrappedFocus;
        _origElemFocus = origFocus;
        _wrappedElemFocus = wrappedFocus;
    }

    const jq = globalThis.jQuery || globalThis.$;
    if (jq?.fn && typeof jq.fn.focus === 'function') {
        const origJqFocus = jq.fn.focus;
        const wrappedJqFocus = function atbJqFocusGuard(...args) {
            if (_focusActive && args.length === 0 && this.length > 0) {
                const first = this[0];
                if (first && !shouldAllowMobileFocus(first, touchState, Date.now())) {
                    return this;
                }
            }
            return origJqFocus.apply(this, args);
        };
        jq.fn.focus = wrappedJqFocus;
        _origJqFocus = origJqFocus;
        _wrappedJqFocus = wrappedJqFocus;
    }

    _focusCleanups.push(() => {
        document.removeEventListener('touchstart', onUserTouch, { capture: true });
        document.removeEventListener('pointerdown', onUserTouch, { capture: true });
        document.removeEventListener('mousedown', onUserTouch, { capture: true });
        if (_wrappedElemFocus && typeof HTMLElement !== 'undefined' && HTMLElement.prototype.focus === _wrappedElemFocus && _origElemFocus) {
            HTMLElement.prototype.focus = _origElemFocus;
        }
        const j = globalThis.jQuery || globalThis.$;
        if (j?.fn && _wrappedJqFocus && j.fn.focus === _wrappedJqFocus && _origJqFocus) {
            j.fn.focus = _origJqFocus;
        }
        _origElemFocus = null;
        _wrappedElemFocus = null;
        _origJqFocus = null;
        _wrappedJqFocus = null;
    });
}

function deactivateMobileFocusGuard() {
    if (!_focusActive) return;
    _focusActive = false;
    for (const fn of _focusCleanups) {
        try { fn(); } catch {}
    }
    _focusCleanups = [];
}

// ============================================================================
// 2. pastePerformanceEnabled
// ============================================================================
function activatePastePerformance() {
    if (_pasteActive || typeof document === 'undefined') return;
    if (!isMobileEnv() && !globalThis.__ATB_FORCE_MOBILE__) return;
    _pasteActive = true;

    const stateByEl = new WeakMap();

    const flushEl = (el) => {
        const st = stateByEl.get(el);
        if (!st) return;
        if (st.timer !== null) {
            globalThis.clearTimeout(st.timer);
            st.timer = null;
        }
        if (!st.chunks.length) return;

        const payload = st.chunks.join('');
        st.chunks = [];
        st.buffering = false;

        try {
            const prevVis = el.style.visibility;
            el.style.visibility = 'hidden';
            const start = Number.isInteger(st.selStart) ? st.selStart : (el.selectionStart ?? el.value.length);
            const end = Number.isInteger(st.selEnd) ? st.selEnd : (el.selectionEnd ?? el.value.length);
            const before = el.value.slice(0, start);
            const after = el.value.slice(end);
            el.value = before + payload + after;
            const caret = start + payload.length;
            try { el.setSelectionRange(caret, caret); } catch {}
            st.selStart = null;
            st.selEnd = null;

            const finishFrame = () => {
                el.style.visibility = prevVis;
                el.dispatchEvent(new Event('input', { bubbles: true }));
            };
            if (typeof globalThis.requestAnimationFrame === 'function') {
                globalThis.requestAnimationFrame(finishFrame);
            } else {
                finishFrame();
            }
        } catch {
            el.style.visibility = '';
        }
    };

    const onBeforeInput = (ev) => {
        if (!_pasteActive) return;
        const el = ev.target;
        if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement)) return;
        if (el.readOnly || el.disabled) return;
        const inputType = String(ev.inputType || '');
        if (!inputType.startsWith('insert')) return;
        const data = typeof ev.data === 'string'
            ? ev.data
            : (ev.dataTransfer?.getData?.('text/plain') || '');
        if (!data) return;

        const now = Date.now();
        let st = stateByEl.get(el);
        if (!st) {
            st = { history: [], chunks: [], buffering: false, timer: null, selStart: null, selEnd: null };
            stateByEl.set(el, st);
        }

        const shouldBuffer = st.buffering || shouldBufferPasteBurst(st.history, data.length, now);
        st.history = st.history.filter(h => (now - h.t) <= 250);
        st.history.push({ t: now, len: data.length });

        if (!shouldBuffer) return;

        ev.preventDefault();
        if (!st.buffering) {
            st.buffering = true;
            st.selStart = el.selectionStart ?? el.value.length;
            st.selEnd = el.selectionEnd ?? el.value.length;
        }
        st.chunks.push(data);
        if (st.timer !== null) globalThis.clearTimeout(st.timer);
        const totalLen = st.chunks.reduce((acc, s) => acc + s.length, 0);
        const delayMs = totalLen >= 20000 ? 150 : 95;
        st.timer = globalThis.setTimeout(() => flushEl(el), delayMs);
    };

    document.addEventListener('beforeinput', onBeforeInput, true);
    _pasteCleanups.push(() => document.removeEventListener('beforeinput', onBeforeInput, true));
}

function deactivatePastePerformance() {
    if (!_pasteActive) return;
    _pasteActive = false;
    for (const fn of _pasteCleanups) {
        try { fn(); } catch {}
    }
    _pasteCleanups = [];
}

// ============================================================================
// 3. externalKeyboardFreezeEnabled
// ============================================================================
function activateExternalKeyboardFreeze() {
    if (_extKbActive || typeof window === 'undefined' || typeof document === 'undefined') return;
    if (!isMobileEnv() && !globalThis.__ATB_FORCE_MOBILE__) return;
    _extKbActive = true;

    let baseHeight = Math.max(window.innerHeight || 0, window.visualViewport?.height || 0);
    let baseWidth = window.innerWidth || 0;
    let frozen = false;
    let savedStyle = null;

    const getTarget = () => document.getElementById('sheld') || document.body;

    const unfreeze = () => {
        if (!frozen) return;
        frozen = false;
        const target = getTarget();
        if (target && savedStyle) {
            target.style.height = savedStyle.height;
            target.style.minHeight = savedStyle.minHeight;
            target.style.maxHeight = savedStyle.maxHeight;
        }
        savedStyle = null;
    };

    const onViewportResize = () => {
        if (!_extKbActive) return;
        const curW = window.innerWidth || 0;
        const curH = window.visualViewport?.height || window.innerHeight || 0;

        // Orientation or split-screen width change -> recalibrate baseline
        if (Math.abs(curW - baseWidth) > 30) {
            unfreeze();
            baseWidth = curW;
            baseHeight = curH;
            return;
        }

        if (curH >= baseHeight - 40) {
            baseHeight = Math.max(baseHeight, curH);
            unfreeze();
            return;
        }

        const shrink = baseHeight - curH;
        const stHasEditableFocus = isEditableElement(document.activeElement);
        if (shrink >= 120 && !stHasEditableFocus && !frozen) {
            const target = getTarget();
            if (target) {
                savedStyle = {
                    height: target.style.height,
                    minHeight: target.style.minHeight,
                    maxHeight: target.style.maxHeight,
                };
                target.style.height = `${baseHeight}px`;
                target.style.minHeight = `${baseHeight}px`;
                target.style.maxHeight = `${baseHeight}px`;
                frozen = true;
            }
        } else if (stHasEditableFocus && frozen) {
            unfreeze();
        }
    };

    window.addEventListener('resize', onViewportResize);
    window.visualViewport?.addEventListener?.('resize', onViewportResize);
    _extKbCleanups.push(() => {
        unfreeze();
        window.removeEventListener('resize', onViewportResize);
        window.visualViewport?.removeEventListener?.('resize', onViewportResize);
    });
}

function deactivateExternalKeyboardFreeze() {
    if (!_extKbActive) return;
    _extKbActive = false;
    for (const fn of _extKbCleanups) {
        try { fn(); } catch {}
    }
    _extKbCleanups = [];
}

// ============================================================================
// 4. innerUiKeyboardLockEnabled
// ============================================================================
function activateInnerUiKeyboardLock() {
    if (_innerUiActive || typeof document === 'undefined') return;
    if (!isMobileEnv() && !globalThis.__ATB_FORCE_MOBILE__) return;
    _innerUiActive = true;

    let locked = false;
    let savedChatStyle = null;

    const unlockChat = () => {
        if (!locked) return;
        locked = false;
        const chat = document.getElementById('chat');
        if (chat && savedChatStyle) {
            chat.style.height = savedChatStyle.height;
            chat.style.minHeight = savedChatStyle.minHeight;
            chat.style.contain = savedChatStyle.contain;
        }
        savedChatStyle = null;
    };

    const lockChat = () => {
        if (locked) return;
        const chat = document.getElementById('chat');
        if (!chat) return;
        const h = chat.getBoundingClientRect().height;
        if (h < 100) return;
        savedChatStyle = {
            height: chat.style.height,
            minHeight: chat.style.minHeight,
            contain: chat.style.contain,
        };
        chat.style.height = `${Math.round(h)}px`;
        chat.style.minHeight = `${Math.round(h)}px`;
        chat.style.contain = 'strict';
        locked = true;
    };

    const isUpperUiInput = (el) => {
        if (!isEditableElement(el)) return false;
        if (el.id === 'send_textarea' || el.closest('#form_sheld, #chat')) return false;
        return Boolean(el.closest('#WorldInfo, #left-nav-panel, #right-nav-panel, #character_popup, .drawer-content, .popup, dialog'));
    };

    const onFocusIn = (ev) => {
        if (!_innerUiActive) return;
        if (isUpperUiInput(ev.target)) lockChat();
        else unlockChat();
    };
    const onFocusOut = () => {
        if (!_innerUiActive) return;
        globalThis.setTimeout(() => {
            if (!_innerUiActive || !isUpperUiInput(document.activeElement)) {
                unlockChat();
            }
        }, 120);
    };

    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    _innerUiCleanups.push(() => {
        unlockChat();
        document.removeEventListener('focusin', onFocusIn, true);
        document.removeEventListener('focusout', onFocusOut, true);
    });
}

function deactivateInnerUiKeyboardLock() {
    if (!_innerUiActive) return;
    _innerUiActive = false;
    for (const fn of _innerUiCleanups) {
        try { fn(); } catch {}
    }
    _innerUiCleanups = [];
}

// ============================================================================
// 5. nativeHasCssFixEnabled
// ============================================================================
function normalizeSel(str) {
    return String(str || '').replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').trim();
}

function syncTopSettingsZIndex() {
    if (typeof document === 'undefined') return;
    const holder = document.getElementById('top-settings-holder');
    if (!holder) return;

    const hasModalDrawer = Boolean(
        document.querySelector('.drawer-content.maximized, .drawer-content.open, #character_popup.open'),
    );
    const hasOpenMidDrawer = Boolean(
        holder.querySelector('.drawer-content.openDrawer:not(.fillLeft):not(.fillRight)'),
    );
    const shouldElevate = _hasFixActive && hasModalDrawer && hasOpenMidDrawer;

    if (shouldElevate) {
        if (!_hasInlineManaged) {
            _hasOrigInlineZ = holder.style.zIndex;
            _hasInlineManaged = true;
        }
        if (holder.style.zIndex !== '4005') {
            holder.style.zIndex = '4005';
        }
    } else if (_hasInlineManaged) {
        holder.style.zIndex = _hasOrigInlineZ || '';
        _hasInlineManaged = false;
        _hasOrigInlineZ = null;
    }
}

function activateNativeHasCssFix() {
    if (_hasFixActive || typeof document === 'undefined') return;
    _hasFixActive = true;

    const targetNorm = normalizeSel(TARGET_HAS_SELECTOR);
    const collect = (rules, owner, out) => {
        for (let i = 0; i < rules.length; i++) {
            const r = rules[i];
            if (r?.type === 1 && typeof r.selectorText === 'string' && r.style) {
                if (normalizeSel(r.selectorText) === targetNorm && r.style.getPropertyValue('z-index') === '4005') {
                    out.push({ owner, index: i, cssText: r.cssText });
                    continue;
                }
            }
            if (r?.cssRules?.length) collect(r.cssRules, r, out);
        }
    };

    try {
        for (const sheet of Array.from(document.styleSheets || [])) {
            const ownerNode = sheet.ownerNode;
            if (!ownerNode || ownerNode.tagName !== 'LINK') continue;
            const href = String(ownerNode.getAttribute?.('href') || ownerNode.href || '');
            if (!/(?:^|\/)style\.css(?:\?|$)/i.test(href)) continue;

            let rules;
            try { rules = sheet.cssRules; } catch { continue; }
            if (!rules) continue;
            const found = [];
            collect(rules, sheet, found);
            // Delete from highest index downward so indices remain stable
            found.sort((a, b) => b.index - a.index);
            for (const item of found) {
                try {
                    item.owner.deleteRule(item.index);
                    _patchedHasRules.push(item);
                } catch {}
            }
        }
    } catch {}

    syncTopSettingsZIndex();

    if (!_hasObserver && typeof MutationObserver === 'function' && document.body) {
        _hasObserver = new MutationObserver(() => {
            if (_hasFixActive) syncTopSettingsZIndex();
        });
        const holder = document.getElementById('top-settings-holder');
        if (holder) {
            _hasObserver.observe(holder, { attributes: true, subtree: true, attributeFilter: ['class'] });
        }
        const charPop = document.getElementById('character_popup');
        if (charPop) {
            _hasObserver.observe(charPop, { attributes: true, attributeFilter: ['class'] });
        }
    }
}

function deactivateNativeHasCssFix() {
    if (!_hasFixActive) return;
    _hasFixActive = false;
    if (_hasObserver) {
        _hasObserver.disconnect();
        _hasObserver = null;
    }
    syncTopSettingsZIndex();
    // Re-insert removed rules in ascending original index order
    const toRestore = _patchedHasRules.slice().sort((a, b) => a.index - b.index);
    for (const item of toRestore) {
        try {
            const idx = Math.min(item.index, item.owner.cssRules.length);
            item.owner.insertRule(item.cssText, idx);
        } catch {}
    }
    _patchedHasRules = [];
}

// ============================================================================
// 6. chatKeyboardScanReductionEnabled & inputResizeGuardEnabled
// ============================================================================
function activateChatKeyboardScanReduction() {
    if (_scanReduceActive || typeof document === 'undefined') return;
    _scanReduceActive = true;
    injectStyle(STYLE_SCAN_ID, `
#chat .mes:not(:last-child) .mes_buttons {
    contain: layout style;
}
`);
    const ctx = globalThis.SillyTavern?.getContext?.();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (es && et?.CHAT_CHANGED) {
        const onChat = () => {
            if (!_scanReduceActive) return;
            const chat = document.getElementById('chat');
            if (!chat) return;
            const rows = chat.querySelectorAll('.mes');
            // Avoid forcing focusable tab scan over historical closed edit buttons during load
            const cutoff = Math.max(0, rows.length - 6);
            for (let i = 0; i < cutoff; i++) {
                const row = rows[i];
                if (!row.querySelector('.edit_textarea')) {
                    row.dataset.atbScanTrimmed = '1';
                }
            }
        };
        es.on(et.CHAT_CHANGED, onChat);
        _scanCleanups.push(() => {
            try { es.removeListener?.(et.CHAT_CHANGED, onChat); es.off?.(et.CHAT_CHANGED, onChat); } catch {}
        });
    }
}

function deactivateChatKeyboardScanReduction() {
    if (!_scanReduceActive) return;
    _scanReduceActive = false;
    removeStyle(STYLE_SCAN_ID);
    for (const fn of _scanCleanups) {
        try { fn(); } catch {}
    }
    _scanCleanups = [];
}

function activateInputResizeGuard() {
    if (_inputResizeActive || typeof document === 'undefined') return;
    _inputResizeActive = true;

    let rafId = null;
    const onTextareaInput = (ev) => {
        if (!_inputResizeActive) return;
        const ta = ev.target;
        if (!(ta instanceof HTMLTextAreaElement) || ta.id !== 'send_textarea') return;
        if (rafId !== null) return;
        const schedule = typeof globalThis.requestAnimationFrame === 'function'
            ? globalThis.requestAnimationFrame
            : (fn) => globalThis.setTimeout(fn, 16);
        rafId = schedule(() => {
            rafId = null;
            if (!_inputResizeActive || !ta.isConnected) return;
            // Coalesce height clamping cleanly inside a single paint frame
            const maxH = Math.round((window.innerHeight || 800) * 0.42);
            if (ta.scrollHeight > maxH) {
                ta.style.maxHeight = `${maxH}px`;
            }
        });
    };

    document.addEventListener('input', onTextareaInput, { passive: true, capture: true });
    _resizeCleanups.push(() => {
        if (rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
            try { globalThis.cancelAnimationFrame(rafId); } catch {}
            rafId = null;
        }
        document.removeEventListener('input', onTextareaInput, { capture: true });
    });
}

function deactivateInputResizeGuard() {
    if (!_inputResizeActive) return;
    _inputResizeActive = false;
    for (const fn of _resizeCleanups) {
        try { fn(); } catch {}
    }
    _resizeCleanups = [];
}

// ============================================================================
// 7. tokenCounterProgressiveEnabled
// ============================================================================
function unpatchTokenNodePrototypes() {
    if (!_tokenPatched) return;
    _tokenPatched = false;
    if (typeof Node !== 'undefined') {
        if (_origAppendChild) Node.prototype.appendChild = _origAppendChild;
        if (_origInsertBefore) Node.prototype.insertBefore = _origInsertBefore;
    }
    _origAppendChild = null;
    _origInsertBefore = null;
}

function patchTokenContainerIfOpen() {
    if (!_tokenProgActive || typeof document === 'undefined') return;
    const tokenOut = document.getElementById('tokenized_text') || document.querySelector('.tokenized_text, #dialogue_popup #tokenize_output');
    if (!tokenOut) {
        unpatchTokenNodePrototypes();
        return;
    }
    if (_tokenPatched || typeof Node === 'undefined') return;

    _tokenPatched = true;
    _origAppendChild = Node.prototype.appendChild;
    _origInsertBefore = Node.prototype.insertBefore;

    const BATCH_LIMIT = 450;
    let queue = [];
    let flushScheduled = false;
    let groupWrap = null;
    let groupCount = 0;

    const flushBatch = () => {
        flushScheduled = false;
        if (!queue.length || !tokenOut.isConnected) {
            queue = [];
            return;
        }
        const slice = queue.splice(0, BATCH_LIMIT);
        const frag = document.createDocumentFragment();
        for (const node of slice) {
            if (!groupWrap || groupCount >= 80) {
                groupWrap = document.createElement('span');
                groupWrap.className = 'atb-token-chunk';
                groupCount = 0;
                frag.appendChild(groupWrap);
            }
            _origAppendChild.call(groupWrap, node);
            groupCount++;
        }
        _origAppendChild.call(tokenOut, frag);
        if (queue.length > 0 && _tokenPatched) {
            flushScheduled = true;
            (globalThis.requestAnimationFrame || ((fn) => globalThis.setTimeout(fn, 16)))(flushBatch);
        }
    };

    Node.prototype.appendChild = function atbTokenAppend(child) {
        if (_tokenPatched && this === tokenOut && child?.nodeType === 1) {
            if (tokenOut.childNodes.length >= 600 || queue.length > 0) {
                queue.push(child);
                if (!flushScheduled) {
                    flushScheduled = true;
                    (globalThis.requestAnimationFrame || ((fn) => globalThis.setTimeout(fn, 16)))(flushBatch);
                }
                return child;
            }
        }
        return _origAppendChild.call(this, child);
    };

    Node.prototype.insertBefore = function atbTokenInsert(newNode, refNode) {
        return _origInsertBefore.call(this, newNode, refNode);
    };
}

function activateTokenCounterProgressive() {
    if (_tokenProgActive || typeof document === 'undefined') return;
    _tokenProgActive = true;
    injectStyle(STYLE_TOKEN_ID, `
.atb-token-chunk {
    display: inline;
    content-visibility: auto;
}
`);
    patchTokenContainerIfOpen();
    if (!_tokenObserver && typeof MutationObserver === 'function' && document.body) {
        _tokenObserver = new MutationObserver(() => {
            if (_tokenProgActive) patchTokenContainerIfOpen();
        });
        _tokenObserver.observe(document.body, { childList: true, subtree: true });
    }
}

function deactivateTokenCounterProgressive() {
    if (!_tokenProgActive) return;
    _tokenProgActive = false;
    if (_tokenObserver) {
        _tokenObserver.disconnect();
        _tokenObserver = null;
    }
    unpatchTokenNodePrototypes();
    removeStyle(STYLE_TOKEN_ID);
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncMobileKeyboardGuard(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('mobileFocus', () => {
        if (enabled && settings?.mobileFocusGuardEnabled !== false) activateMobileFocusGuard();
        else deactivateMobileFocusGuard();
    });
    run('pastePerf', () => {
        if (enabled && settings?.pastePerformanceEnabled !== false) activatePastePerformance();
        else deactivatePastePerformance();
    });
    run('extKeyboard', () => {
        if (enabled && settings?.externalKeyboardFreezeEnabled !== false) activateExternalKeyboardFreeze();
        else deactivateExternalKeyboardFreeze();
    });
    run('innerUiKb', () => {
        if (enabled && settings?.innerUiKeyboardLockEnabled !== false) activateInnerUiKeyboardLock();
        else deactivateInnerUiKeyboardLock();
    });
    run('nativeHasFix', () => {
        if (enabled && settings?.nativeHasCssFixEnabled !== false) activateNativeHasCssFix();
        else deactivateNativeHasCssFix();
    });
    run('chatScan', () => {
        if (enabled && settings?.chatKeyboardScanReductionEnabled !== false) activateChatKeyboardScanReduction();
        else deactivateChatKeyboardScanReduction();
    });
    run('inputResize', () => {
        if (enabled && settings?.inputResizeGuardEnabled !== false) activateInputResizeGuard();
        else deactivateInputResizeGuard();
    });
    run('tokenCounter', () => {
        if (enabled && settings?.tokenCounterProgressiveEnabled !== false) activateTokenCounterProgressive();
        else deactivateTokenCounterProgressive();
    });
}

export function deactivateMobileKeyboardGuard() {
    try { deactivateMobileFocusGuard(); } catch {}
    try { deactivatePastePerformance(); } catch {}
    try { deactivateExternalKeyboardFreeze(); } catch {}
    try { deactivateInnerUiKeyboardLock(); } catch {}
    try { deactivateNativeHasCssFix(); } catch {}
    try { deactivateChatKeyboardScanReduction(); } catch {}
    try { deactivateInputResizeGuard(); } catch {}
    try { deactivateTokenCounterProgressive(); } catch {}
}

export function getMobileKeyboardGuardState() {
    return {
        focusActive: _focusActive,
        pasteActive: _pasteActive,
        extKbActive: _extKbActive,
        innerUiActive: _innerUiActive,
        hasFixActive: _hasFixActive,
        scanReduceActive: _scanReduceActive,
        inputResizeActive: _inputResizeActive,
        tokenProgActive: _tokenProgActive,
    };
}
