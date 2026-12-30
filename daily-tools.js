/**
 * @file Akria-Turbo/daily-tools.js
 * @description Akria-Turbo v2.0.0 Group 3: High-Value Daily Comfort Tools (Zero Chat Reflow,
 *              Zero Full-Chat Deep Copies, Zero Body Observers):
 *              1. worldInfoSearchReplace — Whole-book Search & Batch Replace toolbar above
 *                 #world_popup_entries_list using ctx.loadWorldInfo / ctx.saveWorldInfo.
 *              2. mobileChatEditComfort — Double-tap bubble quick edit (auto-excluding links,
 *                 buttons & Sigea/VDE interactive nodes) + large bottom Confirm/Cancel buttons
 *                 + edit scroll-jump guard (event-driven, zero streaming MutationObserver).
 *              3. manualAutoRetry — Non-quiet main-chat HTTP 502/503/504/429 auto-retry with
 *                 cancelable floating banner & exponential backoff; automatically yields when
 *                 MLM Story Driver queue (`__LukerReplyQueueBridge`) is active.
 */

'use strict';

const SR_BAR_ID       = 'atb2-wi-sr-bar';
const RETRY_BANNER_ID = 'atb2-retry-banner';
const EDIT_BAR_CLASS  = 'atb2-edit-bottom-bar';

const DBLCLICK_EXCLUDE_SEL = [
    'a', 'button', 'input', 'textarea', 'select', 'label', 'img', 'video', 'audio', 'summary',
    '.mes_buttons', '.extraMesButtons', '.swipe_left', '.swipe_right', '.swipes-counter',
    '.mes_reasoning_header', '.mes_reasoning_details', '.sigea-choice-btn', '.sigea-dock',
    '.vde-action', '.lni-mes-gallery', '.atb2-edit-bottom-bar',
].join(', ');

let _srActive         = false;
let _srCleanups       = [];
let _srFilterOnly     = false;

let _editActive       = false;
let _editCleanups     = [];

let _retryActive      = false;
let _retryMax         = 3;
let _retryCleanups    = [];
let _retryTimer       = null;
let _retryAttempt     = 0;
let _mainGenInFlight  = false;
let _mainGenType      = 'normal';
let _mainGenSawErr    = null;
let _mainGenStopped   = false;
let _origFetch        = null;
let _wrappedFetch     = null;

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

// ============================================================================
// Pure WorldInfo Search & Replace Helpers (exported for unit tests)
// ============================================================================
function escapeRegexLiteral(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildWorldInfoMatcher(query, { caseSensitive = false, useRegex = false } = {}) {
    const q = String(query ?? '');
    if (!q) return { regex: null, error: '' };
    const flags = caseSensitive ? 'g' : 'gi';
    try {
        const pattern = useRegex ? q : escapeRegexLiteral(q);
        return { regex: new RegExp(pattern, flags), error: '' };
    } catch (err) {
        return { regex: null, error: `正则表达式语法错误：${err?.message || err}` };
    }
}

function countMatchesInText(text, regex) {
    const str = String(text ?? '');
    if (!str || !regex) return 0;
    regex.lastIndex = 0;
    let count = 0;
    let m;
    while ((m = regex.exec(str)) !== null) {
        count++;
        if (m[0].length === 0) {
            regex.lastIndex++;
            if (regex.lastIndex > str.length) break;
        }
    }
    return count;
}

export function scanWorldInfoMatches(entriesMapOrList, query, options = {}) {
    const { caseSensitive = false, useRegex = false, includeComment = false } = options;
    const { regex, error } = buildWorldInfoMatcher(query, { caseSensitive, useRegex });
    if (error || !regex) {
        return { matchedEntries: 0, totalMatches: 0, matchedUids: [], error };
    }
    const entries = Array.isArray(entriesMapOrList)
        ? entriesMapOrList
        : Object.values(entriesMapOrList || {});
    const matchedUids = [];
    let totalMatches = 0;
    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const hits = countMatchesInText(entry.content, regex)
            + (includeComment ? countMatchesInText(entry.comment, regex) : 0);
        if (hits > 0) {
            totalMatches += hits;
            matchedUids.push(String(entry.uid ?? ''));
        }
    }
    return { matchedEntries: matchedUids.length, totalMatches, matchedUids, error: '' };
}

