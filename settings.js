/**
 * @file Akria-Turbo/settings.js
 * @description Akria-Turbo v2.0.0 Lean Settings Store & Modular Extensions Drawer Panel
 *              (`#atb-settings`) — 11 empirically verified toggles across 3 groups plus
 *              legacy conflict detection banner & manual residue cleaner.
 */

'use strict';

import {
    scanCleanableResidue,
    executeResidueCleanup,
    formatBytesCompact,
} from './cleaner.js';

export const EXT_SETTINGS_KEY = 'akria_turbo';
export const EXT_VERSION      = '2.0.0';
const TOASTR_TITLE            = 'CN的极速引擎';

export const DEFAULTS = Object.freeze({
    schemaVersion:             2,
    masterEnabled:             true,

    // Group 1: Mobile Kernel & Keyboard Stability (Replaces MFI)
    mobileFocusGuard:          true,
    nativeHasCssFix:           true,
    mobileKeyboardViewportLock: true,
    pastePerformanceFix:       true,

    // Group 2: Empirically Verified UI Speedups (Zero Blank Text, Zero Permanent pointermove)
    instantDrawerReveal:       true,
    listViewportIsolation:     true,
    characterSearchAndLazyImg: true,
    presetMobileDrag:          true,

    // Group 3: High-Value Daily Comfort Tools
    worldInfoSearchReplace:    true,
    mobileChatEditComfort:     true,
    manualAutoRetry:           true,
    manualRetryMax:            3,
});

const BOOL_BINDINGS = [
    ['#atb2-master-enabled',      'masterEnabled'],
    ['#atb2-mobile-focus',        'mobileFocusGuard'],
    ['#atb2-native-has-fix',      'nativeHasCssFix'],
    ['#atb2-kb-viewport-lock',    'mobileKeyboardViewportLock'],
    ['#atb2-paste-perf',          'pastePerformanceFix'],
    ['#atb2-instant-reveal',      'instantDrawerReveal'],
    ['#atb2-list-virt',           'listViewportIsolation'],
    ['#atb2-char-search-lazy',    'characterSearchAndLazyImg'],
    ['#atb2-preset-drag',         'presetMobileDrag'],
    ['#atb2-wi-sr',               'worldInfoSearchReplace'],
    ['#atb2-chat-edit-comfort',   'mobileChatEditComfort'],
    ['#atb2-manual-auto-retry',   'manualAutoRetry'],
];

let _onSyncCb       = null;
let _panelObserver  = null;
let _lastScanResult = null;

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

export function clampInt(value, min, max, fallback) {
    const num = Math.round(Number(value));
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
}

export function getSettings() {
    const ctx = getCtx();
    if (!ctx) return { ...DEFAULTS };
    ctx.extensionSettings ??= {};
    const existing = ctx.extensionSettings[EXT_SETTINGS_KEY];
    if (!existing || typeof existing !== 'object' || Number(existing.schemaVersion || 1) < 2) {
        // Clean reset from broken v1 schema while respecting user's masterEnabled if explicitly false
        const keepMaster = existing && existing.masterEnabled === false ? false : true;
        ctx.extensionSettings[EXT_SETTINGS_KEY] = { ...DEFAULTS, masterEnabled: keepMaster };
    }
    const s = ctx.extensionSettings[EXT_SETTINGS_KEY];
    for (const [key, defVal] of Object.entries(DEFAULTS)) {
        if (s[key] === undefined) s[key] = defVal;
    }
    s.manualRetryMax = clampInt(s.manualRetryMax, 1, 8, DEFAULTS.manualRetryMax);
    return s;
}

export function saveSettings() {
    getCtx()?.saveSettingsDebounced?.();
}

export function detectLegacyPluginConflicts() {
    if (typeof document === 'undefined') return { hasMfi: false, hasBaibai: false };
    const hasMfi = Boolean(document.getElementById('mfi-settings'));
    const hasBaibai = Boolean(document.querySelector('[id^="bai_bai_toolkit_"]'));
    return { hasMfi, hasBaibai };
}

