/**
 * @file Akria-Turbo/mobile-core.js
 * @description Akria-Turbo v2.0.0 Group 1: Mobile Kernel & Keyboard Stability
 *              Empirically verified replacements for Mobile-Focus-Interceptor (MFI) on
 *              Android Luker 2.8.0 (zero document.body subtree observers, zero Node prototype
 *              patches, zero global non-passive pointermove listeners):
 *              1. mobileFocusGuard — Blocks programmatic auto-focus keyboard popups outside
 *                 a genuine user tap gesture window (900ms).
 *              2. nativeHasCssFix — Removes the 3 verified Luker style.css `body:has(...)
 *                 #top-settings-holder:has(...)` invalidation rules and mirrors z-index: 4005
 *                 via targeted observers strictly on #top-settings-holder & #character_popup.
 *              3. mobileKeyboardViewportLock — Freezes #chat pixel height during Android
 *                 floating-window keyboards or while editing inside settings/WorldInfo/popups
 *                 so the 100k+ px chat tree never reflows.
 *              4. pastePerformanceFix — Suppresses intermediate layout thrashing on large
 *                 mobile textarea pastes (> 400 chars) for 1 paint frame.
 */

'use strict';

const HAS_Z_INDEX_TARGET = '4005';
const STYLE_KB_LOCK_ID   = 'atb2-style-kb-lock';

const BAD_HAS_SELECTORS = Object.freeze([
    'body:has(.drawer-content.maximized) #top-settings-holder:has(.drawer-content.openDrawer:not(.fillLeft):not(.fillRight))',
    'body:has(.drawer-content.open) #top-settings-holder:has(.drawer-content.openDrawer:not(.fillLeft):not(.fillRight))',
    'body:has(#character_popup.open) #top-settings-holder:has(.drawer-content.openDrawer:not(.fillLeft):not(.fillRight))',
]);

let _focusActive         = false;
let _focusCleanups       = [];
let _origProtoFocus      = null;
let _wrappedProtoFocus   = null;
let _origJqFocus         = null;
let _wrappedJqFocus      = null;

let _hasFixActive        = false;
let _patchedHasRules     = [];
let _hasObservers        = [];
let _origHolderZIndex    = null;

let _kbLockActive        = false;
let _kbLockCleanups      = [];

let _pasteActive         = false;
let _pasteCleanups       = [];

export function isMobileEnv() {
    if (typeof window === 'undefined') return false;
    if (typeof globalThis.LukerAndroid === 'object' && globalThis.LukerAndroid !== null) return true;
    const ua = String(globalThis.navigator?.userAgent || '');
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    return Number(window.innerWidth || 0) > 0 && Number(window.innerWidth) <= 900;
}

function isEditableElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
        const t = String(el.type || 'text').toLowerCase();
        return !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(t);
    }
    return Boolean(el.isContentEditable);
}