export function replaceWorldInfoMatches(entriesMapOrList, query, replacement = '', options = {}) {
    const { caseSensitive = false, useRegex = false, includeComment = false } = options;
    const { regex, error } = buildWorldInfoMatcher(query, { caseSensitive, useRegex });
    if (error || !regex) {
        return { replacedEntries: 0, totalReplacements: 0, updatedUids: [], error };
    }
    const replStr = String(replacement ?? '');
    const entries = Array.isArray(entriesMapOrList)
        ? entriesMapOrList
        : Object.values(entriesMapOrList || {});
    const updatedUids = [];
    let totalReplacements = 0;
    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        let entryHits = 0;
        const contentHits = countMatchesInText(entry.content, regex);
        if (contentHits > 0) {
            regex.lastIndex = 0;
            entry.content = String(entry.content ?? '').replace(regex, () => replStr);
            entryHits += contentHits;
        }
        if (includeComment) {
            const commentHits = countMatchesInText(entry.comment, regex);
            if (commentHits > 0) {
                regex.lastIndex = 0;
                entry.comment = String(entry.comment ?? '').replace(regex, () => replStr);
                entryHits += commentHits;
            }
        }
        if (entryHits > 0) {
            totalReplacements += entryHits;
            updatedUids.push(String(entry.uid ?? ''));
        }
    }
    return { replacedEntries: updatedUids.length, totalReplacements, updatedUids, error: '' };
}

// ============================================================================
// 1. worldInfoSearchReplace (Zero Body Observer — Mounts Lazily on #WorldInfo)
// ============================================================================
function getSelectedWorldName() {
    const sel = document.getElementById('world_editor_select');
    if (!(sel instanceof HTMLSelectElement)) return '';
    const opt = sel.options[sel.selectedIndex];
    if (!opt || opt.value === '') return '';
    return String(opt.textContent || '').trim();
}