function renderCheckbox(id, text) {
    return `<label class="checkbox_label flexGap5"><input type="checkbox" id="${id}"><span>${text}</span></label>`;
}

function buildSettingsHtml() {
    return `
<div id="atb-settings" class="extension_settings">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header atb-ext-theme-bar">
            <div class="atb-ext-bar-left">
                <b>⚡ CN的极速引擎</b>
            </div>
            <div class="atb-ext-bar-right">
                <span class="atb-ext-bar-pill" id="atb-drawer-pill">已加速</span>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down atb-ext-bar-icon"></div>
            </div>
        </div>
        <div class="inline-drawer-content">
            <div id="atb-conflict-banner" class="atb-conflict-banner"></div>

            <div class="atb-master-bar">
                <label class="checkbox_label flexGap5" style="margin:0;font-weight:700;">
                    <input type="checkbox" id="atb2-master-enabled">
                    <span>启用极速引擎精简重构版（v${EXT_VERSION} · 零聊天丢字 · 零全树监听）</span>
                </label>
            </div>

            <details class="atb-group" open>
                <summary>📱 1. 移动端内核与键盘稳态（替代 MFI）</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb2-mobile-focus', '防止程序自动聚焦弹出软键盘（仅主动点按输入框时允许）')}
                    ${renderCheckbox('atb2-native-has-fix', '修复 Luker 主样式表 3 条 :has() 样式失效引发的键盘卡顿')}
                    ${renderCheckbox('atb2-kb-viewport-lock', '外部小窗或设置/世界书页输入时冻结主聊天区防 10 万像素重排')}
                    ${renderCheckbox('atb2-paste-perf', '手机端长文本粘贴（>400 字）单帧合并防卡死')}
                </div>
            </details>

            <details class="atb-group">
                <summary>⚡ 2. 真机实测有效 UI 提速（绝不碰聊天楼层绘制）</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb2-instant-reveal', '折叠抽屉零重排瞬开（替换慢速 slideToggle，绝不强留关闭态大面板）')}
                    ${renderCheckbox('atb2-list-virt', '预设 / 世界书 / 聊天文件等短行列表轻隔离 + 关闭弹窗自动清 DOM')}
                    ${renderCheckbox('atb2-char-search-lazy', '角色面板中文拼音防抖 + 头像缩略图懒加载（仅局部监听）')}
                    ${renderCheckbox('atb2-preset-drag', '预设手柄 / 长按轻拖拽（仅拖拽期间挂载监听，平时零滑屏阻力）')}
                </div>
            </details>

            <details class="atb-group">
                <summary>🛠️ 3. 日用效率工具与历史残留瘦身</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb2-wi-sr', '世界书全书查找与批量替换工具条（支持正则与标题同步持久化）')}
                    ${renderCheckbox('atb2-chat-edit-comfort', '双点气泡快编 + 底部大热区确认/取消 + 编辑防滚走')}
                    ${renderCheckbox('atb2-manual-auto-retry', '单聊 502 / 503 / 429 自动退避重发（队列运行时自动让位防重复）')}
                    <div class="atb-sub-row">
                        <span>单聊最大自动重试次数（1~8）：</span>
                        <input type="number" id="atb2-manual-retry-max" class="text_pole atb-num-input" min="1" max="8" step="1">
                    </div>

                    <div class="atb-cleaner-box">
                        <div style="font-weight:700;font-size:0.86em;">🧹 历史残留配置瘦身（减少 settings.json 序列化耗时，仅手动确认清理）</div>
                        <div class="atb-note">只读扫描已卸载旧插件（柏宝箱 / MFI / 旧版回复队列 / vertin-tips）配置与过期放行标记，绝不触碰当前在用角色与预设。</div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <button type="button" class="menu_button" id="atb-cleaner-scan-btn">🔍 扫描可清理残留</button>
                            <button type="button" class="menu_button" id="atb-cleaner-exec-btn" style="display:none;border-color:rgba(251,113,133,0.55);color:#fecdd3;">🗑️ 确认清理选中项</button>
                        </div>
                        <div id="atb-cleaner-results"></div>
                    </div>
                </div>
            </details>
        </div>
    </div>
</div>`;
}

