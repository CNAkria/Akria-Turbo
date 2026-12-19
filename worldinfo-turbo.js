/**
 * @file Akria-Turbo/worldinfo-turbo.js
 * @description Module Group 2: WorldInfo Drawer Acceleration, Mobile Card Layout &
 *              Whole-Book Search / Batch Replace (3 independent toggles).
 *   1. worldInfoDrawerTurboEnabled: content-visibility: auto on #world_popup_entries_list
 *      .world_entry + zero-reflow instant entry expand/collapse.
 *   2. worldInfoMobileLayoutEnabled: Narrow-screen (<=600px) mobile card layout built
 *      purely over real native DOM nodes (zero detached controls, 100% native events)
 *      plus #WIMultiSelector touch ergonomics; disabling restores native layout 100%.
 *   3. worldInfoSearchReplaceEnabled: Collapsible whole-book Search & Batch Replace bar
 *      above #world_popup_entries_list with case-sensitive, regex, include-comment options,
 *      hit counter/filter, confirm dialog, and synchronized world-info.js + DOM persistence.
 */

'use strict';

const STYLE_WI_DRAWER_ID = 'atb-style-wi-drawer';
const STYLE_WI_MOBILE_ID = 'atb-style-wi-mobile';
const SR_BAR_ID          = 'atb-wi-sr-bar';

let _drawerActive    = false;
let _mobileActive    = false;
let _srActive        = false;
let _srObserver      = null;
let _srCleanups      = [];
let _wiModule        = null;
let _wiLoadTried     = false;
let _filterOnlyHits  = false;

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

async function getWorldInfoModule() {
    if (_wiModule) return _wiModule;
    if (_wiLoadTried) return null;
    _wiLoadTried = true;
    for (const spec of ['/scripts/world-info.js', '../../../world-info.js']) {
        try {
            _wiModule = await import(spec);
            if (_wiModule) return _wiModule;
        } catch {}
    }
    _wiModule = null;
    return null;
}

// ============================================================================
// Pure Search & Replace Core (exported for unit tests)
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
        const regex = new RegExp(pattern, flags);
        return { regex, error: '' };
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
    if (error) {
        return { matchedEntries: 0, totalMatches: 0, matchedUids: [], error };
    }
    if (!regex) {
        return { matchedEntries: 0, totalMatches: 0, matchedUids: [], error: '' };
    }

    const entries = Array.isArray(entriesMapOrList)
        ? entriesMapOrList
        : Object.values(entriesMapOrList || {});

    const matchedUids = [];
    let totalMatches = 0;

    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const contentHits = countMatchesInText(entry.content, regex);
        const commentHits = includeComment ? countMatchesInText(entry.comment, regex) : 0;
        const hits = contentHits + commentHits;
        if (hits > 0) {
            totalMatches += hits;
            matchedUids.push(String(entry.uid ?? ''));
        }
    }

    return {
        matchedEntries: matchedUids.length,
        totalMatches,
        matchedUids,
        error: '',
    };
}