function setSrStatus(text, isError = false) {
    const el = document.getElementById('atb2-wi-sr-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? '#fda4af' : '#bae6fd';
}

function clearWiHighlights() {
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return;
    for (const row of list.querySelectorAll('.world_entry')) {
        row.classList.remove('atb2-wi-match', 'atb2-wi-hidden');
    }
}

function applyWiHighlights(uids, filterOnly) {
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return;
    const hitSet = new Set(uids.map(String));
    let firstHit = null;
    for (const row of list.querySelectorAll('.world_entry')) {
        const uid = String(row.getAttribute('uid') ?? '');
        const hit = hitSet.has(uid);
        row.classList.toggle('atb2-wi-match', hit);
        row.classList.toggle('atb2-wi-hidden', Boolean(filterOnly && hitSet.size > 0 && !hit));
        if (hit && !firstHit) firstHit = row;
    }
    if (firstHit?.scrollIntoView) {
        try { firstHit.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
    }
}

function readSrOptions() {
    return {
        query:          String(document.getElementById('atb2-wi-sr-find')?.value || ''),
        replacement:    String(document.getElementById('atb2-wi-sr-replace')?.value || ''),
        caseSensitive:  Boolean(document.getElementById('atb2-wi-sr-case')?.checked),
        useRegex:       Boolean(document.getElementById('atb2-wi-sr-regex')?.checked),
        includeComment: Boolean(document.getElementById('atb2-wi-sr-comment')?.checked),
    };
}

async function handleWiScan() {
    const opts = readSrOptions();
    if (!opts.query) {
        clearWiHighlights();
        setSrStatus('请输入要查找的内容');
        return;
    }
    const bookName = getSelectedWorldName();
    if (!bookName) {
        setSrStatus('请先在上方选择一本世界书', true);
        return;
    }
    const ctx = getCtx();
    const data = typeof ctx?.loadWorldInfo === 'function' ? await ctx.loadWorldInfo(bookName).catch(() => null) : null;
    if (!data?.entries) {
        setSrStatus('未能读取世界书数据', true);
        return;
    }
    const res = scanWorldInfoMatches(data.entries, opts.query, opts);
    if (res.error) {
        setSrStatus(res.error, true);
        return;
    }
    if (res.totalMatches === 0) {
        clearWiHighlights();
        setSrStatus(`世界书「${bookName}」未找到匹配项`);
        return;
    }
    setSrStatus(`「${bookName}」命中 ${res.matchedEntries} 个词条 / 共 ${res.totalMatches} 处`);
    applyWiHighlights(res.matchedUids, _srFilterOnly);
}

async function handleWiBatchReplace() {
    const opts = readSrOptions();
    if (!opts.query) {
        setSrStatus('请先输入查找内容', true);
        return;
    }
    const bookName = getSelectedWorldName();
    if (!bookName) {
        setSrStatus('请先在上方选择一本世界书', true);
        return;
    }
    const ctx = getCtx();
    if (typeof ctx?.loadWorldInfo !== 'function' || typeof ctx?.saveWorldInfo !== 'function') {
        setSrStatus('宿主未暴露世界书读写接口', true);
        return;
    }
    const data = await ctx.loadWorldInfo(bookName).catch(() => null);
    if (!data?.entries) {
        setSrStatus('读取世界书失败', true);
        return;
    }
    const preview = scanWorldInfoMatches(data.entries, opts.query, opts);
    if (preview.error) {
        setSrStatus(preview.error, true);
        return;
    }
    if (preview.totalMatches === 0) {
        setSrStatus(`世界书「${bookName}」未找到可替换项`);
        return;
    }
    const ok = typeof globalThis.confirm === 'function'
        ? globalThis.confirm(`确定替换世界书「${bookName}」的 ${preview.matchedEntries} 个词条（共 ${preview.totalMatches} 处）为「${opts.replacement}」吗？`)
        : true;
    if (!ok) return;

    const repRes = replaceWorldInfoMatches(data.entries, opts.query, opts.replacement, opts);
    if (repRes.error) {
        setSrStatus(repRes.error, true);
        return;
    }

    await ctx.saveWorldInfo(bookName, data, true);
    if (typeof ctx.reloadWorldInfoEditor === 'function') {
        try { await ctx.reloadWorldInfoEditor(bookName); } catch {}
    }
    clearWiHighlights();
    setSrStatus(`已完成批量替换：更新 ${repRes.replacedEntries} 个词条 / 共 ${repRes.totalReplacements} 处`);
    globalThis.toastr?.success?.(`世界书「${bookName}」已替换 ${repRes.totalReplacements} 处`, 'CN的极速引擎');
}

function mountWiSearchReplaceBar() {
    if (!_srActive || typeof document === 'undefined') return;
    if (document.getElementById(SR_BAR_ID)) return;
    const listEl = document.getElementById('world_popup_entries_list');
    if (!listEl || !listEl.parentElement) return;

    const bar = document.createElement('details');
    bar.id = SR_BAR_ID;
    bar.className = 'atb2-wi-sr-wrap';
    bar.innerHTML = `
        <summary>
            <span>🔍 世界书全书查找与批量替换</span>
            <span style="font-size:0.8em;opacity:0.7;">展开</span>
        </summary>
        <div class="atb2-wi-sr-body">
            <div class="atb2-wi-sr-inputs">
                <input type="text" id="atb2-wi-sr-find" class="text_pole" placeholder="查找内容（纯文本或正则）">
                <input type="text" id="atb2-wi-sr-replace" class="text_pole" placeholder="替换为（留空即删除命中项）">
            </div>
            <div class="atb2-wi-sr-opts">
                <label class="checkbox_label flexGap5"><input type="checkbox" id="atb2-wi-sr-case"><span>区分大小写</span></label>
                <label class="checkbox_label flexGap5"><input type="checkbox" id="atb2-wi-sr-regex"><span>正则</span></label>
                <label class="checkbox_label flexGap5"><input type="checkbox" id="atb2-wi-sr-comment"><span>含标题</span></label>
            </div>
            <div class="atb2-wi-sr-actions">
                <button type="button" class="menu_button" id="atb2-wi-sr-scan">统计 / 定位</button>
                <button type="button" class="menu_button" id="atb2-wi-sr-filter">仅看命中：关</button>
                <button type="button" class="menu_button" id="atb2-wi-sr-exec" style="border-color:rgba(251,191,36,0.5);color:#fde68a;">批量替换</button>
                <button type="button" class="menu_button" id="atb2-wi-sr-clear">清空</button>
            </div>
            <div id="atb2-wi-sr-status" class="atb2-wi-sr-status">输入查找词后点「统计 / 定位」即可扫描整本世界书</div>
        </div>
    `;
    listEl.parentElement.insertBefore(bar, listEl);

    let debTimer = null;
    const debScan = () => {
        if (debTimer) globalThis.clearTimeout(debTimer);
        debTimer = globalThis.setTimeout(() => { debTimer = null; void handleWiScan(); }, 260);
    };

    bar.querySelector('#atb2-wi-sr-find')?.addEventListener('input', debScan);
    bar.querySelector('#atb2-wi-sr-case')?.addEventListener('change', debScan);
    bar.querySelector('#atb2-wi-sr-regex')?.addEventListener('change', debScan);
    bar.querySelector('#atb2-wi-sr-comment')?.addEventListener('change', debScan);
    bar.querySelector('#atb2-wi-sr-scan')?.addEventListener('click', () => void handleWiScan());
    bar.querySelector('#atb2-wi-sr-filter')?.addEventListener('click', (ev) => {
        _srFilterOnly = !_srFilterOnly;
        ev.currentTarget.textContent = _srFilterOnly ? '仅看命中：开' : '仅看命中：关';
        void handleWiScan();
    });
    bar.querySelector('#atb2-wi-sr-exec')?.addEventListener('click', () => void handleWiBatchReplace());
    bar.querySelector('#atb2-wi-sr-clear')?.addEventListener('click', () => {
        const f = document.getElementById('atb2-wi-sr-find');
        const r = document.getElementById('atb2-wi-sr-replace');
        if (f) f.value = '';
        if (r) r.value = '';
        _srFilterOnly = false;
        const fb = document.getElementById('atb2-wi-sr-filter');
        if (fb) fb.textContent = '仅看命中：关';
        clearWiHighlights();
        setSrStatus('已清空筛选与高亮');
    });

    _srCleanups.push(() => {
        if (debTimer) globalThis.clearTimeout(debTimer);
    });
}

function activateWorldInfoSearchReplace() {
    if (_srActive || typeof document === 'undefined') return;
    _srActive = true;
    _srFilterOnly = false;
    mountWiSearchReplaceBar();

    const wiEl = document.getElementById('WorldInfo');
    if (wiEl && typeof MutationObserver === 'function') {
        const obs = new MutationObserver(() => {
            if (_srActive && wiEl.classList.contains('openDrawer')) {
                mountWiSearchReplaceBar();
            }
        });
        obs.observe(wiEl, { attributes: true, attributeFilter: ['class'] });
        _srCleanups.push(() => obs.disconnect());
    }
}

function deactivateWorldInfoSearchReplace() {
    if (!_srActive) return;
    _srActive = false;
    _srFilterOnly = false;
    for (const fn of _srCleanups) {
        try { fn(); } catch {}
    }
    _srCleanups = [];
    clearWiHighlights();
    if (typeof document !== 'undefined') {
        document.getElementById(SR_BAR_ID)?.remove();
    }
}

// ============================================================================
// 2. mobileChatEditComfort (Double-Tap Edit + Bottom Confirm/Cancel + Scroll Guard)
// ============================================================================
function attachBottomEditButtons(mesEl) {
    if (!mesEl || mesEl.querySelector(`.${EDIT_BAR_CLASS}`)) return;
    const ta = mesEl.querySelector('.edit_textarea');
    if (!ta) return;

    const bar = document.createElement('div');
    bar.className = EDIT_BAR_CLASS;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'atb2-edit-btn is-cancel';
    cancelBtn.textContent = '取消编辑';
    cancelBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        mesEl.querySelector('.mes_edit_cancel')?.click?.();
    });

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'atb2-edit-btn is-confirm';
    okBtn.textContent = '确认保存';
    okBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        mesEl.querySelector('.mes_edit_done')?.click?.();
    });

    bar.append(cancelBtn, okBtn);
    ta.parentElement?.insertBefore(bar, ta.nextSibling);
}

