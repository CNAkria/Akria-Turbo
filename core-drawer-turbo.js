/**
 * @file Akria-Turbo/core-drawer-turbo.js
 * @description Module Group 1A:
 *   1. drawerInstantCacheEnabled — Keeps fixed top-level drawers (#left-nav-panel,
 *      #WorldInfo, #right-nav-panel) layout-cached using content-visibility: hidden
 *      while preserving each panel's native display type (flex vs block), patches
 *      jQuery :visible for .closedDrawer compatibility, and performs a 1-frame silent
 *      idle prewarm on APP_READY so even the very first open takes ~30ms.
 *   2. drawerFastRevealEnabled — Eliminates reflow-heavy slideToggle animations on
 *      .inline-drawer and #avatar-and-name-block and removes opening delay without
 *      using GPU-expensive clip-path animations over backdrop-filter drawers.
 */

'use strict';

const STYLE_CACHE_ID  = 'atb-style-drawer-cache';
const STYLE_REVEAL_ID = 'atb-style-drawer-reveal';
const TOP_DRAWER_SELECTOR = '#left-nav-panel.closedDrawer, #WorldInfo.closedDrawer, #right-nav-panel.closedDrawer';

let _cacheActive          = false;
let _revealActive         = false;
let _origJqVisible        = null;
let _wrappedJqVisible     = null;
let _prewarmTimer         = null;
let _prewarmIdleId        = null;
let _prewarmBoundEvents   = [];
let _prewarmDone          = false;

let _origSlideToggle      = null;
let _origSlideDown        = null;
let _origSlideUp          = null;
let _wrappedSlideToggle   = null;
let _wrappedSlideDown     = null;
let _wrappedSlideUp       = null;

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
    if (el.textContent !== cssText) {
        el.textContent = cssText;
    }
}

function removeStyle(id) {
    if (typeof document === 'undefined') return;
    document.getElementById(id)?.remove();
}

export function isElementHiddenByClosedDrawer(elem) {
    if (!elem || typeof elem !== 'object') return false;
    if (typeof elem.closest === 'function') {
        if (elem.closest('.closedDrawer')) return true;
    }
    let cur = elem;
    while (cur) {
        if (cur.classList?.contains?.('closedDrawer')) return true;
        cur = cur.parentElement || cur.parentNode || null;
    }
    return false;
}

export function installDrawerVisiblePatch(jqRef = globalThis.jQuery || globalThis.$) {
    const jq = jqRef;
    const pseudos = jq?.expr?.pseudos || jq?.expr?.filters;
    if (!pseudos || typeof pseudos.visible !== 'function') return false;
    if (_wrappedJqVisible && pseudos.visible === _wrappedJqVisible) return true;

    const orig = pseudos.visible;
    const wrapped = function atbVisiblePseudo(elem) {
        if (_cacheActive && isElementHiddenByClosedDrawer(elem)) {
            return false;
        }
        return orig.call(this, elem);
    };
    pseudos.visible = wrapped;
    _origJqVisible = orig;
    _wrappedJqVisible = wrapped;
    return true;
}

export function uninstallDrawerVisiblePatch(jqRef = globalThis.jQuery || globalThis.$) {
    const jq = jqRef;
    const pseudos = jq?.expr?.pseudos || jq?.expr?.filters;
    if (pseudos && _wrappedJqVisible && pseudos.visible === _wrappedJqVisible && _origJqVisible) {
        pseudos.visible = _origJqVisible;
    }
    _origJqVisible = null;
    _wrappedJqVisible = null;
}

function runSilentDrawerPrewarm() {
    if (!_cacheActive || _prewarmDone || typeof document === 'undefined') return;
    const leftPanel = document.getElementById('left-nav-panel');
    if (!leftPanel || !leftPanel.classList.contains('closedDrawer')) return;

    _prewarmDone = true;
    try {
        // Keep completely invisible & non-interactive while triggering 1-frame layout cache build
        const prevCv = leftPanel.style.getPropertyValue('content-visibility');
        const prevCvPrio = leftPanel.style.getPropertyPriority('content-visibility');
        leftPanel.style.setProperty('content-visibility', 'visible', 'important');
        void leftPanel.offsetHeight;
        const restore = () => {
            if (prevCv) {
                leftPanel.style.setProperty('content-visibility', prevCv, prevCvPrio);
            } else {
                leftPanel.style.removeProperty('content-visibility');
            }
        };
        if (typeof globalThis.requestAnimationFrame === 'function') {
            globalThis.requestAnimationFrame(() => restore());
        } else {
            restore();
        }
    } catch {}
}

