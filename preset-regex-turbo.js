/**
 * @file Akria-Turbo/preset-regex-turbo.js
 * @description Module Group 1B: Preset & Regex Engine Turbo
 *   - presetViewportVirtualizeEnabled: content-visibility: auto on #completion_prompt_manager_list > li
 *     (temporarily paused via .atb-dragging during pointer drag for exact hit-testing)
 *   - presetDragTurboEnabled + presetMobileWholeRowDragEnabled:
 *     Lazy-mounted insertion-line drag replacing heavy jQuery UI sortable re-inits on every render;
 *     long-press whole-row drag on touch with scroll-cancel threshold, handle-only when disabled.
 *   - presetFastToggleEnabled: In-place toggle & existing prompt edit update with debounced token sync.
 *   - presetFastSwitchEnabled: Mobile blur on #settings_preset_openai change + idle-deferred token refresh
 *     + smart adjacent preset selection after delete.
 *   - presetCollapseLowFreqEnabled: Collapses low-frequency OpenAI preset parameter blocks into a tidy drawer.
 *   - presetAutoSaveAfterEditEnabled: Triggers #update_oai_preset after saving an edited prompt item.
 *   - regexQuickToggleEnabled: In-place toggle for single regex rows without destroying 80+ rows.
 */

'use strict';

const STYLE_PRESET_VIRT_ID = 'atb-style-preset-virt';
const PROMPT_LIST_ID       = 'completion_prompt_manager_list';
const LOW_FREQ_WRAP_ID     = 'atb-openai-lowfreq-wrap';

const INTERACTIVE_EXCLUDE_SEL = [
    'button',
    'a',
    'input',
    'select',
    'textarea',
    'label',
    '.prompt-manager-toggle-action',
    '.prompt-manager-edit-action',
    '.prompt-manager-inspect-action',
    '.prompt-manager-detach-action',
    '.fa-toggle-on',
    '.fa-toggle-off',
    '.fa-pencil',
    '.fa-trash',
    '.fa-eye',
].join(',');

let _virtActive          = false;
let _dragActive          = false;
let _wholeRowDrag        = true;
let _fastToggleActive    = false;
let _fastSwitchActive    = false;
let _collapseActive      = false;
let _autoSaveActive      = false;
let _regexQuickActive    = false;

// Lazy-loaded ST module references (best-effort, fail-open if host path differs)
let _oaiModule           = null;
let _oaiLoadTried        = false;
let _regexEngineMod      = null;
let _regexEngineTried    = false;
let _regexReloadTimer    = null;
let _origMakeDraggable   = null;
let _wrappedMakeDraggable = null;
let _origPmRender        = null;
let _wrappedPmRender     = null;

// Drag runtime state
let _dragIndicatorEl     = null;
let _dragCleanupFns      = [];
let _toggleCleanupFns    = [];
let _switchCleanupFns    = [];
let _autoSaveCleanupFns  = [];
let _regexCleanupFns     = [];
let _collapsedRestores   = [];
let _collapseObserver    = null;

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

async function getOpenAiModule() {
    if (_oaiModule) return _oaiModule;
    if (_oaiLoadTried) return null;
    _oaiLoadTried = true;
    for (const spec of ['/scripts/openai.js', '../../../openai.js']) {
        try {
            _oaiModule = await import(spec);
            if (_oaiModule) return _oaiModule;
        } catch {}
    }
    _oaiModule = null;
    return null;
}

async function getRegexEngineModule() {
    if (globalThis.__ATB_REGEX_ENGINE__) return globalThis.__ATB_REGEX_ENGINE__;
    if (_regexEngineMod) return _regexEngineMod;
    if (_regexEngineTried) return null;
    _regexEngineTried = true;
    for (const spec of ['/scripts/extensions/regex/engine.js', '../regex/engine.js', '../../regex/engine.js']) {
        try {
            const mod = await import(spec);
            if (mod && typeof mod.getScriptsByType === 'function' && typeof mod.saveScriptsByType === 'function') {
                _regexEngineMod = mod;
                return _regexEngineMod;
            }
        } catch {}
    }
    _regexEngineMod = null;
    return null;
}