export function replaceWorldInfoMatches(entriesMapOrList, query, replacement = '', options = {}) {
    const { caseSensitive = false, useRegex = false, includeComment = false } = options;
    const { regex, error } = buildWorldInfoMatcher(query, { caseSensitive, useRegex });
    if (error) {
        return { replacedEntries: 0, totalReplacements: 0, updatedUids: [], error };
    }
    if (!regex) {
        return { replacedEntries: 0, totalReplacements: 0, updatedUids: [], error: '' };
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

    return {
        replacedEntries: updatedUids.length,
        totalReplacements,
        updatedUids,
        error: '',
    };
}

// ============================================================================
// 1. worldInfoDrawerTurboEnabled
// ============================================================================
function activateWorldInfoDrawerTurbo() {
    if (_drawerActive) return;
    _drawerActive = true;
    injectStyle(STYLE_WI_DRAWER_ID, `
#world_popup_entries_list .world_entry {
    content-visibility: auto;
    contain-intrinsic-size: auto 52px;
    contain: layout style;
}
#world_popup_entries_list .world_entry .inline-drawer-content {
    transition: none !important;
    animation: none !important;
}
#world_popup_entries_list .world_entry .inline-drawer-content[style*="display: none"] {
    content-visibility: hidden;
}
`);
}

function deactivateWorldInfoDrawerTurbo() {
    if (!_drawerActive) return;
    _drawerActive = false;
    removeStyle(STYLE_WI_DRAWER_ID);
}

// ============================================================================
// 2. worldInfoMobileLayoutEnabled (pure CSS card layout over real native DOM)
// ============================================================================
function activateWorldInfoMobileLayout() {
    if (_mobileActive) return;
    _mobileActive = true;
    injectStyle(STYLE_WI_MOBILE_ID, `
@media (max-width: 600px) {
    #WIMultiSelector {
        width: 100% !important;
        max-width: 100% !important;
        min-height: 40px;
    }
    #WIMultiSelector .select2-container,
    #WIMultiSelector .select2-selection {
        min-height: 38px !important;
        border-radius: 8px !important;
    }
    #WIMultiSelector .select2-selection__choice {
        padding: 4px 8px !important;
        margin: 3px 4px 3px 0 !important;
        font-size: 0.88em !important;
    }
    #world_popup_entries_list .world_entry {
        border: 1px solid rgba(148, 163, 184, 0.28) !important;
        border-radius: 10px !important;
        margin: 6px 0 !important;
        padding: 6px 8px !important;
        background: rgba(12, 18, 30, 0.48) !important;
    }
    #world_popup_entries_list .world_entry .inline-drawer-header,
    #world_popup_entries_list .world_entry .world_entry_form_horizontal {
        display: flex !important;
        flex-wrap: wrap !important;
        align-items: center !important;
        gap: 6px !important;
    }
    #world_popup_entries_list .world_entry input[name="comment"],
    #world_popup_entries_list .world_entry textarea[name="key"],
    #world_popup_entries_list .world_entry textarea[name="keysecondary"] {
        min-height: 36px !important;
        flex: 1 1 180px !important;
        font-size: 0.92em !important;
    }
    #world_popup_entries_list .world_entry .menu_button,
    #world_popup_entries_list .world_entry .killSwitch,
    #world_popup_entries_list .world_entry .world_entry_thin_controls button {
        min-height: 34px !important;
        min-width: 34px !important;
        touch-action: manipulation;
    }
    #world_popup_entries_list .world_entry textarea[name="content"] {
        min-height: 120px !important;
        line-height: 1.5 !important;
    }
}
`);
}

function deactivateWorldInfoMobileLayout() {
    if (!_mobileActive) return;
    _mobileActive = false;
    removeStyle(STYLE_WI_MOBILE_ID);
}

// ============================================================================
// 3. worldInfoSearchReplaceEnabled (whole-book search & batch replace toolbar)
// ============================================================================
function getSelectedWorldName() {
    if (typeof document === 'undefined') return '';
    const sel = document.getElementById('world_editor_select');
    if (!(sel instanceof HTMLSelectElement)) return '';
    const opt = sel.options[sel.selectedIndex];
    if (!opt || opt.value === '') return '';
    return String(opt.textContent || '').trim();
}

function collectDomEntriesFallback() {
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return [];
    const items = [];
    for (const row of list.querySelectorAll('.world_entry[uid]')) {
        const uid = row.getAttribute('uid') || '';
        const contentEl = row.querySelector('textarea[name="content"]');
        const commentEl = row.querySelector('input[name="comment"], textarea[name="comment"]');
        items.push({
            uid,
            content: contentEl ? contentEl.value : '',
            comment: commentEl ? commentEl.value : '',
            _row: row,
            _contentEl: contentEl,
            _commentEl: commentEl,
        });
    }
    return items;
}

function clearEntryHighlightClasses() {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return;
    for (const row of list.querySelectorAll('.world_entry')) {
        row.classList.remove('atb-wi-entry-match', 'atb-wi-entry-hidden');
    }
}

function applyEntryHighlightClasses(matchedUids, filterOnly) {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('world_popup_entries_list');
    if (!list) return;
    const hitSet = new Set(matchedUids.map(String));
    let firstMatch = null;
    for (const row of list.querySelectorAll('.world_entry')) {
        const uid = String(row.getAttribute('uid') ?? '');
        const hit = hitSet.has(uid);
        row.classList.toggle('atb-wi-entry-match', hit);
        row.classList.toggle('atb-wi-entry-hidden', Boolean(filterOnly && hitSet.size > 0 && !hit));
        if (hit && !firstMatch) firstMatch = row;
    }
    if (firstMatch && typeof firstMatch.scrollIntoView === 'function') {
        try { firstMatch.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
    }
}

function readSrOptions() {
    return {
        query: String(document.getElementById('atb-wi-sr-find')?.value || ''),
        replacement: String(document.getElementById('atb-wi-sr-replace')?.value || ''),
        caseSensitive: Boolean(document.getElementById('atb-wi-sr-case')?.checked),
        useRegex: Boolean(document.getElementById('atb-wi-sr-regex')?.checked),
        includeComment: Boolean(document.getElementById('atb-wi-sr-comment')?.checked),
    };
}

function setSrStatus(text, isError = false) {
    const el = document.getElementById('atb-wi-sr-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? '#fda4af' : '#bae6fd';
}

async function loadActiveWorldData() {
    const bookName = getSelectedWorldName();
    if (!bookName) return { bookName: '', data: null, wiMod: null };
    const wiMod = await getWorldInfoModule();
    if (wiMod && typeof wiMod.loadWorldInfo === 'function') {
        try {
            const data = await wiMod.loadWorldInfo(bookName);
            if (data && typeof data === 'object' && data.entries) {
                return { bookName, data, wiMod };
            }
        } catch (err) {
            console.warn('[Akria-Turbo:wiSR] loadWorldInfo failed, using DOM fallback:', err);
        }
    }
    return { bookName, data: null, wiMod };
}

async function handleWorldInfoScan(scrollAndFilter = false) {
    const opts = readSrOptions();
    if (!opts.query) {
        clearEntryHighlightClasses();
        setSrStatus('请输入要查找的内容');
        return null;
    }
    const { bookName, data } = await loadActiveWorldData();
    if (!bookName) {
        setSrStatus('请先在上方选择一本世界书', true);
        return null;
    }

    const entries = data?.entries ? data.entries : collectDomEntriesFallback();
    const res = scanWorldInfoMatches(entries, opts.query, opts);
    if (res.error) {
        setSrStatus(res.error, true);
        return null;
    }
    if (res.totalMatches === 0) {
        clearEntryHighlightClasses();
        setSrStatus(`世界书「${bookName}」未找到匹配项`);
        return res;
    }

    setSrStatus(`当前世界书「${bookName}」命中 ${res.matchedEntries} 个词条 / 共 ${res.totalMatches} 处`);
    applyEntryHighlightClasses(res.matchedUids, scrollAndFilter ? _filterOnlyHits : false);
    return res;
}

async function handleWorldInfoBatchReplace() {
    const opts = readSrOptions();
    if (!opts.query) {
        setSrStatus('请先输入查找内容', true);
        return;
    }
    const { bookName, data, wiMod } = await loadActiveWorldData();
    if (!bookName) {
        setSrStatus('请先在上方选择一本世界书', true);
        return;
    }

    const entriesSource = data?.entries ? data.entries : collectDomEntriesFallback();
    const preview = scanWorldInfoMatches(entriesSource, opts.query, opts);
    if (preview.error) {
        setSrStatus(preview.error, true);
        return;
    }
    if (preview.totalMatches === 0) {
        setSrStatus(`世界书「${bookName}」未找到可替换项`);
        return;
    }

    const scopeDesc = opts.includeComment ? '正文 + 条目标题' : '词条正文';
    const ok = typeof globalThis.confirm === 'function'
        ? globalThis.confirm(
            `确定在世界书「${bookName}」中执行批量替换吗？\n范围：${scopeDesc}\n命中：${preview.matchedEntries} 个词条 / 共 ${preview.totalMatches} 处\n替换为：「${opts.replacement}」`,
        )
        : true;
    if (!ok) return;

    const repRes = replaceWorldInfoMatches(entriesSource, opts.query, opts.replacement, opts);
    if (repRes.error) {
        setSrStatus(repRes.error, true);
        return;
    }

    // 1. Sync currently rendered DOM form inputs immediately & fire input/change
    const updatedSet = new Set(repRes.updatedUids.map(String));
    const list = document.getElementById('world_popup_entries_list');
    if (list) {
        for (const row of list.querySelectorAll('.world_entry[uid]')) {
            const uid = String(row.getAttribute('uid') ?? '');
            if (!updatedSet.has(uid)) continue;
            const entry = data?.entries
                ? (data.entries[uid] || Object.values(data.entries).find(e => String(e?.uid) === uid))
                : entriesSource.find(e => String(e?.uid) === uid);
            if (!entry) continue;

            const contentEl = row.querySelector('textarea[name="content"]');
            if (contentEl && contentEl.value !== String(entry.content ?? '')) {
                contentEl.value = String(entry.content ?? '');
                contentEl.dispatchEvent(new Event('input', { bubbles: true }));
                contentEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
            if (opts.includeComment) {
                const commentEl = row.querySelector('input[name="comment"], textarea[name="comment"]');
                if (commentEl && commentEl.value !== String(entry.comment ?? '')) {
                    commentEl.value = String(entry.comment ?? '');
                    commentEl.dispatchEvent(new Event('input', { bubbles: true }));
                    commentEl.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }
        }
    }

    // 2. Persist full world data (including paginated / off-page entries) via native saveWorldInfo
    if (data && wiMod && typeof wiMod.saveWorldInfo === 'function') {
        try {
            await wiMod.saveWorldInfo(bookName, data, true);
        } catch (err) {
            setSrStatus(`保存世界书失败：${err?.message || err}`, true);
            return;
        }
    }

    clearEntryHighlightClasses();
    setSrStatus(`已完成批量替换：更新 ${repRes.replacedEntries} 个词条 / 共 ${repRes.totalReplacements} 处（已同步持久化）`);
    globalThis.toastr?.success?.(
        `世界书「${bookName}」已替换 ${repRes.replacedEntries} 个词条（共 ${repRes.totalReplacements} 处）`,
        'CN的Akria极速引擎',
    );
}

function mountSearchReplaceBar() {
    if (!_srActive || typeof document === 'undefined') return;
    if (document.getElementById(SR_BAR_ID)) return;
    const listEl = document.getElementById('world_popup_entries_list');
    if (!listEl || !listEl.parentElement) return;

    const bar = document.createElement('details');
    bar.id = SR_BAR_ID;
    bar.className = 'atb-wi-sr-wrap';
    bar.innerHTML = `
        <summary>
            <span>🔍 世界书查找与批量替换</span>
            <span style="font-size:0.8em;opacity:0.75;">点击展开</span>
        </summary>
        <div class="atb-wi-sr-body">
            <div class="atb-wi-sr-inputs">
                <input type="text" id="atb-wi-sr-find" class="text_pole" placeholder="查找内容（支持纯文本或正则）">
                <input type="text" id="atb-wi-sr-replace" class="text_pole" placeholder="替换为（留空表示删除命中文本）">
            </div>
            <div class="atb-wi-sr-opts">
                <label class="checkbox_label flexGap5"><input type="checkbox" id="atb-wi-sr-case"><span>区分大小写</span></label>
                <label class="checkbox_label flexGap5"><input type="checkbox" id="atb-wi-sr-regex"><span>正则表达式</span></label>
                <label class="checkbox_label flexGap5"><input type="checkbox" id="atb-wi-sr-comment"><span>同时包含条目标题 (comment)</span></label>
            </div>
            <div class="atb-wi-sr-actions">
                <button type="button" class="menu_button" id="atb-wi-sr-scan-btn">统计 / 定位</button>
                <button type="button" class="menu_button" id="atb-wi-sr-filter-btn">仅看命中：关</button>
                <button type="button" class="menu_button" id="atb-wi-sr-replace-btn" style="border-color:rgba(251,191,36,0.55);color:#fde68a;">批量替换</button>
                <button type="button" class="menu_button" id="atb-wi-sr-clear-btn">清空</button>
            </div>
            <div id="atb-wi-sr-status" class="atb-wi-sr-status">输入查找词后点击「统计 / 定位」即可实时查看当前世界书命中数</div>
        </div>
    `;

    listEl.parentElement.insertBefore(bar, listEl);

    const findInput = bar.querySelector('#atb-wi-sr-find');
    const scanBtn = bar.querySelector('#atb-wi-sr-scan-btn');
    const filterBtn = bar.querySelector('#atb-wi-sr-filter-btn');
    const replaceBtn = bar.querySelector('#atb-wi-sr-replace-btn');
    const clearBtn = bar.querySelector('#atb-wi-sr-clear-btn');

    let debounceTimer = null;
    const triggerDebouncedScan = () => {
        if (debounceTimer) globalThis.clearTimeout(debounceTimer);
        debounceTimer = globalThis.setTimeout(() => {
            debounceTimer = null;
            void handleWorldInfoScan(true);
        }, 260);
    };

    findInput?.addEventListener('input', triggerDebouncedScan);
    findInput?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            ev.preventDefault();
            void handleWorldInfoScan(true);
        }
    });
    bar.querySelector('#atb-wi-sr-case')?.addEventListener('change', triggerDebouncedScan);
    bar.querySelector('#atb-wi-sr-regex')?.addEventListener('change', triggerDebouncedScan);
    bar.querySelector('#atb-wi-sr-comment')?.addEventListener('change', triggerDebouncedScan);

    scanBtn?.addEventListener('click', () => void handleWorldInfoScan(true));
    filterBtn?.addEventListener('click', () => {
        _filterOnlyHits = !_filterOnlyHits;
        filterBtn.textContent = _filterOnlyHits ? '仅看命中：开' : '仅看命中：关';
        void handleWorldInfoScan(true);
    });
    replaceBtn?.addEventListener('click', () => void handleWorldInfoBatchReplace());
    clearBtn?.addEventListener('click', () => {
        if (findInput) findInput.value = '';
        const repInput = bar.querySelector('#atb-wi-sr-replace');
        if (repInput) repInput.value = '';
        _filterOnlyHits = false;
        if (filterBtn) filterBtn.textContent = '仅看命中：关';
        clearEntryHighlightClasses();
        setSrStatus('已清空筛选与高亮');
    });

    const onBookChange = () => {
        if (!_srActive) return;
        clearEntryHighlightClasses();
        if (findInput && findInput.value.trim()) {
            triggerDebouncedScan();
        }
    };
    const bookSel = document.getElementById('world_editor_select');
    bookSel?.addEventListener('change', onBookChange);
    _srCleanups.push(() => {
        if (debounceTimer) globalThis.clearTimeout(debounceTimer);
        bookSel?.removeEventListener('change', onBookChange);
    });
}

function activateWorldInfoSearchReplace() {
    if (_srActive || typeof document === 'undefined') return;
    _srActive = true;
    _filterOnlyHits = false;
    mountSearchReplaceBar();

    if (!_srObserver && typeof MutationObserver === 'function' && document.body) {
        _srObserver = new MutationObserver(() => {
            if (_srActive && !document.getElementById(SR_BAR_ID) && document.getElementById('world_popup_entries_list')) {
                mountSearchReplaceBar();
            }
        });
        _srObserver.observe(document.getElementById('world_popup') || document.body, {
            childList: true,
            subtree: true,
        });
    }
}

function deactivateWorldInfoSearchReplace() {
    if (!_srActive) return;
    _srActive = false;
    _filterOnlyHits = false;
    if (_srObserver) {
        _srObserver.disconnect();
        _srObserver = null;
    }
    for (const fn of _srCleanups) {
        try { fn(); } catch {}
    }
    _srCleanups = [];
    clearEntryHighlightClasses();
    if (typeof document !== 'undefined') {
        document.getElementById(SR_BAR_ID)?.remove();
    }
}

// ============================================================================
// Orchestration
// ============================================================================
export function syncWorldInfoTurbo(settings) {
    const enabled = settings?.masterEnabled !== false;
    const run = (label, fn) => {
        try { fn(); } catch (err) { console.warn(`[Akria-Turbo:${label}]`, err); }
    };

    run('wiDrawerTurbo', () => {
        if (enabled && settings?.worldInfoDrawerTurboEnabled !== false) activateWorldInfoDrawerTurbo();
        else deactivateWorldInfoDrawerTurbo();
    });
    run('wiMobileLayout', () => {
        if (enabled && settings?.worldInfoMobileLayoutEnabled !== false) activateWorldInfoMobileLayout();
        else deactivateWorldInfoMobileLayout();
    });
    run('wiSearchReplace', () => {
        if (enabled && settings?.worldInfoSearchReplaceEnabled !== false) activateWorldInfoSearchReplace();
        else deactivateWorldInfoSearchReplace();
    });
}

export function deactivateWorldInfoTurbo() {
    try { deactivateWorldInfoDrawerTurbo(); } catch {}
    try { deactivateWorldInfoMobileLayout(); } catch {}
    try { deactivateWorldInfoSearchReplace(); } catch {}
}

export function getWorldInfoTurboState() {
    return {
        drawerActive: _drawerActive,
        mobileActive: _mobileActive,
        srActive: _srActive,
    };
}