function scheduleSilentPrewarm() {
    cancelSilentPrewarm();
    if (!_cacheActive || _prewarmDone) return;

    const triggerIdle = () => {
        if (!_cacheActive || _prewarmDone) return;
        if (typeof globalThis.requestIdleCallback === 'function') {
            _prewarmIdleId = globalThis.requestIdleCallback(() => {
                _prewarmIdleId = null;
                runSilentDrawerPrewarm();
            }, { timeout: 1800 });
        } else {
            _prewarmTimer = globalThis.setTimeout(() => {
                _prewarmTimer = null;
                runSilentDrawerPrewarm();
            }, 900);
        }
    };

    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (es && et?.APP_READY) {
        const onReady = () => {
            _prewarmTimer = globalThis.setTimeout(triggerIdle, 900);
        };
        es.on(et.APP_READY, onReady);
        _prewarmBoundEvents.push({ es, ev: et.APP_READY, fn: onReady });
    }
    // Also arm fallback timer after startup settle (2200ms) in case APP_READY fired early
    _prewarmTimer = globalThis.setTimeout(triggerIdle, 2400);
}

function cancelSilentPrewarm() {
    if (_prewarmTimer !== null) {
        globalThis.clearTimeout(_prewarmTimer);
        _prewarmTimer = null;
    }
    if (_prewarmIdleId !== null && typeof globalThis.cancelIdleCallback === 'function') {
        try { globalThis.cancelIdleCallback(_prewarmIdleId); } catch {}
        _prewarmIdleId = null;
    }
    for (const { es, ev, fn } of _prewarmBoundEvents) {
        try {
            es.removeListener?.(ev, fn);
            es.off?.(ev, fn);
        } catch {}
    }
    _prewarmBoundEvents = [];
}

function activateDrawerInstantCache() {
    if (_cacheActive) return;
    _cacheActive = true;

    // Preserve each fixed top-level drawer's native display type:
    // #left-nav-panel (.fillLeft) & #right-nav-panel (.fillRight) -> flex
    // #WorldInfo (.drawer-content) -> block
    const css = `
#left-nav-panel.closedDrawer,
#right-nav-panel.closedDrawer {
    display: flex !important;
    height: 100% !important;
    content-visibility: hidden !important;
    visibility: hidden !important;
    opacity: 0 !important;
    pointer-events: none !important;
    z-index: -1 !important;
    contain: strict !important;
    transition: none !important;
    animation: none !important;
}
#WorldInfo.closedDrawer {
    display: block !important;
    content-visibility: hidden !important;
    visibility: hidden !important;
    opacity: 0 !important;
    pointer-events: none !important;
    z-index: -1 !important;
    contain: strict !important;
    transition: none !important;
    animation: none !important;
}
#left-nav-panel.openDrawer,
#right-nav-panel.openDrawer,
#WorldInfo.openDrawer {
    content-visibility: visible !important;
    visibility: visible !important;
    opacity: 1 !important;
}
`;
    injectStyle(STYLE_CACHE_ID, css);
    installDrawerVisiblePatch();
    scheduleSilentPrewarm();
}

function deactivateDrawerInstantCache() {
    if (!_cacheActive) return;
    _cacheActive = false;
    cancelSilentPrewarm();
    uninstallDrawerVisiblePatch();
    removeStyle(STYLE_CACHE_ID);
    if (typeof document !== 'undefined') {
        const leftPanel = document.getElementById('left-nav-panel');
        if (leftPanel) leftPanel.style.removeProperty('content-visibility');
    }
}

function isFastSlideTarget(jqObj) {
    if (!jqObj || !jqObj.length) return false;
    for (let i = 0; i < jqObj.length; i++) {
        const el = jqObj[i];
        if (!el || el.nodeType !== 1) return false;
        const match = Boolean(
            el.classList?.contains?.('inline-drawer-content')
            || el.id === 'avatar-and-name-block'
            || el.closest?.('#avatar-and-name-block') === el
            || el.classList?.contains?.('drawer-content'),
        );
        if (!match) return false;
    }
    return true;
}

function extractSlideCallback(args) {
    for (let i = args.length - 1; i >= 0; i--) {
        if (typeof args[i] === 'function') return args[i];
        if (args[i] && typeof args[i] === 'object' && typeof args[i].complete === 'function') {
            return args[i].complete;
        }
    }
    return null;
}