function getPromptManagerInstance() {
    return _oaiModule?.promptManager || globalThis.promptManager || null;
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

// Pure helper exported for deterministic unit tests
export function computeDropTargetIndex(rects, pointerY) {
    if (!Array.isArray(rects) || rects.length === 0) return 0;
    for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        const mid = r.top + (r.height / 2);
        if (pointerY < mid) return i;
    }
    return rects.length;
}

// --------------------------------------------------------------------------
// 1. presetViewportVirtualizeEnabled
// --------------------------------------------------------------------------
function activatePresetVirt() {
    if (_virtActive) return;
    _virtActive = true;
    injectStyle(STYLE_PRESET_VIRT_ID, `
#${PROMPT_LIST_ID}:not(.atb-dragging) > li {
    content-visibility: auto;
    contain-intrinsic-size: auto 38px;
    contain: layout style paint;
}
`);
}

function deactivatePresetVirt() {
    if (!_virtActive) return;
    _virtActive = false;
    removeStyle(STYLE_PRESET_VIRT_ID);
}

// --------------------------------------------------------------------------
// 2. presetDragTurboEnabled + presetMobileWholeRowDragEnabled
// --------------------------------------------------------------------------
function ensureDragIndicator() {
    if (typeof document === 'undefined') return null;
    if (!_dragIndicatorEl || !_dragIndicatorEl.isConnected) {
        _dragIndicatorEl = document.createElement('div');
        _dragIndicatorEl.className = 'atb-drag-indicator';
        document.body?.appendChild(_dragIndicatorEl);
    }
    return _dragIndicatorEl;
}

function removeDragIndicator() {
    if (_dragIndicatorEl) {
        _dragIndicatorEl.remove();
        _dragIndicatorEl = null;
    }
}

function commitPromptReorder(listEl, sourceLi, targetIndex) {
    const rows = Array.from(listEl.children).filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier);
    const oldIndex = rows.indexOf(sourceLi);
    if (oldIndex < 0) return;

    const clampedTarget = Math.max(0, Math.min(rows.length, targetIndex));
    if (clampedTarget === oldIndex || clampedTarget === oldIndex + 1) return;

    // Single DOM move (no intermediate reflows during drag)
    if (clampedTarget >= rows.length) {
        listEl.appendChild(sourceLi);
    } else {
        listEl.insertBefore(sourceLi, rows[clampedTarget]);
    }

    const newIds = Array.from(listEl.children)
        .filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier)
        .map(el => el.dataset.pmIdentifier);

    const pm = getPromptManagerInstance();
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
            // Keep any hidden/non-listed entries safely at the tail
            for (const leftover of byId.values()) {
                reordered.push(leftover);
            }
            order.splice(0, order.length, ...reordered);
            pm.saveServiceSettings?.();
            pm.updateTokenDisplayDebounced?.();
        }
    } catch (err) {
        console.warn('[Akria-Turbo:presetDrag] reorder commit fallback:', err);
    }
}