// ============================================================================
// 1. mobileFocusGuard
// ============================================================================
function activateMobileFocusGuard() {
    if (_focusActive || typeof document === 'undefined' || !isMobileEnv()) return;
    _focusActive = true;

    let lastUserGestureAt = 0;
    let lastGestureTarget = null;

    const onGesture = (ev) => {
        lastUserGestureAt = Date.now();
        lastGestureTarget = ev.target instanceof Element ? ev.target : null;
    };

    const passiveOpts = { passive: true, capture: true };
    document.addEventListener('pointerdown', onGesture, passiveOpts);
    document.addEventListener('touchstart', onGesture, passiveOpts);
    document.addEventListener('click', onGesture, passiveOpts);

    const shouldAllowFocus = (el) => {
        if (!isEditableElement(el)) return true;
        const delta = Date.now() - lastUserGestureAt;
        if (delta <= 900) {
            if (!lastGestureTarget) return true;
            if (lastGestureTarget === el || el.contains?.(lastGestureTarget) || lastGestureTarget.contains?.(el)) {
                return true;
            }
            // Allow label click or explicit edit/search trigger buttons within gesture window
            if (lastGestureTarget.closest?.('label, .mes_edit, .edit_textarea, .menu_button, .fa-magnifying-glass, #rm_search_bar, .mlm-sd-btn, .mlm-cm-input')) {
                return true;
            }
        }
        return false;
    };

    if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.focus === 'function' && !_wrappedProtoFocus) {
        const orig = HTMLElement.prototype.focus;
        const wrapped = function atb2FocusGuard(...args) {
            if (_focusActive && !shouldAllowFocus(this)) {
                return undefined;
            }
            return orig.apply(this, args);
        };
        HTMLElement.prototype.focus = wrapped;
        _origProtoFocus = orig;
        _wrappedProtoFocus = wrapped;
    }

    const jq = globalThis.jQuery || globalThis.$;
    if (jq?.fn && typeof jq.fn.focus === 'function' && !_wrappedJqFocus) {
        const origJq = jq.fn.focus;
        const wrappedJq = function atb2JqFocusGuard(...args) {
            if (_focusActive && args.length === 0 && this.length > 0 && !shouldAllowFocus(this[0])) {
                return this;
            }
            return origJq.apply(this, args);
        };
        jq.fn.focus = wrappedJq;
        _origJqFocus = origJq;
        _wrappedJqFocus = wrappedJq;
    }

    _focusCleanups.push(() => {
        document.removeEventListener('pointerdown', onGesture, passiveOpts);
        document.removeEventListener('touchstart', onGesture, passiveOpts);
        document.removeEventListener('click', onGesture, passiveOpts);
        if (_wrappedProtoFocus && HTMLElement.prototype.focus === _wrappedProtoFocus && _origProtoFocus) {
            HTMLElement.prototype.focus = _origProtoFocus;
        }
        _origProtoFocus = null;
        _wrappedProtoFocus = null;
        const jqNow = globalThis.jQuery || globalThis.$;
        if (jqNow?.fn && _wrappedJqFocus && jqNow.fn.focus === _wrappedJqFocus && _origJqFocus) {
            jqNow.fn.focus = _origJqFocus;
        }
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
// 2. nativeHasCssFix (Targeted Luker 2.8.0 style.css :has() invalidation fix)
// ============================================================================
export function isTargetNativeHasRule(selectorText) {
    const sel = String(selectorText || '').replace(/\s+/g, ' ').trim();
    if (!sel.includes(':has(')) return false;
    return (
        sel.includes('#top-settings-holder:has(.drawer-content.openDrawer')
        && (
            sel.includes('body:has(.drawer-content.maximized)')
            || sel.includes('body:has(.drawer-content.open)')
            || sel.includes('body:has(#character_popup.open)')
        )
    );
}

function syncTopHolderZIndex() {
    if (!_hasFixActive || typeof document === 'undefined') return;
    const holder = document.getElementById('top-settings-holder');
    if (!holder) return;

    const hasCenterOpenDrawer = Boolean(
        holder.querySelector('.drawer-content.openDrawer:not(.fillLeft):not(.fillRight)'),
    );
    const hasUnderlyingOverlay = Boolean(
        document.querySelector('.drawer-content.maximized, .drawer-content.open, #character_popup.open'),
    );

    if (hasCenterOpenDrawer && hasUnderlyingOverlay) {
        if (_origHolderZIndex === null) {
            _origHolderZIndex = holder.style.zIndex || '';
        }
        if (holder.style.zIndex !== HAS_Z_INDEX_TARGET) {
            holder.style.zIndex = HAS_Z_INDEX_TARGET;
        }
    } else if (_origHolderZIndex !== null) {
        holder.style.zIndex = _origHolderZIndex;
        _origHolderZIndex = null;
    }
}

function activateNativeHasCssFix() {
    if (_hasFixActive || typeof document === 'undefined') return;
    _hasFixActive = true;

    for (const sheet of Array.from(document.styleSheets || [])) {
        let rules;
        try {
            rules = sheet.cssRules;
        } catch {
            continue;
        }
        if (!rules) continue;

        // Walk backwards so deleteRule indices remain valid
        for (let i = rules.length - 1; i >= 0; i--) {
            const rule = rules[i];
            if (rule?.type === 1 && isTargetNativeHasRule(rule.selectorText)) {
                const cssText = rule.cssText;
                try {
                    sheet.deleteRule(i);
                    _patchedHasRules.push({ sheet, cssText });
                } catch {}
            }
        }
    }

    syncTopHolderZIndex();

    if (typeof MutationObserver === 'function') {
        const targets = [
            document.getElementById('top-settings-holder'),
            document.getElementById('character_popup'),
        ].filter(Boolean);

        for (const t of targets) {
            const obs = new MutationObserver(() => syncTopHolderZIndex());
            obs.observe(t, {
                attributes: true,
                attributeFilter: ['class'],
                subtree: t.id === 'top-settings-holder',
            });
            _hasObservers.push(obs);
        }
    }
}

function deactivateNativeHasCssFix() {
    if (!_hasFixActive) return;
    _hasFixActive = false;

    for (const obs of _hasObservers) {
        try { obs.disconnect(); } catch {}
    }
    _hasObservers = [];

    for (const { sheet, cssText } of _patchedHasRules.reverse()) {
        try {
            sheet.insertRule(cssText, sheet.cssRules.length);
        } catch {}
    }
    _patchedHasRules = [];

    if (typeof document !== 'undefined' && _origHolderZIndex !== null) {
        const holder = document.getElementById('top-settings-holder');
        if (holder) holder.style.zIndex = _origHolderZIndex;
        _origHolderZIndex = null;
    }
}

// ============================================================================
// 3. mobileKeyboardViewportLock (Unified External Keyboard + Inner-UI Chat Freeze)
// ============================================================================
function activateMobileKeyboardViewportLock() {
    if (_kbLockActive || typeof window === 'undefined' || typeof document === 'undefined' || !isMobileEnv()) return;
    _kbLockActive = true;

    let baselineHeight = Math.round(window.visualViewport?.height || window.innerHeight || 0);
    let frozen = false;
    let rafId = null;

    const applyFreeze = (freezeHeightPx) => {
        if (frozen) return;
        frozen = true;
        let styleEl = document.getElementById(STYLE_KB_LOCK_ID);
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = STYLE_KB_LOCK_ID;
            (document.head || document.documentElement).appendChild(styleEl);
        }
        const h = Math.max(320, Math.round(freezeHeightPx));
        styleEl.textContent = `
#sheld { height: ${h}px !important; max-height: ${h}px !important; }
#chat { overflow-anchor: none !important; }
`;
    };

    const releaseFreeze = () => {
        if (!frozen) return;
        frozen = false;
        document.getElementById(STYLE_KB_LOCK_ID)?.remove();
    };

    const evaluateViewport = () => {
        rafId = null;
        if (!_kbLockActive) return;
        const curH = Math.round(window.visualViewport?.height || window.innerHeight || 0);
        if (!curH) return;

        if (curH >= baselineHeight - 24) {
            baselineHeight = Math.max(baselineHeight, curH);
            releaseFreeze();
            return;
        }

        const shrink = baselineHeight - curH;
        if (shrink < 120) return;

        const activeEl = document.activeElement;
        const isMainSendInput = Boolean(
            activeEl && (activeEl.id === 'send_textarea' || activeEl.closest?.('#chat .edit_textarea')),
        );

        // If keyboard opened while focus is NOT on main chat input (i.e. external floating window,
        // or typing inside WorldInfo / settings / popup / drawer), freeze #sheld so 100k+ px #chat doesn't reflow!
        if (!isMainSendInput) {
            applyFreeze(baselineHeight);
        } else {
            releaseFreeze();
        }
    };

    const onViewportResize = () => {
        if (rafId !== null) return;
        rafId = (globalThis.requestAnimationFrame || ((fn) => globalThis.setTimeout(fn, 16)))(evaluateViewport);
    };

    const onOrientation = () => {
        releaseFreeze();
        globalThis.setTimeout(() => {
            baselineHeight = Math.round(window.visualViewport?.height || window.innerHeight || 0);
        }, 300);
    };

    window.visualViewport?.addEventListener('resize', onViewportResize, { passive: true });
    window.addEventListener('resize', onViewportResize, { passive: true });
    window.addEventListener('orientationchange', onOrientation, { passive: true });

    _kbLockCleanups.push(() => {
        if (rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
            try { globalThis.cancelAnimationFrame(rafId); } catch {}
            rafId = null;
        }
        window.visualViewport?.removeEventListener('resize', onViewportResize);
        window.removeEventListener('resize', onViewportResize);
        window.removeEventListener('orientationchange', onOrientation);
        releaseFreeze();
    });
}

function deactivateMobileKeyboardViewportLock() {
    if (!_kbLockActive) return;
    _kbLockActive = false;
    for (const fn of _kbLockCleanups) {
        try { fn(); } catch {}
    }
    _kbLockCleanups = [];
}

// ============================================================================
// 4. pastePerformanceFix (Large Mobile Paste Paint Coalescing)
// ============================================================================
function activatePastePerformanceFix() {
    if (_pasteActive || typeof document === 'undefined' || !isMobileEnv()) return;
    _pasteActive = true;

    const pendingRestore = new WeakMap();

    const onPaste = (ev) => {
        if (!_pasteActive) return;
        const target = ev.target;
        if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return;
        const text = ev.clipboardData?.getData?.('text/plain') || '';
        if (text.length < 400) return;

        if (pendingRestore.has(target)) return;
        const prevVis = target.style.visibility;
        target.style.visibility = 'hidden';

        const restore = () => {
            pendingRestore.delete(target);
            if (target.isConnected) {
                target.style.visibility = prevVis;
            }
        };
        const id = (globalThis.requestAnimationFrame || ((fn) => globalThis.setTimeout(fn, 16)))(() => {
            (globalThis.requestAnimationFrame || ((fn) => globalThis.setTimeout(fn, 16)))(restore);
        });
        pendingRestore.set(target, { id, restore });
    };

    document.addEventListener('paste', onPaste, true);
    _pasteCleanups.push(() => {
        document.removeEventListener('paste', onPaste, true);
    });
}

function deactivatePastePerformanceFix() {
    if (!_pasteActive) return;
    _pasteActive = false;
    for (const fn of _pasteCleanups) {
        try { fn(); } catch {}
    }
    _pasteCleanups = [];
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncMobileCore(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('mobileFocusGuard', () => {
        if (enabled && settings?.mobileFocusGuard !== false) activateMobileFocusGuard();
        else deactivateMobileFocusGuard();
    });
    run('nativeHasCssFix', () => {
        if (enabled && settings?.nativeHasCssFix !== false) activateNativeHasCssFix();
        else deactivateNativeHasCssFix();
    });
    run('mobileKeyboardViewportLock', () => {
        if (enabled && settings?.mobileKeyboardViewportLock !== false) activateMobileKeyboardViewportLock();
        else deactivateMobileKeyboardViewportLock();
    });
    run('pastePerformanceFix', () => {
        if (enabled && settings?.pastePerformanceFix !== false) activatePastePerformanceFix();
        else deactivatePastePerformanceFix();
    });
}

export function deactivateMobileCore() {
    try { deactivateMobileFocusGuard(); } catch {}
    try { deactivateNativeHasCssFix(); } catch {}
    try { deactivateMobileKeyboardViewportLock(); } catch {}
    try { deactivatePastePerformanceFix(); } catch {}
}

export function getMobileCoreState() {
    return {
        focusActive: _focusActive,
        hasFixActive: _hasFixActive,
        patchedHasRuleCount: _patchedHasRules.length,
        kbLockActive: _kbLockActive,
        pasteActive: _pasteActive,
    };
}