function activateDrawerFastReveal() {
    if (_revealActive) return;
    _revealActive = true;

    // Zero-reflow instant reveal without expensive GPU clip-path shaders over backdrop-filter
    const css = `
.drawer-content,
.drawer-content.openDrawer,
.drawer-content.closedDrawer,
.fillLeft.openDrawer,
.fillRight.openDrawer,
.inline-drawer-content,
#avatar-and-name-block {
    transition: none !important;
    animation: none !important;
}
`;
    injectStyle(STYLE_REVEAL_ID, css);

    const jq = globalThis.jQuery || globalThis.$;
    if (jq?.fn) {
        if (!_wrappedSlideToggle && typeof jq.fn.slideToggle === 'function') {
            const orig = jq.fn.slideToggle;
            const wrapped = function atbSlideToggle(...args) {
                if (_revealActive && isFastSlideTarget(this)) {
                    const cb = extractSlideCallback(args);
                    this.each(function () {
                        const $el = jq(this);
                        const hidden = $el.css('display') === 'none' || this.style.display === 'none';
                        if (hidden) $el.show();
                        else $el.hide();
                        if (cb) cb.call(this);
                    });
                    return this;
                }
                return orig.apply(this, args);
            };
            jq.fn.slideToggle = wrapped;
            _origSlideToggle = orig;
            _wrappedSlideToggle = wrapped;
        }

        if (!_wrappedSlideDown && typeof jq.fn.slideDown === 'function') {
            const orig = jq.fn.slideDown;
            const wrapped = function atbSlideDown(...args) {
                if (_revealActive && isFastSlideTarget(this)) {
                    const cb = extractSlideCallback(args);
                    this.show();
                    if (cb) this.each(function () { cb.call(this); });
                    return this;
                }
                return orig.apply(this, args);
            };
            jq.fn.slideDown = wrapped;
            _origSlideDown = orig;
            _wrappedSlideDown = wrapped;
        }

        if (!_wrappedSlideUp && typeof jq.fn.slideUp === 'function') {
            const orig = jq.fn.slideUp;
            const wrapped = function atbSlideUp(...args) {
                if (_revealActive && isFastSlideTarget(this)) {
                    const cb = extractSlideCallback(args);
                    this.hide();
                    if (cb) this.each(function () { cb.call(this); });
                    return this;
                }
                return orig.apply(this, args);
            };
            jq.fn.slideUp = wrapped;
            _origSlideUp = orig;
            _wrappedSlideUp = wrapped;
        }
    }
}

function deactivateDrawerFastReveal() {
    if (!_revealActive) return;
    _revealActive = false;
    removeStyle(STYLE_REVEAL_ID);

    const jq = globalThis.jQuery || globalThis.$;
    if (jq?.fn) {
        if (_wrappedSlideToggle && jq.fn.slideToggle === _wrappedSlideToggle && _origSlideToggle) {
            jq.fn.slideToggle = _origSlideToggle;
        }
        if (_wrappedSlideDown && jq.fn.slideDown === _wrappedSlideDown && _origSlideDown) {
            jq.fn.slideDown = _origSlideDown;
        }
        if (_wrappedSlideUp && jq.fn.slideUp === _wrappedSlideUp && _origSlideUp) {
            jq.fn.slideUp = _origSlideUp;
        }
    }
    _origSlideToggle = null;
    _wrappedSlideToggle = null;
    _origSlideDown = null;
    _wrappedSlideDown = null;
    _origSlideUp = null;
    _wrappedSlideUp = null;
}

export function syncCoreDrawerTurbo(settings) {
    const enabled = settings?.masterEnabled !== false;
    try {
        if (enabled && settings?.drawerInstantCacheEnabled !== false) activateDrawerInstantCache();
        else deactivateDrawerInstantCache();
    } catch (err) {
        console.warn('[Akria-Turbo:drawerCache]', err);
    }

    try {
        if (enabled && settings?.drawerFastRevealEnabled !== false) activateDrawerFastReveal();
        else deactivateDrawerFastReveal();
    } catch (err) {
        console.warn('[Akria-Turbo:drawerReveal]', err);
    }
}

export function deactivateCoreDrawerTurbo() {
    try { deactivateDrawerInstantCache(); } catch {}
    try { deactivateDrawerFastReveal(); } catch {}
}

export function getCoreDrawerTurboState() {
    return {
        cacheActive: _cacheActive,
        revealActive: _revealActive,
        topDrawerSelector: TOP_DRAWER_SELECTOR,
        visiblePatched: Boolean(_wrappedJqVisible),
    };
}
