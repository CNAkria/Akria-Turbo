/**
 * @file Akria-Turbo/index.js
 * @description Main orchestrator for 📦 CN的Akria极速引擎 (Akria-Turbo v1.0.0).
 *              Coordinates 5 fully decoupled, sandboxed frontend turbo module groups
 *              with clean onEnable / onDisable / onClean SillyTavern lifecycle hooks.
 */

'use strict';

import {
    EXT_VERSION,
    getSettings,
    saveSettings,
    initSettings,
    ensureSettingsPanel,
    removeSettingsPanel,
    syncSettingsUi,
} from './settings.js';
import { syncCoreDrawerTurbo, deactivateCoreDrawerTurbo }       from './core-drawer-turbo.js';
import { syncPresetRegexTurbo, deactivatePresetRegexTurbo }     from './preset-regex-turbo.js';
import { syncWorldInfoTurbo, deactivateWorldInfoTurbo }         from './worldinfo-turbo.js';
import { syncMobileKeyboardGuard, deactivateMobileKeyboardGuard } from './mobile-keyboard-guard.js';
import { syncChatEditTurbo, deactivateChatEditTurbo }           from './chat-edit-turbo.js';
import { syncCleanerRuntime, deactivateCleanerRuntime }         from './cleaner.js';

let _initialized     = false;
let _disabledByHook  = false;
let _lifecycleEvents = [];
let _settleTimers    = [];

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

    try { syncCoreDrawerTurbo(settings); } catch (err) { console.warn('[Akria-Turbo] coreDrawer sync error:', err); }
    try { syncPresetRegexTurbo(settings); } catch (err) { console.warn('[Akria-Turbo] presetRegex sync error:', err); }
    try { syncWorldInfoTurbo(settings); } catch (err) { console.warn('[Akria-Turbo] worldInfo sync error:', err); }
    try { syncMobileKeyboardGuard(settings); } catch (err) { console.warn('[Akria-Turbo] mobileKb sync error:', err); }
    try { syncChatEditTurbo(settings, saveSettings); } catch (err) { console.warn('[Akria-Turbo] chatEdit sync error:', err); }
    try { syncCleanerRuntime(settings); } catch (err) { console.warn('[Akria-Turbo] cleaner sync error:', err); }
}

function deactivateAllModules() {
    try { deactivateCoreDrawerTurbo(); } catch {}
    try { deactivatePresetRegexTurbo(); } catch {}
    try { deactivateWorldInfoTurbo(); } catch {}
    try { deactivateMobileKeyboardGuard(); } catch {}
    try { deactivateChatEditTurbo(); } catch {}
    try { deactivateCleanerRuntime(); } catch {}
}

function fullResyncFromHost() {
    if (_disabledByHook) return;
    bindHostLifecycleEvents();
    ensureSettingsPanel();
    syncSettingsUi();
    syncAllModules();
}

function bindHostLifecycleEvents() {
    if (_lifecycleEvents.length > 0) return;
    const ctx = getCtx();
    const es = ctx?.eventSource;
    const et = ctx?.event_types || ctx?.eventTypes;
    if (!es || !et) return;

    const events = [
        et.APP_READY,
        et.SETTINGS_LOADED_AFTER,
    ].filter(Boolean);

    for (const ev of events) {
        const fn = () => fullResyncFromHost();
        es.on(ev, fn);
        _lifecycleEvents.push({ es, ev, fn });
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
    for (const ms of [200, 900, 2200]) {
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
    console.log(`[Akria-Turbo] 📦 CN的Akria极速引擎 v${EXT_VERSION} initialized`);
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
