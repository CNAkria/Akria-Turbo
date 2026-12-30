/**
 * @file Akria-Turbo/index.js
 * @description Main orchestrator for ⚡ CN的极速引擎 (Akria-Turbo v2.0.0 — Lean Benchmarked Rewrite).
 *              Strictly scoped to empirically verified Luker 2.8.0 mobile bottlenecks:
 *              - Zero #chat content-visibility / contain rules (eliminates blank-text scrolling bug)
 *              - Zero permanent non-passive pointermove listeners on document
 *              - Zero document.body full-subtree MutationObservers or Node.prototype patches
 *              - Zero synchronous full-chat deep clones or forced open closedDrawers
 */

'use strict';

import {
    EXT_VERSION,
    getSettings,
    initSettings,
    ensureSettingsPanel,
    removeSettingsPanel,
    syncSettingsUi,
} from './settings.js';
import { syncMobileCore, deactivateMobileCore } from './mobile-core.js';
import { syncUiSpeed, deactivateUiSpeed }       from './ui-speed.js';
import { syncDailyTools, deactivateDailyTools } from './daily-tools.js';

let _initialized          = false;
let _disabledByHook       = false;
let _lifecycleEvents      = [];
let _bindingLifecycle     = false;
let _settleTimers         = [];

function getCtx() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

function clearSettleTimers() {
    for (const id of _settleTimers) globalThis.clearTimeout(id);
    _settleTimers = [];
}

function syncAllModules() {
    if (_disabledByHook) return;
    const settings = getSettings();
    if (settings.masterEnabled === false) {
        deactivateAllModules();
        return;
    }
    try { syncMobileCore(settings); } catch (err) { console.warn('[Akria-Turbo] mobileCore error:', err); }
    try { syncUiSpeed(settings); } catch (err) { console.warn('[Akria-Turbo] uiSpeed error:', err); }
    try { syncDailyTools(settings); } catch (err) { console.warn('[Akria-Turbo] dailyTools error:', err); }
}

function deactivateAllModules() {
    try { deactivateMobileCore(); } catch {}
    try { deactivateUiSpeed(); } catch {}
    try { deactivateDailyTools(); } catch {}
}

function fullResyncFromHost() {
    if (_disabledByHook) return;
    bindHostLifecycleEvents();
    ensureSettingsPanel();
    syncSettingsUi();
    syncAllModules();
}

function bindHostLifecycleEvents() {
    if (_lifecycleEvents.length > 0 || _bindingLifecycle) return;
    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (!es || !et) return;

    // Guard against SillyTavern/Luker sticky APP_READY synchronous replay during hot onEnable()
    _bindingLifecycle = true;
    try {
        for (const ev of [et.APP_READY, et.SETTINGS_LOADED_AFTER].filter(Boolean)) {
            const fn = () => {
                if (_bindingLifecycle) return;
                fullResyncFromHost();
            };
            _lifecycleEvents.push({ es, ev, fn });
            es.on(ev, fn);
        }
    } finally {
        _bindingLifecycle = false;
    }
}

function unbindHostLifecycleEvents() {
    for (const { es, ev, fn } of _lifecycleEvents) {
        try {
            es.removeListener?.(ev, fn);
            es.off?.(ev, fn);
        } catch {}
    }
    _lifecycleEvents = [];
}

function scheduleStartupSettle() {
    clearSettleTimers();
    for (const ms of [250, 1200]) {
        _settleTimers.push(globalThis.setTimeout(() => {
            if (!_disabledByHook) fullResyncFromHost();
        }, ms));
    }
}

function bootstrap() {
    _disabledByHook = false;
    if (_initialized) {
        fullResyncFromHost();
        return;
    }
    _initialized = true;

    initSettings(() => syncAllModules());
    bindHostLifecycleEvents();
    syncAllModules();
    scheduleStartupSettle();
    console.log(`[Akria-Turbo] ⚡ CN的极速引擎 v${EXT_VERSION} initialized (lean rewrite)`);
}

export function onEnable() {
    _disabledByHook = false;
    if (!_initialized) {
        bootstrap();
        return;
    }
    fullResyncFromHost();
}

export function onDisable() {
    _disabledByHook = true;
    clearSettleTimers();
    unbindHostLifecycleEvents();
    deactivateAllModules();
}

export function onClean() {
    onDisable();
    removeSettingsPanel();
    _initialized = false;
}

if (typeof globalThis.jQuery === 'function') {
    globalThis.jQuery(() => bootstrap());
} else if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => bootstrap(), { once: true });
    } else {
        bootstrap();
    }
}