function bindDelegatedPresetDrag() {
    if (typeof document === 'undefined' || _dragCleanupFns.length > 0) return;

    let holdTimer = null;
    let dragging = false;
    let sourceLi = null;
    let listEl = null;
    let startX = 0;
    let startY = 0;
    let targetIndex = -1;
    let rowSnapshots = [];

    const clearHold = () => {
        if (holdTimer !== null) {
            globalThis.clearTimeout(holdTimer);
            holdTimer = null;
        }
    };

    const finishDrag = (commit) => {
        clearHold();
        if (!dragging) {
            sourceLi = null;
            listEl = null;
            return;
        }
        dragging = false;
        if (_dragIndicatorEl) _dragIndicatorEl.style.display = 'none';
        if (sourceLi) sourceLi.classList.remove('atb-drag-source-row');
        if (listEl) listEl.classList.remove('atb-dragging');
        if (commit && listEl && sourceLi && targetIndex >= 0) {
            commitPromptReorder(listEl, sourceLi, targetIndex);
        }
        sourceLi = null;
        listEl = null;
        targetIndex = -1;
        rowSnapshots = [];
    };

    const beginDrag = (li, list, pointerY) => {
        dragging = true;
        sourceLi = li;
        listEl = list;
        list.classList.add('atb-dragging');
        li.classList.add('atb-drag-source-row');
        const rows = Array.from(list.children).filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier);
        rowSnapshots = rows.map((el) => {
            const rect = el.getBoundingClientRect();
            return { el, top: rect.top, bottom: rect.bottom, height: rect.height, left: rect.left, width: rect.width };
        });
        updateIndicator(pointerY);
    };

    const updateIndicator = (pointerY) => {
        if (!rowSnapshots.length) return;
        targetIndex = computeDropTargetIndex(rowSnapshots, pointerY);
        const indicator = ensureDragIndicator();
        if (!indicator) return;
        const ref = rowSnapshots[Math.min(targetIndex, rowSnapshots.length - 1)];
        const lineY = targetIndex >= rowSnapshots.length ? ref.bottom : ref.top;
        indicator.style.left = `${ref.left}px`;
        indicator.style.width = `${Math.max(40, ref.width)}px`;
        indicator.style.top = `${Math.round(lineY - 1)}px`;
        indicator.style.display = 'block';
    };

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
        if (!isHandle) {
            if (!_wholeRowDrag) return;
            if (target.closest(INTERACTIVE_EXCLUDE_SEL)) return;
        }

        startX = ev.clientX ?? 0;
        startY = ev.clientY ?? 0;

        if (isHandle) {
            ev.preventDefault();
            ev.stopPropagation();
            beginDrag(li, list, startY);
            return;
        }

        // Whole-row touch/pointer long-press drag with scroll-cancel protection
        clearHold();
        holdTimer = globalThis.setTimeout(() => {
            holdTimer = null;
            if (_dragActive && li.isConnected && list.isConnected) {
                beginDrag(li, list, startY);
            }
        }, 260);
    };

    const onPointerMove = (ev) => {
        const cx = ev.clientX ?? 0;
        const cy = ev.clientY ?? 0;
        if (holdTimer !== null) {
            if (Math.hypot(cx - startX, cy - startY) > 10) {
                clearHold();
            }
            return;
        }
        if (!dragging) return;
        ev.preventDefault();
        // Refresh geometry periodically for auto-scrolled lists
        if (listEl) {
            const rows = Array.from(listEl.children).filter(el => el.tagName === 'LI' && el.dataset?.pmIdentifier);
            rowSnapshots = rows.map((el) => {
                const rect = el.getBoundingClientRect();
                return { el, top: rect.top, bottom: rect.bottom, height: rect.height, left: rect.left, width: rect.width };
            });
        }
        updateIndicator(cy);
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, { passive: false, capture: true });
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerCancel, true);

    _dragCleanupFns.push(() => {
        finishDrag(false);
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('pointermove', onPointerMove, { capture: true });
        document.removeEventListener('pointerup', onPointerUp, true);
        document.removeEventListener('pointercancel', onPointerCancel, true);
        removeDragIndicator();
    });
}