function activateMobileChatEditComfort() {
    if (_editActive || typeof document === 'undefined') return;
    _editActive = true;

    let lastTapAt = 0;
    let lastTapMes = null;
    let lastTapX = 0;
    let lastTapY = 0;
    let downX = 0;
    let downY = 0;

    const onPointerDown = (ev) => {
        downX = ev.clientX ?? 0;
        downY = ev.clientY ?? 0;
    };

    const onPointerUp = (ev) => {
        if (!_editActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        // If user clicked native .mes_edit button, mount bottom Confirm/Cancel bar next frame
        if (target.closest('.mes_edit')) {
            const mes = target.closest('#chat > .mes');
            if (mes) globalThis.setTimeout(() => attachBottomEditButtons(mes), 60);
            return;
        }

        const mesText = target.closest('#chat > .mes .mes_text');
        if (!mesText) return;
        if (target.closest(DBLCLICK_EXCLUDE_SEL)) return;

        const cx = ev.clientX ?? 0;
        const cy = ev.clientY ?? 0;
        if (Math.hypot(cx - downX, cy - downY) > 12) return;

        const mes = mesText.closest('.mes');
        if (!mes || mes.querySelector('.edit_textarea')) return;

        const now = Date.now();
        if (lastTapMes === mes && (now - lastTapAt) <= 320 && Math.hypot(cx - lastTapX, cy - lastTapY) <= 34) {
            lastTapAt = 0;
            lastTapMes = null;
            const editBtn = mes.querySelector('.mes_edit');
            if (editBtn) {
                editBtn.click();
                globalThis.setTimeout(() => attachBottomEditButtons(mes), 60);
            }
        } else {
            lastTapAt = now;
            lastTapMes = mes;
            lastTapX = cx;
            lastTapY = cy;
        }
    };

    // Preserve chat scroll position when opening/typing inside an inline message edit textarea
    const onFocusIn = (ev) => {
        if (!_editActive) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target?.classList?.contains('edit_textarea')) return;
        const mes = target.closest('#chat > .mes');
        if (mes) attachBottomEditButtons(mes);
        const chatEl = document.getElementById('chat');
        if (!chatEl) return;
        const savedScrollTop = chatEl.scrollTop;
        globalThis.setTimeout(() => {
            if (_editActive && target.isConnected && Math.abs(chatEl.scrollTop - savedScrollTop) > 260) {
                chatEl.scrollTop = savedScrollTop;
            }
        }, 120);
    };

    document.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
    document.addEventListener('pointerup', onPointerUp, { passive: true, capture: true });
    document.addEventListener('focusin', onFocusIn, true);

    _editCleanups.push(() => {
        document.removeEventListener('pointerdown', onPointerDown, { capture: true });
        document.removeEventListener('pointerup', onPointerUp, { capture: true });
        document.removeEventListener('focusin', onFocusIn, true);
        for (const el of document.querySelectorAll(`.${EDIT_BAR_CLASS}`)) el.remove();
    });
}