function renderCleanerScanResults(scan) {
    const container = document.getElementById('atb-cleaner-results');
    const execBtn = document.getElementById('atb-cleaner-exec-btn');
    if (!container) return;

    if (!scan) {
        container.innerHTML = '';
        if (execBtn) execBtn.style.display = 'none';
        return;
    }
    if (scan.totalCount === 0) {
        container.innerHTML = `<div class="atb-note" style="color:#86efac;">扫描完成：未发现可清理的历史残留（已保护 ${scan.staleAlertFlags.protectedCount} 条在用放行标记）。</div>`;
        if (execBtn) execBtn.style.display = 'none';
        return;
    }

    const c1 = scan.legacyExtSettings;
    const c2 = scan.staleAlertFlags;
    const c3 = scan.legacyLocalStorageDrafts;
    const rows = [];
    if (c1.count > 0) {
        rows.push(`
            <label class="atb-cleaner-item">
                <input type="checkbox" id="atb-clean-cat-ext" checked>
                <span><b>旧插件残留设置</b> — ${c1.count} 项 / ${formatBytesCompact(c1.bytes)}<br>
                <span style="opacity:0.75;">${c1.items.map(x => x.key).join(', ')}</span></span>
            </label>`);
    }
    if (c2.count > 0) {
        rows.push(`
            <label class="atb-cleaner-item">
                <input type="checkbox" id="atb-clean-cat-alerts" checked>
                <span><b>过期 AlertWI / AlertRegex 标记</b> — ${c2.count} 项 / ${formatBytesCompact(c2.bytes)}（已保护 ${c2.protectedCount} 条）</span>
            </label>`);
    }
    if (c3.count > 0) {
        rows.push(`
            <label class="atb-cleaner-item">
                <input type="checkbox" id="atb-clean-cat-drafts" checked>
                <span><b>旧插件本地草稿缓存</b> — ${c3.count} 项 / ${formatBytesCompact(c3.bytes)}</span>
            </label>`);
    }
    rows.push(`<div class="atb-note" style="color:#bae6fd;">合计可释放：${scan.totalCount} 项，约 ${formatBytesCompact(scan.totalBytes)}。</div>`);
    container.innerHTML = rows.join('');
    if (execBtn) execBtn.style.display = '';
}

export function syncSettingsUi() {
    if (typeof document === 'undefined' || !document.getElementById('atb-settings')) return;
    const s = getSettings();

    for (const [sel, key] of BOOL_BINDINGS) {
        const el = document.querySelector(sel);
        if (el instanceof HTMLInputElement) el.checked = Boolean(s[key]);
    }

    const retryInput = document.getElementById('atb2-manual-retry-max');
    if (retryInput instanceof HTMLInputElement) {
        retryInput.value = String(s.manualRetryMax);
    }

    const barPill = document.getElementById('atb-drawer-pill');
    if (barPill) {
        const enabled = s.masterEnabled !== false;
        barPill.textContent = enabled ? '已加速 · v2' : '已停用';
        barPill.classList.toggle('is-paused', !enabled);
    }

    const banner = document.getElementById('atb-conflict-banner');
    if (banner) {
        const { hasMfi, hasBaibai } = detectLegacyPluginConflicts();
        if (hasMfi || hasBaibai) {
            const names = [];
            if (hasMfi) names.push('移动端优化小工具 (Mobile-Focus-Interceptor)');
            if (hasBaibai) names.push('柏宝箱 (ST-BaiBai-Tools)');
            banner.textContent = `检测到同类旧插件仍在运行：${names.join('、')}。建议在扩展管理中停用或卸载它们，避免重复拦截 focus / fetch / slideToggle。`;
            banner.style.display = 'block';
        } else {
            banner.style.display = 'none';
        }
    }
}