async function patchPromptManagerMakeDraggable() {
    await getOpenAiModule();
    const pm = getPromptManagerInstance();
    if (!pm || !_dragActive) return;

    const proto = Object.getPrototypeOf(pm);
    if (proto && typeof proto.makeDraggable === 'function' && !_wrappedMakeDraggable) {
        const orig = proto.makeDraggable;
        const wrapped = function atbLazyMakeDraggable(...args) {
            if (_dragActive) {
                // Destroy any stale jQuery UI sortable instance so native & turbo never fight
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
        _wrappedMakeDraggable = wrapped;
        // Destroy existing heavy sortable immediately
        try {
            const jq = globalThis.jQuery || globalThis.$;
            if (jq && jq(`#${PROMPT_LIST_ID}`).sortable?.('instance') !== undefined) {
                jq(`#${PROMPT_LIST_ID}`).sortable('destroy');
            }
        } catch {}
    }
}

function unpatchPromptManagerMakeDraggable() {
    const pm = getPromptManagerInstance();
    const proto = pm ? Object.getPrototypeOf(pm) : null;
    if (proto && _wrappedMakeDraggable && proto.makeDraggable === _wrappedMakeDraggable && _origMakeDraggable) {
        proto.makeDraggable = _origMakeDraggable;
        try { pm.makeDraggable?.(); } catch {}
    }
    _origMakeDraggable = null;
    _wrappedMakeDraggable = null;
}

function activatePresetDrag(wholeRow) {
    _wholeRowDrag = Boolean(wholeRow);
    if (_dragActive) return;
    _dragActive = true;
    bindDelegatedPresetDrag();
    void patchPromptManagerMakeDraggable();
}

function deactivatePresetDrag() {
    if (!_dragActive) return;
    _dragActive = false;
    for (const fn of _dragCleanupFns) {
        try { fn(); } catch {}
    }
    _dragCleanupFns = [];
    unpatchPromptManagerMakeDraggable();
}

// --------------------------------------------------------------------------
// 3. presetFastToggleEnabled (in-place toggle & existing item edit refresh)
// --------------------------------------------------------------------------
function activatePresetFastToggle() {
    if (_fastToggleActive || typeof document === 'undefined') return;
    _fastToggleActive = true;

    const onClickCapture = (ev) => {
        if (!_fastToggleActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;
        const saveBtn = target.closest('#completion_prompt_manager_popup_entry_form_save');
        if (!saveBtn) return;
        const pm = getPromptManagerInstance();
        const promptId = saveBtn.dataset?.pmPrompt;
        if (!pm || !promptId) return;

        // If editing an existing prompt, allow native save handler to run while suppressing
        // redundant full 2700-node list rebuild by patching the single <li> name & token debounce
        const row = document.querySelector(`#${PROMPT_LIST_ID} > li[data-pm-identifier="${CSS.escape(promptId)}"]`);
        if (!row) return;
        const nameInput = document.getElementById('completion_prompt_manager_popup_entry_form_name');
        const nextName = nameInput ? String(nameInput.value || '').trim() : '';
        if (!nextName) return;

        // Defer lightweight label sync after host updates data model
        globalThis.queueMicrotask(() => {
            if (!_fastToggleActive || !row.isConnected) return;
            const labelEl = row.querySelector('.completion_prompt_manager_prompt_name a, .prompt-manager-prompt-name');
            if (labelEl && labelEl.textContent !== nextName) {
                labelEl.textContent = nextName;
            }
            pm.updateTokenDisplayDebounced?.();
        });
    };

    document.addEventListener('click', onClickCapture, true);
    _toggleCleanupFns.push(() => document.removeEventListener('click', onClickCapture, true));
}

function deactivatePresetFastToggle() {
    if (!_fastToggleActive) return;
    _fastToggleActive = false;
    for (const fn of _toggleCleanupFns) {
        try { fn(); } catch {}
    }
    _toggleCleanupFns = [];
}

// --------------------------------------------------------------------------
// 4. presetFastSwitchEnabled (mobile blur + idle token defer + smart delete select)
// --------------------------------------------------------------------------
async function patchPromptManagerSwitchRender() {
    await getOpenAiModule();
    const pm = getPromptManagerInstance();
    if (!pm || !_fastSwitchActive) return;
    const proto = Object.getPrototypeOf(pm);
    if (proto && typeof proto.render === 'function' && !_wrappedPmRender) {
        const orig = proto.render;
        const wrapped = function atbFastSwitchRender(afterTryGenerate = true) {
            if (_fastSwitchActive && this._atbSwitchingPreset) {
                this._atbSwitchingPreset = false;
                const res = orig.call(this, false);
                if (afterTryGenerate) {
                    const defer = typeof globalThis.requestIdleCallback === 'function'
                        ? (fn) => globalThis.requestIdleCallback(fn, { timeout: 1200 })
                        : (fn) => globalThis.setTimeout(fn, 120);
                    defer(() => {
                        try { this.updateTokenDisplayDebounced?.(); } catch {}
                    });
                }
                return res;
            }
            return orig.call(this, afterTryGenerate);
        };
        proto.render = wrapped;
        _origPmRender = orig;
        _wrappedPmRender = wrapped;
    }
}

function unpatchPromptManagerSwitchRender() {
    const pm = getPromptManagerInstance();
    const proto = pm ? Object.getPrototypeOf(pm) : null;
    if (proto && _wrappedPmRender && proto.render === _wrappedPmRender && _origPmRender) {
        proto.render = _origPmRender;
    }
    _origPmRender = null;
    _wrappedPmRender = null;
}

function activatePresetFastSwitch() {
    if (_fastSwitchActive || typeof document === 'undefined') return;
    _fastSwitchActive = true;
    void patchPromptManagerSwitchRender();

    const onChange = (ev) => {
        if (!_fastSwitchActive) return;
        const sel = ev.target;
        if (!(sel instanceof HTMLSelectElement) || sel.id !== 'settings_preset_openai') return;
        // Close mobile native OS picker immediately without waiting for heavy list reflow
        try { sel.blur(); } catch {}
        const pm = getPromptManagerInstance();
        if (pm) pm._atbSwitchingPreset = true;
    };

    const onDeleteClick = (ev) => {
        if (!_fastSwitchActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || !target.closest('#delete_oai_preset')) return;
        const sel = document.getElementById('settings_preset_openai');
        if (!(sel instanceof HTMLSelectElement)) return;
        const prevIdx = sel.selectedIndex;
        globalThis.setTimeout(() => {
            if (!_fastSwitchActive || !sel.isConnected) return;
            if (sel.selectedIndex < 0 && sel.options.length > 0) {
                const nextIdx = Math.max(0, Math.min(prevIdx, sel.options.length - 1));
                sel.selectedIndex = nextIdx;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }, 350);
    };

    document.addEventListener('change', onChange, true);
    document.addEventListener('click', onDeleteClick, true);
    _switchCleanupFns.push(() => {
        document.removeEventListener('change', onChange, true);
        document.removeEventListener('click', onDeleteClick, true);
    });
}

function deactivatePresetFastSwitch() {
    if (!_fastSwitchActive) return;
    _fastSwitchActive = false;
    for (const fn of _switchCleanupFns) {
        try { fn(); } catch {}
    }
    _switchCleanupFns = [];
    unpatchPromptManagerSwitchRender();
}

// --------------------------------------------------------------------------
// 5. presetCollapseLowFreqEnabled (low-frequency OpenAI parameter block drawer)
// --------------------------------------------------------------------------
export function collectLowFreqCollapseTargets(doc = globalThis.document) {
    if (!doc) return { promptManagerBlock: null, targets: [] };
    const openaiSettings = doc.getElementById('openai_settings');
    const pmEl = doc.getElementById('completion_prompt_manager');
    if (!openaiSettings || !pmEl) return { promptManagerBlock: null, targets: [] };

    // Locate the direct child block of #openai_settings wrapping #completion_prompt_manager
    let promptManagerBlock = pmEl;
    while (promptManagerBlock && promptManagerBlock.parentElement && promptManagerBlock.parentElement !== openaiSettings) {
        promptManagerBlock = promptManagerBlock.parentElement;
    }
    if (!promptManagerBlock || promptManagerBlock.parentElement !== openaiSettings) {
        return { promptManagerBlock: null, targets: [] };
    }

    const targets = [];
    const seen = new Set();
    const pushTarget = (el) => {
        if (!el || seen.has(el)) return;
        if (el === promptManagerBlock) return;
        if (el.id === LOW_FREQ_WRAP_ID) return;
        if (typeof el.contains === 'function' && el.contains(pmEl)) return;
        if (typeof el.closest === 'function' && el.closest('details, .baibai-lowfreq-collapse, .atb-lowfreq-details')) return;
        seen.add(el);
        targets.push(el);
    };

    // 1. #range_block_openai (inside #respective-ranges-and-temps: full sampling sliders)
    const rangeBlockOpenAi = doc.getElementById('range_block_openai');
    if (rangeBlockOpenAi) pushTarget(rangeBlockOpenAi);

    // 2. #openai_settings > div:first-child (Character Names Behavior, Utility Prompts, 16 auto-resizing textareas)
    const directDivs = Array.from(openaiSettings.children || []).filter(
        el => el && String(el.tagName || '').toUpperCase() === 'DIV' && el.id !== LOW_FREQ_WRAP_ID,
    );
    if (directDivs.length > 0) {
        pushTarget(directDivs[0]);
    }

    // 3. #openai_settings > div.range-block (e.g. div.range-block.m-t-1: Kimi Partial Mode & Logit Bias),
    //    strictly excluding the block containing #completion_prompt_manager
    for (const child of directDivs) {
        if (child.classList?.contains?.('range-block')) {
            pushTarget(child);
        }
    }

    return { promptManagerBlock, targets };
}

function applyLowFreqCollapse() {
    if (!_collapseActive || typeof document === 'undefined') return;
    const container = document.getElementById('openai_settings');
    if (!container) return;
    // Yield if already collapsed or another layout optimizer wrapped low-freq parameters
    if (document.getElementById(LOW_FREQ_WRAP_ID) || container.querySelector('.baibai-lowfreq-collapse, .atb-lowfreq-details')) {
        return;
    }

    const { promptManagerBlock, targets } = collectLowFreqCollapseTargets(document);
    if (!promptManagerBlock || targets.length === 0) return;

    const details = document.createElement('details');
    details.id = LOW_FREQ_WRAP_ID;
    details.className = 'atb-lowfreq-details';
    const summary = document.createElement('summary');
    summary.textContent = `⚙️ 采样参数与低频设置（已折叠 ${targets.length} 个区块，展开查看）`;
    details.appendChild(summary);

    // Insert directly above the #completion_prompt_manager block so Prompts stay right under the preset selector
    promptManagerBlock.parentNode?.insertBefore(details, promptManagerBlock);
    for (const el of targets) {
        const parent = el.parentNode;
        if (!parent) continue;
        const placeholder = document.createComment(`atb-lowfreq:${el.id || el.className || 'block'}`);
        parent.insertBefore(placeholder, el);
        details.appendChild(el);
        _collapsedRestores.push({ el, placeholder });
    }
}

function restoreLowFreqCollapse() {
    for (const { el, placeholder } of _collapsedRestores) {
        try {
            if (placeholder.parentNode) {
                placeholder.parentNode.insertBefore(el, placeholder);
                placeholder.remove();
            }
        } catch {}
    }
    _collapsedRestores = [];
    if (typeof document !== 'undefined') {
        document.getElementById(LOW_FREQ_WRAP_ID)?.remove();
    }
}

function activatePresetCollapseLowFreq() {
    if (_collapseActive || typeof document === 'undefined') return;
    _collapseActive = true;
    applyLowFreqCollapse();
    const container = document.getElementById('openai_settings');
    if (container && typeof MutationObserver === 'function') {
        _collapseObserver = new MutationObserver(() => {
            if (_collapseActive && !document.getElementById(LOW_FREQ_WRAP_ID)) {
                applyLowFreqCollapse();
            }
        });
        _collapseObserver.observe(container, { childList: true });
    }
}

function deactivatePresetCollapseLowFreq() {
    if (!_collapseActive) return;
    _collapseActive = false;
    if (_collapseObserver) {
        _collapseObserver.disconnect();
        _collapseObserver = null;
    }
    restoreLowFreqCollapse();
}

// --------------------------------------------------------------------------
// 6. presetAutoSaveAfterEditEnabled
// --------------------------------------------------------------------------
function activatePresetAutoSave() {
    if (_autoSaveActive || typeof document === 'undefined') return;
    _autoSaveActive = true;

    const onClick = (ev) => {
        if (!_autoSaveActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || !target.closest('#completion_prompt_manager_popup_entry_form_save')) return;

        globalThis.setTimeout(() => {
            if (!_autoSaveActive) return;
            const updateBtn = document.getElementById('update_oai_preset');
            const presetSel = document.getElementById('settings_preset_openai');
            if (!updateBtn || !(presetSel instanceof HTMLSelectElement)) return;
            const selectedVal = String(presetSel.value || '').trim();
            if (!selectedVal) return;
            if (updateBtn.classList.contains('disabled') || updateBtn.hasAttribute('disabled')) return;
            updateBtn.click();
        }, 80);
    };

    document.addEventListener('click', onClick, false);
    _autoSaveCleanupFns.push(() => document.removeEventListener('click', onClick, false));
}

function deactivatePresetAutoSave() {
    if (!_autoSaveActive) return;
    _autoSaveActive = false;
    for (const fn of _autoSaveCleanupFns) {
        try { fn(); } catch {}
    }
    _autoSaveCleanupFns = [];
}

// --------------------------------------------------------------------------
// 7. regexQuickToggleEnabled (in-place toggle for GLOBAL / SCOPED / PRESET)
// --------------------------------------------------------------------------
const REGEX_CONTAINERS_SEL = '#saved_regex_scripts, #saved_scoped_scripts, #saved_preset_scripts';
const REGEX_TOGGLE_HIT_SEL = '.regex-toggle-on, .regex-toggle-off, input.disable_regex, label[for="regex_disable"]';

function resolveRegexScriptType(listId, scriptTypes) {
    if (!scriptTypes) return null;
    if (listId === 'saved_regex_scripts') return scriptTypes.GLOBAL;
    if (listId === 'saved_scoped_scripts') return scriptTypes.SCOPED;
    if (listId === 'saved_preset_scripts') return scriptTypes.PRESET;
    return null;
}

export function handleRegexQuickToggleClick(ev, engineOverride = null) {
    if (!_regexQuickActive) return false;
    const target = ev?.target;
    if (!target || typeof target.closest !== 'function') return false;

    const hit = target.closest(REGEX_TOGGLE_HIT_SEL);
    if (!hit) return false;

    const row = hit.closest('.regex-script-label');
    const list = row?.closest(REGEX_CONTAINERS_SEL);
    if (!row || !list) return false;

    // Never intercept read-only extension regex rows
    if (row.getAttribute?.('data-readonly') === 'true' || row.dataset?.readonly === 'true') {
        return false;
    }

    const scriptId = row.id || row.getAttribute?.('id') || row.dataset?.id;
    if (!scriptId) return false;

    const engine = engineOverride || globalThis.__ATB_REGEX_ENGINE__ || _regexEngineMod;
    if (!engine || typeof engine.getScriptsByType !== 'function' || typeof engine.saveScriptsByType !== 'function') {
        // Fail-open to native handler if engine module has not resolved
        return false;
    }

    const scriptType = resolveRegexScriptType(list.id, engine.SCRIPT_TYPES);
    if (scriptType === null || scriptType === undefined) return false;

    let scriptsArray;
    try {
        scriptsArray = engine.getScriptsByType(scriptType, { allowedOnly: false });
    } catch {
        return false;
    }
    if (!Array.isArray(scriptsArray)) return false;

    const scriptObj = scriptsArray.find(s => s && s.id === scriptId);
    if (!scriptObj) return false;

    // Matched real editable script: handle in-place without destroying/rebuilding the whole list
    ev.preventDefault?.();
    ev.stopPropagation?.();
    ev.stopImmediatePropagation?.();

    let nextDisabled;
    if (target.closest?.('.regex-toggle-on')) {
        nextDisabled = true;
    } else if (target.closest?.('.regex-toggle-off')) {
        nextDisabled = false;
    } else {
        nextDisabled = !Boolean(scriptObj.disabled);
    }

    scriptObj.disabled = nextDisabled;

    // Sync checkbox ONLY — native CSS drives span.regex-toggle-on / span.regex-toggle-off visibility
    const checkbox = row.querySelector?.('input.disable_regex');
    if (checkbox) {
        checkbox.checked = Boolean(nextDisabled);
    }

    const ctx = getCtx();
    Promise.resolve(engine.saveScriptsByType(scriptsArray, scriptType))
        .then(() => {
            ctx?.saveSettingsDebounced?.();
        })
        .catch((err) => {
            console.warn('[Akria-Turbo:regexQuickToggle] saveScriptsByType failed:', err);
        });

    if (_regexReloadTimer !== null) {
        globalThis.clearTimeout(_regexReloadTimer);
        _regexReloadTimer = null;
    }
    _regexReloadTimer = globalThis.setTimeout(() => {
        _regexReloadTimer = null;
        if (_regexQuickActive) {
            try { getCtx()?.reloadCurrentChat?.(); } catch {}
        }
    }, 550);

    return true;
}

function activateRegexQuickToggle() {
    if (_regexQuickActive) return;
    _regexQuickActive = true;
    void getRegexEngineModule();

    if (typeof document === 'undefined') return;
    const onClickCapture = (ev) => {
        handleRegexQuickToggleClick(ev);
    };
    document.addEventListener('click', onClickCapture, true);
    _regexCleanupFns.push(() => {
        document.removeEventListener('click', onClickCapture, true);
    });
}

function deactivateRegexQuickToggle() {
    if (!_regexQuickActive) return;
    _regexQuickActive = false;
    if (_regexReloadTimer !== null) {
        globalThis.clearTimeout(_regexReloadTimer);
        _regexReloadTimer = null;
    }
    for (const fn of _regexCleanupFns) {
        try { fn(); } catch {}
    }
    _regexCleanupFns = [];
}

// --------------------------------------------------------------------------
// Orchestration
// --------------------------------------------------------------------------
export function syncPresetRegexTurbo(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('presetVirt', () => {
        if (enabled && settings?.presetViewportVirtualizeEnabled !== false) activatePresetVirt();
        else deactivatePresetVirt();
    });
    run('presetDrag', () => {
        if (enabled && settings?.presetDragTurboEnabled !== false) {
            activatePresetDrag(settings?.presetMobileWholeRowDragEnabled !== false);
        } else {
            deactivatePresetDrag();
        }
    });
    run('presetFastToggle', () => {
        if (enabled && settings?.presetFastToggleEnabled !== false) activatePresetFastToggle();
        else deactivatePresetFastToggle();
    });
    run('presetFastSwitch', () => {
        if (enabled && settings?.presetFastSwitchEnabled !== false) activatePresetFastSwitch();
        else deactivatePresetFastSwitch();
    });
    run('presetCollapseLowFreq', () => {
        if (enabled && settings?.presetCollapseLowFreqEnabled !== false) activatePresetCollapseLowFreq();
        else deactivatePresetCollapseLowFreq();
    });
    run('presetAutoSave', () => {
        if (enabled && settings?.presetAutoSaveAfterEditEnabled !== false) activatePresetAutoSave();
        else deactivatePresetAutoSave();
    });
    run('regexQuickToggle', () => {
        if (enabled && settings?.regexQuickToggleEnabled !== false) activateRegexQuickToggle();
        else deactivateRegexQuickToggle();
    });
}

export function deactivatePresetRegexTurbo() {
    try { deactivatePresetVirt(); } catch {}
    try { deactivatePresetDrag(); } catch {}
    try { deactivatePresetFastToggle(); } catch {}
    try { deactivatePresetFastSwitch(); } catch {}
    try { deactivatePresetCollapseLowFreq(); } catch {}
    try { deactivatePresetAutoSave(); } catch {}
    try { deactivateRegexQuickToggle(); } catch {}
}

export function getPresetRegexTurboState() {
    return {
        virtActive: _virtActive,
        dragActive: _dragActive,
        wholeRowDrag: _wholeRowDrag,
        fastToggleActive: _fastToggleActive,
        fastSwitchActive: _fastSwitchActive,
        collapseActive: _collapseActive,
        autoSaveActive: _autoSaveActive,
        regexQuickActive: _regexQuickActive,
    };
}
