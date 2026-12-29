/**
 * @file Akria-Turbo/settings.js
 * @description Isolated settings store (extensionSettings.akria_turbo) and modular
 *              settings drawer UI (`#atb-settings`) with conflict detection banner,
 *              per-feature toggles across 5 groups, floor-limit chips, and manual
 *              historical residue scanner/cleaner UI.
 */

'use strict';

import {
    scanCleanableResidue,
    executeResidueCleanup,
    formatBytesCompact,
} from './cleaner.js';

export const EXT_SETTINGS_KEY = 'akria_turbo';
export const EXT_VERSION      = '1.0.1';
const TOASTR_TITLE            = 'CN的极速引擎';

export const DEFAULTS = Object.freeze({
    schemaVersion:                    1,
    masterEnabled:                    true,

    // Group 1: Core Drawers, Presets & Regex
    drawerInstantCacheEnabled:        true,
    drawerFastRevealEnabled:          true,
    presetViewportVirtualizeEnabled:  true,
    presetDragTurboEnabled:           true,
    presetMobileWholeRowDragEnabled:  true,
    presetFastToggleEnabled:          true,
    presetFastSwitchEnabled:          true,
    presetCollapseLowFreqEnabled:     true,
    presetAutoSaveAfterEditEnabled:   true,
    regexQuickToggleEnabled:          true,

    // Group 2: WorldInfo
    worldInfoDrawerTurboEnabled:      true,
    worldInfoMobileLayoutEnabled:     true,
    worldInfoSearchReplaceEnabled:    true,

    // Group 3: Mobile Keyboard, Paste & Viewport Guard
    mobileFocusGuardEnabled:          true,
    pastePerformanceEnabled:          true,
    externalKeyboardFreezeEnabled:    true,
    innerUiKeyboardLockEnabled:       true,
    nativeHasCssFixEnabled:           true,
    chatKeyboardScanReductionEnabled: true,
    inputResizeGuardEnabled:          true,
    tokenCounterProgressiveEnabled:   true,

    // Group 4: Chat Loading, Loss Guard & Quick Edit
    smartFloorLimitEnabled:           true,
    initialLoadedFloors:              35,
    floorLimitMigrated:               false,
    chatOffscreenRenderEnabled:       true,
    chatLossMitigationEnabled:        true,
    doubleClickEditEnabled:           true,
    editBottomActionsEnabled:         true,
    editScrollGuardEnabled:           true,
    deleteThenQuickEditEnabled:       true,
    generateAutoRetryEnabled:         true,
    generateRetryMax:                 3,

    // Group 5: List Acceleration & Translate Save Guard
    fastChatFileListEnabled:          true,
    welcomeDirectOpenEnabled:         true,
    characterPanelTurboEnabled:       true,
    translateSaveGuardEnabled:        true,
});

