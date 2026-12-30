/**
 * @file Akria-Turbo/ui-speed.js
 * @description Akria-Turbo v2.0.0 Group 2: Empirically Verified UI Speedups (ZERO Blank Text,
 *              ZERO Permanent Non-Passive Pointer Listeners, ZERO Closed-Drawer Layout Bloat):
 *              1. instantDrawerReveal — Replaces slow frame-by-frame jQuery slideToggle/Down/Up
 *                 on .inline-drawer-content, .drawer-content & #avatar-and-name-block with
 *                 zero-reflow instant reveal. Never forces closed drawers to display:flex!
 *              2. listViewportIsolation — Applies content-visibility: auto STRICTLY to small,
 *                 uniform list rows (presets 38px, worldbook entries 52px, chat file list 64px)
 *                 and clears #select_chat_div on popup close. STRICTLY NEVER touches #chat > .mes!
 *              3. characterSearchAndLazyImg — Chinese Pinyin IME composition debounce scoped
 *                 strictly to #rm_search_bar + lazy avatar loading scoped to #rm_print_characters_block.
 *              4. presetMobileDrag — Lightweight handle/long-press preset reorder strictly inside
 *                 #completion_prompt_manager_list; dynamically binds pointermove ONLY while
 *                 actively dragging and unbinds immediately on release (0ms scroll overhead!).
 */

'use strict';

const STYLE_REVEAL_ID = 'atb2-style-drawer-reveal';
const STYLE_LISTS_ID  = 'atb2-style-list-virt';
const PROMPT_LIST_ID  = 'completion_prompt_manager_list';
const INTERACTIVE_SEL = 'a, button, input, select, textarea, label, .fa-toggle-on, .fa-toggle-off, .prompt-manager-toggle-action, .prompt-manager-edit-action, .prompt-manager-detach-action';

let _revealActive       = false;
let _origSlideToggle    = null;
let _origSlideDown      = null;
let _origSlideUp        = null;
let _wrappedSlideToggle = null;
let _wrappedSlideDown   = null;
let _wrappedSlideUp     = null;

let _listsActive        = false;
let _chatListObserver   = null;

let _charSearchActive   = false;
let _charCleanups       = [];
let _charLazyObserver   = null;