function bindSettingsEvents() {
    const root = document.getElementById('atb-settings');
    if (!root) return;

    const triggerSync = () => {
        saveSettings();
        syncSettingsUi();
        if (typeof _onSyncCb === 'function') _onSyncCb();
    };

    for (const [sel, key] of BOOL_BINDINGS) {
        const el = root.querySelector(sel);
        if (!(el instanceof HTMLInputElement)) continue;
        el.addEventListener('change', () => {
            const s = getSettings();
            s[key] = Boolean(el.checked);
            triggerSync();
        });
    }

    const retryInput = root.querySelector('#atb2-manual-retry-max');
    if (retryInput instanceof HTMLInputElement) {
        retryInput.addEventListener('change', () => {
            const s = getSettings();
            s.manualRetryMax = clampInt(retryInput.value, 1, 8, DEFAULTS.manualRetryMax);
            triggerSync();
        });
    }

    root.querySelector('#atb-cleaner-scan-btn')?.addEventListener('click', () => {
        _lastScanResult = scanCleanableResidue();
        renderCleanerScanResults(_lastScanResult);
    });

    root.querySelector('#atb-cleaner-exec-btn')?.addEventListener('click', () => {
        if (!_lastScanResult || _lastScanResult.totalCount === 0) return;
        const selection = {
            legacyExtSettings: Boolean(document.getElementById('atb-clean-cat-ext')?.checked),
            staleAlertFlags: Boolean(document.getElementById('atb-clean-cat-alerts')?.checked),
            legacyLocalStorageDrafts: Boolean(document.getElementById('atb-clean-cat-drafts')?.checked),
        };
        if (!selection.legacyExtSettings && !selection.staleAlertFlags && !selection.legacyLocalStorageDrafts) {
            globalThis.toastr?.warning?.('请至少勾选一个要清理的分项', TOASTR_TITLE);
            return;
        }
        const ok = typeof globalThis.confirm === 'function'
            ? globalThis.confirm('确认清理已勾选的历史残留配置？在用角色卡与当前预设的放行标记不会被删除。')
            : true;
        if (!ok) return;

        const res = executeResidueCleanup(getCtx(), globalThis.localStorage, selection, saveSettings);
        globalThis.toastr?.success?.(
            `清理完成：已移除 ${res.removedCount} 项，释放约 ${formatBytesCompact(res.freedBytes)}`,
            TOASTR_TITLE,
        );
        _lastScanResult = scanCleanableResidue();
        renderCleanerScanResults(_lastScanResult);
    });
}

export function ensureSettingsPanel() {
    if (typeof document === 'undefined') return false;
    if (document.getElementById('atb-settings')) {
        syncSettingsUi();
        return true;
    }
    const container = document.getElementById('extensions_settings') || document.getElementById('extensions_settings2');
    if (!container) return false;

    container.insertAdjacentHTML('beforeend', buildSettingsHtml());
    bindSettingsEvents();
    syncSettingsUi();
    return true;
}

export function removeSettingsPanel() {
    if (_panelObserver) {
        _panelObserver.disconnect();
        _panelObserver = null;
    }
    if (typeof document !== 'undefined') {
        document.getElementById('atb-settings')?.remove();
    }
}

export function initSettings(onSync) {
    _onSyncCb = onSync;
    getSettings();
    if (ensureSettingsPanel()) return;

    if (_panelObserver) {
        _panelObserver.disconnect();
        _panelObserver = null;
    }
    const holder = document.getElementById('extensions_settings') || document.getElementById('rm_extensions_block');
    if (holder && typeof MutationObserver === 'function') {
        _panelObserver = new MutationObserver(() => {
            if (ensureSettingsPanel()) {
                _panelObserver.disconnect();
                _panelObserver = null;
            }
        });
        _panelObserver.observe(holder, { childList: true });
    }
}