function deactivateMobileChatEditComfort() {
    if (!_editActive) return;
    _editActive = false;
    for (const fn of _editCleanups) {
        try { fn(); } catch {}
    }
    _editCleanups = [];
}

// ============================================================================
// 3. manualAutoRetry (Yields Automatically to MLM Story Driver Queue!)
// ============================================================================
export function isRetryableHttpOrError(status, err) {
    if (Number.isFinite(Number(status))) {
        const s = Number(status);
        return s === 408 || s === 429 || (s >= 500 && s <= 599);
    }
    const msg = String(err?.message || err || '');
    if (err?.name === 'AbortError' || /abort/i.test(msg)) return false;
    return /\b(?:socket\s+hang\s+up|ECONNRESET|ETIMEDOUT|PROTOCOL_ERROR|failed\s+to\s+fetch|network|timeout|502|503|504|429)\b/i.test(msg);
}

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
    const span = document.createElement('span');
    span.textContent = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '取消重试';
    btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onCancel();
    });
    el.append(span, btn);
}

function cancelScheduledRetry() {
    if (_retryTimer !== null) {
        globalThis.clearTimeout(_retryTimer);
        _retryTimer = null;
    }
    _retryAttempt = 0;
    removeRetryBanner();
}

function activateManualAutoRetry(maxRetries = 3) {
    _retryMax = Math.max(1, Math.min(8, Math.round(Number(maxRetries) || 3)));
    if (_retryActive) return;
    _retryActive = true;

    if (typeof globalThis.fetch === 'function' && !_wrappedFetch) {
        const orig = globalThis.fetch;
        const wrapped = async function atb2RetryFetchObserver(...args) {
            const url = String(args[0]?.url || args[0] || '');
            const isGenApi = /\/api\/(?:backends\/|openai|generate|anthropic|google|openrouter|claude)/i.test(url);
            try {
                const res = await orig.apply(this, args);
                if (_retryActive && _mainGenInFlight && isGenApi && !res.ok && isRetryableHttpOrError(res.status, null)) {
                    _mainGenSawErr = `HTTP ${res.status}`;
                }
                return res;
            } catch (err) {
                if (_retryActive && _mainGenInFlight && isGenApi && isRetryableHttpOrError(null, err)) {
                    _mainGenSawErr = err?.message || '网络中断';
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
        if (!_retryActive) return;
        if (dryRun || type === 'quiet') return;
        _mainGenInFlight = true;
        _mainGenType = String(type || 'normal');
        _mainGenSawErr = null;
        _mainGenStopped = false;
        removeRetryBanner();
    };

    const onGenStopped = () => {
        _mainGenStopped = true;
        _mainGenInFlight = false;
        _mainGenSawErr = null;
        cancelScheduledRetry();
    };

    const onGenEnded = () => {
        if (!_retryActive) return;
        const wasMain = _mainGenInFlight;
        const sawErr = _mainGenSawErr;
        const stopped = _mainGenStopped;
        _mainGenInFlight = false;
        _mainGenSawErr = null;

        if (!wasMain || stopped) return;
        // CRITICAL: Yield immediately when MLM Story Driver queue is running so we never double-retry!
        if (globalThis.__LukerReplyQueueBridge?.isActive?.()) {
            cancelScheduledRetry();
            return;
        }
        if (!sawErr) {
            cancelScheduledRetry();
            return;
        }

        if (_retryAttempt >= _retryMax) {
            cancelScheduledRetry();
            globalThis.toastr?.warning?.(`自动重试已达上限（${_retryMax} 次）：${sawErr}`, 'CN的极速引擎');
            return;
        }

        _retryAttempt += 1;
        const delayMs = Math.min(30000, 3000 * Math.pow(2, _retryAttempt - 1));
        const sec = Math.round(delayMs / 1000);
        showRetryBanner(
            `检测到 ${sawErr}，${sec}s 后第 ${_retryAttempt}/${_retryMax} 次自动重试`,
            () => cancelScheduledRetry(),
        );
        _retryTimer = globalThis.setTimeout(() => {
            _retryTimer = null;
            removeRetryBanner();
            if (!_retryActive || globalThis.__LukerReplyQueueBridge?.isActive?.()) return;
            const c = getCtx();
            const genFn = typeof c?.generate === 'function' ? c.generate : null;
            if (!genFn) return;
            const nextType = ['continue', 'impersonate', 'swipe'].includes(_mainGenType)
                ? _mainGenType
                : 'regenerate';
            void Promise.resolve(genFn(nextType)).catch(() => {});
        }, delayMs);
    };

    const onStopClick = (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (target?.closest('#mes_stop')) cancelScheduledRetry();
    };

    if (es && et) {
        const pairs = [
            [et.GENERATION_STARTED, onGenStart],
            [et.GENERATION_STOPPED, onGenStopped],
            [et.GENERATION_ENDED,   onGenEnded],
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
        document.addEventListener('click', onStopClick, true);
        _retryCleanups.push(() => document.removeEventListener('click', onStopClick, true));
    }

    _retryCleanups.push(() => {
        cancelScheduledRetry();
        if (_wrappedFetch && globalThis.fetch === _wrappedFetch && _origFetch) {
            globalThis.fetch = _origFetch;
        }
        _origFetch = null;
        _wrappedFetch = null;
    });
}

function deactivateManualAutoRetry() {
    if (!_retryActive) return;
    _retryActive = false;
    _mainGenInFlight = false;
    _mainGenSawErr = null;
    for (const fn of _retryCleanups) {
        try { fn(); } catch {}
    }
    _retryCleanups = [];
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncDailyTools(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('worldInfoSearchReplace', () => {
        if (enabled && settings?.worldInfoSearchReplace !== false) activateWorldInfoSearchReplace();
        else deactivateWorldInfoSearchReplace();
    });
    run('mobileChatEditComfort', () => {
        if (enabled && settings?.mobileChatEditComfort !== false) activateMobileChatEditComfort();
        else deactivateMobileChatEditComfort();
    });
    run('manualAutoRetry', () => {
        if (enabled && settings?.manualAutoRetry !== false) {
            activateManualAutoRetry(settings?.manualRetryMax ?? 3);
        } else {
            deactivateManualAutoRetry();
        }
    });
}

export function deactivateDailyTools() {
    try { deactivateWorldInfoSearchReplace(); } catch {}
    try { deactivateMobileChatEditComfort(); } catch {}
    try { deactivateManualAutoRetry(); } catch {}
}

export function getDailyToolsState() {
    return {
        srActive: _srActive,
        editActive: _editActive,
        retryActive: _retryActive,
        retryMax: _retryMax,
    };
}