const BOOL_BINDINGS = [
    ['#atb-master-enabled',          'masterEnabled'],
    ['#atb-drawer-cache',            'drawerInstantCacheEnabled'],
    ['#atb-drawer-reveal',           'drawerFastRevealEnabled'],
    ['#atb-preset-virt',             'presetViewportVirtualizeEnabled'],
    ['#atb-preset-drag',             'presetDragTurboEnabled'],
    ['#atb-preset-whole-row',        'presetMobileWholeRowDragEnabled'],
    ['#atb-preset-fast-toggle',      'presetFastToggleEnabled'],
    ['#atb-preset-fast-switch',      'presetFastSwitchEnabled'],
    ['#atb-preset-collapse-lowfreq', 'presetCollapseLowFreqEnabled'],
    ['#atb-preset-auto-save',        'presetAutoSaveAfterEditEnabled'],
    ['#atb-regex-quick-toggle',      'regexQuickToggleEnabled'],

    ['#atb-wi-drawer-turbo',         'worldInfoDrawerTurboEnabled'],
    ['#atb-wi-mobile-layout',        'worldInfoMobileLayoutEnabled'],
    ['#atb-wi-search-replace',       'worldInfoSearchReplaceEnabled'],

    ['#atb-kb-focus-guard',          'mobileFocusGuardEnabled'],
    ['#atb-kb-paste-perf',           'pastePerformanceEnabled'],
    ['#atb-kb-ext-freeze',           'externalKeyboardFreezeEnabled'],
    ['#atb-kb-inner-ui-lock',        'innerUiKeyboardLockEnabled'],
    ['#atb-kb-native-has',           'nativeHasCssFixEnabled'],
    ['#atb-kb-chat-scan',            'chatKeyboardScanReductionEnabled'],
    ['#atb-kb-input-resize',         'inputResizeGuardEnabled'],
    ['#atb-kb-token-prog',           'tokenCounterProgressiveEnabled'],

    ['#atb-chat-floor-limit',        'smartFloorLimitEnabled'],
    ['#atb-chat-offscreen',          'chatOffscreenRenderEnabled'],
    ['#atb-chat-loss-guard',         'chatLossMitigationEnabled'],
    ['#atb-chat-dblclick-edit',      'doubleClickEditEnabled'],
    ['#atb-chat-edit-bottom',        'editBottomActionsEnabled'],
    ['#atb-chat-edit-scroll',        'editScrollGuardEnabled'],
    ['#atb-chat-del-quick-edit',     'deleteThenQuickEditEnabled'],
    ['#atb-chat-auto-retry',         'generateAutoRetryEnabled'],

    ['#atb-list-chat-files',         'fastChatFileListEnabled'],
    ['#atb-list-welcome-direct',     'welcomeDirectOpenEnabled'],
    ['#atb-list-char-panel',         'characterPanelTurboEnabled'],
    ['#atb-list-translate-guard',    'translateSaveGuardEnabled'],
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
    if (!ctx.extensionSettings[EXT_SETTINGS_KEY] || typeof ctx.extensionSettings[EXT_SETTINGS_KEY] !== 'object') {
        ctx.extensionSettings[EXT_SETTINGS_KEY] = { ...DEFAULTS };
    }
    const s = ctx.extensionSettings[EXT_SETTINGS_KEY];
    for (const [key, defVal] of Object.entries(DEFAULTS)) {
        if (s[key] === undefined) s[key] = defVal;
    }
    s.initialLoadedFloors = clampInt(s.initialLoadedFloors, 0, 300, DEFAULTS.initialLoadedFloors);
    s.generateRetryMax = clampInt(s.generateRetryMax, 1, 10, DEFAULTS.generateRetryMax);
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
                    <input type="checkbox" id="atb-master-enabled">
                    <span>启用 Akria 极速引擎（v${EXT_VERSION}）</span>
                </label>
            </div>

            <!-- 模块组 1：核心抽屉与预设本体秒开引擎 -->
            <details class="atb-group" open>
                <summary>⚡ 1. 核心抽屉、预设与正则秒开引擎</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb-drawer-cache', '顶层抽屉布局树常驻瞬开（#left-nav-panel / #WorldInfo / #right-nav-panel + 空闲静默预热）')}
                    ${renderCheckbox('atb-drawer-reveal', '面板与折叠区零重排快开瞬收（接管慢速 slideToggle，零 GPU clip-path）')}
                    ${renderCheckbox('atb-preset-virt', '预设列表视口绘制隔离（content-visibility: auto，拖拽时自动暂停保精度）')}
                    ${renderCheckbox('atb-preset-drag', '预设拖拽按需懒挂载 + 插入线防挤重排')}
                    ${renderCheckbox('atb-preset-whole-row', '手机端预设整行长按防误触拖拽（关闭则仅限左侧手柄拖拽）')}
                    ${renderCheckbox('atb-preset-fast-toggle', '预设条目开关与编辑局部刷新（避免整表销毁重建）')}
                    ${renderCheckbox('atb-preset-fast-switch', '切换预设快速刷新（手机立即收起选择器 + 空闲帧刷新 Token + 删后智能选邻项）')}
                    ${renderCheckbox('atb-preset-collapse-lowfreq', '预设界面低频参数块自动折叠（缩短面板布局高度）')}
                    ${renderCheckbox('atb-preset-auto-save', '保存预设条目后自动保存当前 OpenAI 预设')}
                    ${renderCheckbox('atb-regex-quick-toggle', '正则条目快速单条切换（原地更新，免整表 80+ 项重绘）')}
                </div>
            </details>

            <!-- 模块组 2：世界书抽屉加速、手机新布局与全书查找替换 -->
            <details class="atb-group">
                <summary>📚 2. 世界书抽屉加速、手机新布局与查找替换</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb-wi-drawer-turbo', '原版世界书抽屉防卡秒开（词条离屏隔离 + 零重排展开）')}
                    ${renderCheckbox('atb-wi-mobile-layout', '手机窄屏世界书卡片新布局（纯原生 DOM，关闭即 100% 恢复原样）')}
                    ${renderCheckbox('atb-wi-search-replace', '世界书全书查找与批量替换工具条（支持正则与标题同步持久化）')}
                </div>
            </details>

            <!-- 模块组 3：移动端键盘、长粘贴与视口稳定锁 -->
            <details class="atb-group">
                <summary>📱 3. 移动端键盘、长粘贴与视口稳定锁</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb-kb-focus-guard', '防止程序自动聚焦弹出软键盘（仅主动点按输入框时允许）')}
                    ${renderCheckbox('atb-kb-paste-perf', '移动端长文本分段粘贴合并渲染防卡死')}
                    ${renderCheckbox('atb-kb-ext-freeze', 'Android 外部小窗/浮窗键盘呼出时冻结主视口防顶起')}
                    ${renderCheckbox('atb-kb-inner-ui-lock', '世界书/设置/弹窗内输入时锁定底层聊天区免重排')}
                    ${renderCheckbox('atb-kb-native-has', '修复酒馆主样式表 :has() 全局样式失效引发的键盘卡顿')}
                    ${renderCheckbox('atb-kb-chat-scan', '减少进卡时历史楼层焦点扫描开销')}
                    ${renderCheckbox('atb-kb-input-resize', '主输入框 resize 布局测量逐帧合流节流')}
                    ${renderCheckbox('atb-kb-token-prog', 'Token 计数器大文本分词高亮逐帧分段渲染防假死')}
                </div>
            </details>

            <!-- 模块组 4：聊天加载档位、防丢保护与快捷编辑 -->
            <details class="atb-group">
                <summary>💬 4. 聊天加载档位、防丢保护与快捷编辑</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb-chat-floor-limit', '智能初始加载楼层数（首次运行自动解锁旧版 10 楼死锁为 35 楼）')}
                    <div class="atb-sub-row">
                        <span>初始加载楼层：</span>
                        <input type="number" id="atb-chat-floor-input" class="text_pole atb-num-input" min="0" max="300" step="1">
                        <button type="button" class="atb-chip-btn" data-atb-floor="20">20</button>
                        <button type="button" class="atb-chip-btn" data-atb-floor="35">35</button>
                        <button type="button" class="atb-chip-btn" data-atb-floor="50">50</button>
                        <button type="button" class="atb-chip-btn" data-atb-floor="80">80</button>
                        <button type="button" class="atb-chip-btn" data-atb-floor="0">全部</button>
                    </div>
                    ${renderCheckbox('atb-chat-offscreen', '历史旧楼层离屏绘制隔离与滚动锚定（始终排除末 4 楼、流式与编辑态）')}
                    ${renderCheckbox('atb-chat-loss-guard', '防重载丢失聊天内存保护（重载偶发变单条问候语时自动内存恢复）')}
                    ${renderCheckbox('atb-chat-dblclick-edit', '双击 / 手机双点消息气泡快速编辑（自动排除滑动/链接/按钮与 Sigea 气泡）')}
                    ${renderCheckbox('atb-chat-edit-bottom', '编辑楼层底部附加「确认保存 / 取消」大热区按钮')}
                    ${renderCheckbox('atb-chat-edit-scroll', '手机编辑楼层时抑制键盘挤压自动滚走编辑框')}
                    ${renderCheckbox('atb-chat-del-quick-edit', '删楼后快速编辑 + 发送/继续/重生成前自动提交未关编辑框')}
                    ${renderCheckbox('atb-chat-auto-retry', '主聊天 5xx / 429 / 断网自动递增退避重发（绝不重试 quiet，点停止立即取消）')}
                    <div class="atb-sub-row">
                        <span>最大自动重试次数（1~10）：</span>
                        <input type="number" id="atb-chat-retry-max" class="text_pole atb-num-input" min="1" max="10" step="1">
                    </div>
                </div>
            </details>

            <!-- 模块组 5：列表提速与历史配置垃圾清理器 -->
            <details class="atb-group">
                <summary>🧹 5. 列表提速与历史残留配置清理器</summary>
                <div class="atb-group-body">
                    ${renderCheckbox('atb-list-chat-files', '管理聊天文件弹窗离屏隔离 + 关闭自动清空列表 DOM 释放内存')}
                    ${renderCheckbox('atb-list-welcome-direct', '欢迎页点击最近聊天直开目标文件（减少二次渲染）')}
                    ${renderCheckbox('atb-list-char-panel', '角色面板中文拼音防抖 + 头像缩略图懒加载 + 收藏栏缓存')}
                    ${renderCheckbox('atb-list-translate-guard', '自动翻译关闭且无缓存时跳过翻译扩展在 MESSAGE_UPDATED 中的无效保存')}

                    <div class="atb-cleaner-box">
                        <div style="font-weight:700;font-size:0.86em;">🧹 历史残留配置与缓存清理器（仅手动扫描并勾选确认后执行）</div>
                        <div class="atb-note">只读扫描旧优化插件配置、已删除角色/预设的过期 AlertWI/AlertRegex 标记及旧草稿缓存；严格保护当前在用角色卡与当前预设的放行标记。</div>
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
        container.innerHTML = `<div class="atb-note" style="color:#86efac;">扫描完成：未发现可清理的历史残留（已保护 ${scan.staleAlertFlags.protectedCount} 条在用角色/预设放行标记）。</div>`;
        if (execBtn) execBtn.style.display = 'none';
        return;
    }

    const c1 = scan.legacyExtSettings;
    const c2 = scan.staleAlertFlags;
    const c3 = scan.legacyLocalStorageDrafts;

    const rows = [];
    if (c1.count > 0) {
        const extra = c1.baiBaiRegexGroupsCount > 0 ? `（含 ${c1.baiBaiRegexGroupsCount} 条旧卡 regexListGroups）` : '';
        rows.push(`
            <label class="atb-cleaner-item">
                <input type="checkbox" id="atb-clean-cat-ext" checked>
                <span><b>分项 1：旧优化插件残留设置</b> — ${c1.count} 项 / ${formatBytesCompact(c1.bytes)}${extra}<br>
                <span style="opacity:0.75;">${c1.items.map(x => x.key).join(', ')}</span></span>
            </label>`);
    }
    if (c2.count > 0) {
        rows.push(`
            <label class="atb-cleaner-item">
                <input type="checkbox" id="atb-clean-cat-alerts" checked>
                <span><b>分项 2：已失效的历史 AlertWI / AlertRegex 标记</b> — ${c2.count} 项 / ${formatBytesCompact(c2.bytes)}<br>
                <span style="opacity:0.75;">已自动保护当前在用角色/预设放行标记 ${c2.protectedCount} 条，绝不误删</span></span>
            </label>`);
    }
    if (c3.count > 0) {
        rows.push(`
            <label class="atb-cleaner-item">
                <input type="checkbox" id="atb-clean-cat-drafts" checked>
                <span><b>分项 3：闲置旧插件本地草稿缓存</b> — ${c3.count} 项 / ${formatBytesCompact(c3.bytes)}<br>
                <span style="opacity:0.75;">${c3.items.map(x => x.key).join(', ')}</span></span>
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

    const floorInput = document.getElementById('atb-chat-floor-input');
    if (floorInput instanceof HTMLInputElement) {
        floorInput.value = String(s.initialLoadedFloors);
    }
    for (const chip of document.querySelectorAll('#atb-settings .atb-chip-btn[data-atb-floor]')) {
        chip.classList.toggle('is-active', Number(chip.getAttribute('data-atb-floor')) === s.initialLoadedFloors);
    }

    const retryInput = document.getElementById('atb-chat-retry-max');
    if (retryInput instanceof HTMLInputElement) {
        retryInput.value = String(s.generateRetryMax);
    }

    const barPill = document.getElementById('atb-drawer-pill');
    if (barPill) {
        const enabled = Boolean(s.enabled);
        barPill.textContent = enabled ? '已加速 · 全速' : '已停用';
        barPill.classList.toggle('is-paused', !enabled);
    }

    // Conflict banner detection
    const banner = document.getElementById('atb-conflict-banner');
    if (banner) {
        const { hasMfi, hasBaibai } = detectLegacyPluginConflicts();
        if (hasMfi || hasBaibai) {
            const names = [];
            if (hasMfi) names.push('移动端优化小工具 (Mobile-Focus-Interceptor)');
            if (hasBaibai) names.push('柏宝箱 (baiBaiToolkit)');
            banner.textContent = `检测到旧版优化插件仍在运行：${names.join('、')}。本引擎已整合其全部纯前端极速能力，建议在扩展管理中禁用或卸载旧插件，避免重复拦截。`;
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

    const floorInput = root.querySelector('#atb-chat-floor-input');
    if (floorInput instanceof HTMLInputElement) {
        floorInput.addEventListener('change', () => {
            const s = getSettings();
            s.initialLoadedFloors = clampInt(floorInput.value, 0, 300, DEFAULTS.initialLoadedFloors);
            triggerSync();
        });
    }
    for (const chip of root.querySelectorAll('.atb-chip-btn[data-atb-floor]')) {
        chip.addEventListener('click', () => {
            const s = getSettings();
            s.initialLoadedFloors = clampInt(chip.getAttribute('data-atb-floor'), 0, 300, 35);
            triggerSync();
        });
    }

    const retryInput = root.querySelector('#atb-chat-retry-max');
    if (retryInput instanceof HTMLInputElement) {
        retryInput.addEventListener('change', () => {
            const s = getSettings();
            s.generateRetryMax = clampInt(retryInput.value, 1, 10, DEFAULTS.generateRetryMax);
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
            ? globalThis.confirm('确认清理已勾选的历史残留配置与缓存？当前在用角色卡与当前预设的放行标记不会被删除。')
            : true;
        if (!ok) return;

        const res = executeResidueCleanup(getCtx(), globalThis.localStorage, selection, saveSettings);
        globalThis.toastr?.success?.(
            `清理完成：已移除 ${res.removedCount} 项历史残留，释放约 ${formatBytesCompact(res.freedBytes)}`,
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

    const wrap = document.createElement('div');
    wrap.innerHTML = buildSettingsHtml().trim();
    const panel = wrap.firstElementChild;
    if (!panel) return false;
    container.appendChild(panel);
    bindSettingsEvents();
    syncSettingsUi();
    return true;
}

export function removeSettingsPanel() {
    if (_panelObserver) {
        _panelObserver.disconnect();
        _panelObserver = null;
    }
    _lastScanResult = null;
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
    if (typeof document !== 'undefined' && document.body && typeof MutationObserver === 'function') {
        _panelObserver = new MutationObserver(() => {
            if (ensureSettingsPanel()) {
                _panelObserver.disconnect();
                _panelObserver = null;
            }
        });
        _panelObserver.observe(document.body, { childList: true, subtree: true });
    }
}