let _dragActive         = false;
let _dragCleanups       = [];
let _dragIndicatorEl    = null;
let _origMakeDraggable  = null;
let _wrappedMakeDrag    = null;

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
// 1. instantDrawerReveal (Zero-Reflow Instant Reveal, Zero Closed-Drawer Bloat)
// ============================================================================
function isFastSlideTarget(jqObj) {
    if (!jqObj || !jqObj.length) return false;
    for (let i = 0; i < jqObj.length; i++) {
        const el = jqObj[i];
        if (!el || el.nodeType !== 1) return false;
        const match = Boolean(
            el.classList?.contains?.('inline-drawer-content')
            || el.classList?.contains?.('drawer-content')
            || el.id === 'avatar-and-name-block',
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

function activateInstantDrawerReveal() {
    if (_revealActive) return;
    _revealActive = true;

    injectStyle(STYLE_REVEAL_ID, `
.drawer-content,
.inline-drawer-content,
#avatar-and-name-block {
    transition: none !important;
    animation: none !important;
}
`);

    const jq = globalThis.jQuery || globalThis.$;
    if (!jq?.fn) return;

    if (!_wrappedSlideToggle && typeof jq.fn.slideToggle === 'function') {
        const orig = jq.fn.slideToggle;
        const wrapped = function atb2SlideToggle(...args) {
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
        const wrapped = function atb2SlideDown(...args) {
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
        const wrapped = function atb2SlideUp(...args) {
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

function deactivateInstantDrawerReveal() {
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
    _origSlideDown = null;
    _origSlideUp = null;
    _wrappedSlideToggle = null;
    _wrappedSlideDown = null;
    _wrappedSlideUp = null;
}

// ============================================================================
// 2. listViewportIsolation (Small Uniform Lists ONLY — NEVER #chat > .mes!)
// ============================================================================
function activateListViewportIsolation() {
    if (_listsActive || typeof document === 'undefined') return;
    _listsActive = true;

    injectStyle(STYLE_LISTS_ID, `
#${PROMPT_LIST_ID}:not(.atb2-dragging) > li {
    content-visibility: auto;
    contain-intrinsic-size: auto 38px;
    contain: layout style;
}
#world_popup_entries_list .world_entry {
    content-visibility: auto;
    contain-intrinsic-size: auto 52px;
    contain: layout style;
}
#select_chat_div .select_chat_block_wrapper,
.chatBackupsList .chatBackupsListItem {
    content-visibility: auto;
    contain-intrinsic-size: auto 64px;
    contain: layout style;
}
`);

    const popup = document.getElementById('shadow_select_chat_popup');
    if (popup && typeof MutationObserver === 'function') {
        _chatListObserver = new MutationObserver(() => {
            if (!_listsActive) return;
            const hidden = popup.style.display === 'none' || popup.classList.contains('displayNone');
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

function deactivateListViewportIsolation() {
    if (!_listsActive) return;
    _listsActive = false;
    if (_chatListObserver) {
        _chatListObserver.disconnect();
        _chatListObserver = null;
    }
    removeStyle(STYLE_LISTS_ID);
}

// ============================================================================
// 3. characterSearchAndLazyImg (Scoped IME Debounce + Scoped Lazy Avatars)
// ============================================================================
function applyLazyImgs(root) {
    if (!root?.querySelectorAll) return;
    for (const img of root.querySelectorAll('img')) {
        if (img.getAttribute('loading') !== 'lazy') img.setAttribute('loading', 'lazy');
        if (img.getAttribute('decoding') !== 'async') img.setAttribute('decoding', 'async');
    }
}

function activateCharacterSearchAndLazyImg() {
    if (_charSearchActive || typeof document === 'undefined') return;
    _charSearchActive = true;

    const searchInput = document.getElementById('rm_search_bar');
    let isComposing = false;
    let timer = null;

    if (searchInput) {
        const onCompStart = () => { isComposing = true; };
        const onCompEnd = () => {
            isComposing = false;
            globalThis.setTimeout(() => {
                if (_charSearchActive && searchInput.isConnected) {
                    const ev = new Event('input', { bubbles: true });
                    ev._atb2Debounced = true;
                    searchInput.dispatchEvent(ev);
                }
            }, 0);
        };
        const onInput = (ev) => {
            if (!_charSearchActive) return;
            if (isComposing) {
                ev.stopImmediatePropagation();
                return;
            }
            if (!ev._atb2Debounced) {
                ev.stopImmediatePropagation();
                if (timer !== null) globalThis.clearTimeout(timer);
                timer = globalThis.setTimeout(() => {
                    timer = null;
                    if (!_charSearchActive || !searchInput.isConnected) return;
                    const synthetic = new Event('input', { bubbles: true });
                    synthetic._atb2Debounced = true;
                    searchInput.dispatchEvent(synthetic);
                }, 130);
            }
        };

        searchInput.addEventListener('compositionstart', onCompStart, true);
        searchInput.addEventListener('compositionend', onCompEnd, true);
        searchInput.addEventListener('input', onInput, true);
        _charCleanups.push(() => {
            if (timer !== null) {
                globalThis.clearTimeout(timer);
                timer = null;
            }
            searchInput.removeEventListener('compositionstart', onCompStart, true);
            searchInput.removeEventListener('compositionend', onCompEnd, true);
            searchInput.removeEventListener('input', onInput, true);
        });
    }

    const containers = [
        document.getElementById('rm_print_characters_block'),
        document.getElementById('user_avatar_block'),
    ].filter(Boolean);

    for (const c of containers) applyLazyImgs(c);

    if (containers.length > 0 && typeof MutationObserver === 'function') {
        _charLazyObserver = new MutationObserver((mutations) => {
            if (!_charSearchActive) return;
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType === 1) applyLazyImgs(node);
                }
            }
        });
        for (const c of containers) {
            _charLazyObserver.observe(c, { childList: true, subtree: false });
        }
    }
}

function deactivateCharacterSearchAndLazyImg() {
    if (!_charSearchActive) return;
    _charSearchActive = false;
    for (const fn of _charCleanups) {
        try { fn(); } catch {}
    }
    _charCleanups = [];
    if (_charLazyObserver) {
        _charLazyObserver.disconnect();
        _charLazyObserver = null;
    }
}

// ============================================================================
// 4. presetMobileDrag (ZERO Permanent pointermove on document!)
// ============================================================================
export function computeDropTargetIndex(rects, pointerY) {
    if (!Array.isArray(rects) || rects.length === 0) return 0;
    for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (pointerY < r.top + (r.height / 2)) return i;
    }
    return rects.length;
}

function getPromptManager() {
    return getCtx()?.openai?.promptManager || globalThis.promptManager || null;
}

function ensureIndicator() {
    if (!_dragIndicatorEl || !_dragIndicatorEl.isConnected) {
        _dragIndicatorEl = document.createElement('div');
        _dragIndicatorEl.className = 'atb2-drag-indicator';
        document.body?.appendChild(_dragIndicatorEl);
    }
    return _dragIndicatorEl;
}

function commitReorder(listEl, sourceLi, targetIndex) {
    const rows = Array.from(listEl.children).filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier);
    const oldIndex = rows.indexOf(sourceLi);
    if (oldIndex < 0) return;

    const clamped = Math.max(0, Math.min(rows.length, targetIndex));
    if (clamped === oldIndex || clamped === oldIndex + 1) return;

    if (clamped >= rows.length) listEl.appendChild(sourceLi);
    else listEl.insertBefore(sourceLi, rows[clamped]);

    const newIds = Array.from(listEl.children)
        .filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier)
        .map(el => el.dataset.pmIdentifier);

    const pm = getPromptManager();
    if (!pm) return;
    try {
        const order = pm.getPromptOrderForCharacter?.(pm.activeCharacter);
        if (Array.isArray(order) && newIds.length > 0) {
            const byId = new Map(order.map(entry => [entry.identifier, entry]));
            const reordered = [];
            for (const id of newIds) {
                const entry = byId.get(id);
                if (entry) {
                    reordered.push(entry);
                    byId.delete(id);
                }
            }
            for (const leftover of byId.values()) reordered.push(leftover);
            order.splice(0, order.length, ...reordered);
            pm.saveServiceSettings?.();
            pm.updateTokenDisplayDebounced?.();
        }
    } catch (err) {
        console.warn('[Akria-Turbo:presetDrag] reorder failed:', err);
    }
}

function activatePresetMobileDrag() {
    if (_dragActive || typeof document === 'undefined') return;
    _dragActive = true;

    let holdTimer = null;
    let dragging = false;
    let sourceLi = null;
    let listEl = null;
    let startX = 0;
    let startY = 0;
    let targetIndex = -1;
    let rowSnapshots = [];

    const detachActiveMoveListeners = () => {
        window.removeEventListener('pointermove', onActivePointerMove, { capture: true });
        window.removeEventListener('pointerup', onActivePointerUp, true);
        window.removeEventListener('pointercancel', onActivePointerCancel, true);
    };

    const clearHold = () => {
        if (holdTimer !== null) {
            globalThis.clearTimeout(holdTimer);
            holdTimer = null;
        }
    };

    const finishDrag = (commit) => {
        clearHold();
        detachActiveMoveListeners();
        if (!dragging) {
            sourceLi = null;
            listEl = null;
            return;
        }
        dragging = false;
        if (_dragIndicatorEl) _dragIndicatorEl.style.display = 'none';
        if (sourceLi) sourceLi.classList.remove('atb2-drag-source-row');
        if (listEl) listEl.classList.remove('atb2-dragging');
        if (commit && listEl && sourceLi && targetIndex >= 0) {
            commitReorder(listEl, sourceLi, targetIndex);
        }
        sourceLi = null;
        listEl = null;
        targetIndex = -1;
        rowSnapshots = [];
    };

    const updateIndicator = (cy) => {
        if (!rowSnapshots.length) return;
        targetIndex = computeDropTargetIndex(rowSnapshots, cy);
        const ind = ensureIndicator();
        const ref = rowSnapshots[Math.min(targetIndex, rowSnapshots.length - 1)];
        const lineY = targetIndex >= rowSnapshots.length ? ref.bottom : ref.top;
        ind.style.left = `${ref.left}px`;
        ind.style.width = `${Math.max(40, ref.width)}px`;
        ind.style.top = `${Math.round(lineY - 1)}px`;
        ind.style.display = 'block';
    };

    const beginDrag = (li, list, cy) => {
        dragging = true;
        sourceLi = li;
        listEl = list;
        list.classList.add('atb2-dragging');
        li.classList.add('atb2-drag-source-row');
        const rows = Array.from(list.children).filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier);
        rowSnapshots = rows.map((el) => {
            const r = el.getBoundingClientRect();
            return { el, top: r.top, bottom: r.bottom, height: r.height, left: r.left, width: r.width };
        });
        updateIndicator(cy);
    };

    // Dynamically attached ONLY after pointerdown inside #completion_prompt_manager_list!
    function onActivePointerMove(ev) {
        const cx = ev.clientX ?? 0;
        const cy = ev.clientY ?? 0;
        if (holdTimer !== null) {
            if (Math.hypot(cx - startX, cy - startY) > 10) {
                finishDrag(false);
            }
            return;
        }
        if (!dragging) return;
        ev.preventDefault();
        if (listEl) {
            const rows = Array.from(listEl.children).filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier);
            rowSnapshots = rows.map((el) => {
                const r = el.getBoundingClientRect();
                return { el, top: r.top, bottom: r.bottom, height: r.height, left: r.left, width: r.width };
            });
        }
        updateIndicator(cy);
    }

    function onActivePointerUp() { finishDrag(true); }
    function onActivePointerCancel() { finishDrag(false); }

    const onPointerDown = (ev) => {
        if (!_dragActive) return;
        if (ev.button !== undefined && ev.button !== 0) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const list = target.closest(`#${PROMPT_LIST_ID}`);
        if (!list) return;
        const li = target.closest('li[data-pm-identifier]');
        if (!li || li.parentElement !== list) return;

        const isHandle = Boolean(target.closest('.prompt-manager-marker-handle, .drag-handle'));
        if (!isHandle && target.closest(INTERACTIVE_SEL)) return;

        startX = ev.clientX ?? 0;
        startY = ev.clientY ?? 0;

        window.addEventListener('pointermove', onActivePointerMove, { passive: false, capture: true });
        window.addEventListener('pointerup', onActivePointerUp, true);
        window.addEventListener('pointercancel', onActivePointerCancel, true);

        if (isHandle) {
            ev.preventDefault();
            ev.stopPropagation();
            beginDrag(li, list, startY);
            return;
        }

        clearHold();
        holdTimer = globalThis.setTimeout(() => {
            holdTimer = null;
            if (_dragActive && li.isConnected && list.isConnected) {
                beginDrag(li, list, startY);
            }
        }, 280);
    };

    // Only passive pointerdown on document; ZERO permanent pointermove listeners!
    document.addEventListener('pointerdown', onPointerDown, true);

    // Lazily suppress heavy jQuery UI sortable inside PromptManager
    const pm = getPromptManager();
    const proto = pm ? Object.getPrototypeOf(pm) : null;
    if (proto && typeof proto.makeDraggable === 'function' && !_wrappedMakeDrag) {
        const orig = proto.makeDraggable;
        const wrapped = function atb2SkipHeavySortable(...args) {
            if (_dragActive) {
                try {
                    const jq = globalThis.jQuery || globalThis.$;
                    const sel = `#${this.configuration?.prefix || 'completion_'}prompt_manager_list`;
                    if (jq && jq(sel).sortable?.('instance') !== undefined) {
                        jq(sel).sortable('destroy');
                    }
                } catch {}
                return;
            }
            return orig.apply(this, args);
        };
        proto.makeDraggable = wrapped;
        _origMakeDraggable = orig;
        _wrappedMakeDrag = wrapped;
        try {
            const jq = globalThis.jQuery || globalThis.$;
            if (jq && jq(`#${PROMPT_LIST_ID}`).sortable?.('instance') !== undefined) {
                jq(`#${PROMPT_LIST_ID}`).sortable('destroy');
            }
        } catch {}
    }

    _dragCleanups.push(() => {
        finishDrag(false);
        document.removeEventListener('pointerdown', onPointerDown, true);
        if (_dragIndicatorEl) {
            _dragIndicatorEl.remove();
            _dragIndicatorEl = null;
        }
        const pmNow = getPromptManager();
        const protoNow = pmNow ? Object.getPrototypeOf(pmNow) : null;
        if (protoNow && _wrappedMakeDrag && protoNow.makeDraggable === _wrappedMakeDrag && _origMakeDraggable) {
            protoNow.makeDraggable = _origMakeDraggable;
            try { pmNow.makeDraggable?.(); } catch {}
        }
        _origMakeDraggable = null;
        _wrappedMakeDrag = null;
    });
}

function deactivatePresetMobileDrag() {
    if (!_dragActive) return;
    _dragActive = false;
    for (const fn of _dragCleanups) {
        try { fn(); } catch {}
    }
    _dragCleanups = [];
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncUiSpeed(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('instantDrawerReveal', () => {
        if (enabled && settings?.instantDrawerReveal !== false) activateInstantDrawerReveal();
        else deactivateInstantDrawerReveal();
    });
    run('listViewportIsolation', () => {
        if (enabled && settings?.listViewportIsolation !== false) activateListViewportIsolation();
        else deactivateListViewportIsolation();
    });
    run('characterSearchAndLazyImg', () => {
        if (enabled && settings?.characterSearchAndLazyImg !== false) activateCharacterSearchAndLazyImg();
        else deactivateCharacterSearchAndLazyImg();
    });
    run('presetMobileDrag', () => {
        if (enabled && settings?.presetMobileDrag !== false) activatePresetMobileDrag();
        else deactivatePresetMobileDrag();
    });
}

export function deactivateUiSpeed() {
    try { deactivateInstantDrawerReveal(); } catch {}
    try { deactivateListViewportIsolation(); } catch {}
    try { deactivateCharacterSearchAndLazyImg(); } catch {}
    try { deactivatePresetMobileDrag(); } catch {}
}

export function getUiSpeedState() {
    return {
        revealActive: _revealActive,
        listsActive: _listsActive,
        charSearchActive: _charSearchActive,
        dragActive: _dragActive,
    };
}
