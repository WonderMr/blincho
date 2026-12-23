import { initializeStatisticsPersistence, flushStatistics } from './statisticsPersistence';
import { gatherLegacyHistory } from './historyTransfer';
import { createHistoryRecovery } from './historyRecovery';
import type { HistoryStartupResult } from './historyRecovery';
import { TimerSession, PresenceReason } from './timerSession';
import type { AppSettings, ActivitySpan, MeetingSpan } from '../types';
import type {} from './notifications';
import type { UpdateState } from './updates';
import { installWindowDrag } from './windowDrag';

export interface NativeTimerSnapshot {
  totalMs: number; remainingMs: number; manualPaused: boolean; breakActive: boolean;
  exercising: boolean; expiryPending: boolean; version: number; reasons: PresenceReason[];
  absenceReset?: { epoch: number; remainingMs: number } | null;
  absentSince: number | null; absenceEpoch: number; idleSeconds: number; locked: boolean; suspended: boolean;
  meetingPostponedEpoch?: number; meetingResumedEpoch?: number; breakElapsed: boolean; breakEndAt?: number | null; focusByDate: Record<string, number>; tickCount: number;
  meetingWarningEpoch?: number;
  meetingWarningEndAt?: number | null;
  meetingWarningRequired?: boolean;
  meetingWarningReady?: boolean;
  meetingRemindersPaused?: boolean;
  meetingResumeToken?: number | null;
  meetingBreakCancellable?: boolean;
  meetingBreakCancelledEpoch?: number;
  meetingPauseEndedEpoch?: number;
  activitySpans?: ActivitySpan[];
  meetingSpans?: MeetingSpan[];
  meetingApplications?: string[];
  meetingHistoryEpoch?: number;
  presenceEpoch?: number;
  liveMeetingEnabled?: boolean;
  liveMeetingStatus?: { inMeeting: boolean; supported: boolean; applications: string[] } | null;
}
interface TauriGlobal {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
  event: { listen<T>(event: string, callback: (event: { payload: T }) => void): Promise<() => void> };
  window: { getCurrentWindow(): { startDragging(): Promise<void> } };
}
declare global { interface Window { __TAURI__?: TauriGlobal } }
const frames = new Set<(snapshot: NativeTimerSnapshot) => void>();
const breaks = new Set<() => void>();
const quitHandlers = new Set<(quitting: boolean) => void | Promise<void>>();
let quitInFlight = false;
export function subscribeNativeQuit(callback: (quitting: boolean) => void | Promise<void>): () => void {
  quitHandlers.add(callback);
  return () => { quitHandlers.delete(callback); };
}
export async function requestNativeQuit(discard = false): Promise<void> {
  const api = window.__TAURI__;
  if (!api || quitInFlight) return;
  quitInFlight = true;
  try {
    if (!discard) {
      for (const callback of quitHandlers) await callback(true);
      await flushStatistics();
    }
    await api.core.invoke('statistics_finish_quit');
  } catch (error) {
    console.warn('Blincho: Could not save statistics before quitting:', error);
    for (const callback of quitHandlers) await callback(false);
    throw error;
  } finally { quitInFlight = false; }
}
const updateListeners = new Set<(state: UpdateState) => void>();
let latest: NativeTimerSnapshot | null = null;
let commandQueue = Promise.resolve();
let bridgeInitialization: Promise<void> | undefined;
let historyRecovery: ReturnType<typeof createHistoryRecovery> | undefined;

export class NativeTimerSession extends TimerSession {
  /** Advance only the renderer timestamp; the native timer owns countdown progress. */
  advance(now: number): boolean { this.lastUpdated = now; return false; }
  /** Discard renderer activity so native observations cannot be recorded twice. */
  drainActivity(): ActivitySpan[] { super.drainActivity(); return []; }
}
/** Report whether the Tauri runtime owns this page's timer. */
export function hasNativeTimer(): boolean { return !!window.__TAURI__; }
/** Subscribe to native snapshots and return the subscription cleanup. */
export function subscribeNativeTimer(callback: (snapshot: NativeTimerSnapshot) => void): () => void {
  frames.add(callback); return () => frames.delete(callback);
}
/**
 * Serialize a captured timer/settings update with other native timer commands.
 * meetingBreakToken associates an automatic break with its cancellable meeting
 * resumption. Report a successful configuration to onConfigured; log failures.
 */
export function synchronizeNativeTimer(session: TimerSession, settings: AppSettings,
  onConfigured?: (snapshot: NativeTimerSnapshot) => void, meetingBreakToken: number | null = null): void {
  if (!window.__TAURI__) return;
  const input = { totalMs: session.totalMs, remainingMs: session.remainingMs, manualPaused: session.manualPaused,
    breakActive: session.breakActive, meetingBreakToken, exercising: session.exercising, expiryPending: session.expiryPending,
    version: session.version, breakSeconds: settings.breakSeconds, strictMode: settings.strictMode,
    idleEnabled: settings.idleDetectionEnabled, idleThresholdSeconds: settings.idleThresholdMinutes * 60,
    meetingEnabled: settings.meetingDetectionEnabled, meetingHistoryEnabled: settings.meetingHistoryEnabled,
    cameraLockEnabled: settings.cameraLockEnabled,
    enhancedPresenceEnabled: settings.enhancedPresenceEnabled,
    absenceLockEnabled: settings.absenceLockEnabled,
    autoTakeover: settings.autoTakeoverModal };
  commandQueue = commandQueue.then(async () => {
    latest = await window.__TAURI__!.core.invoke<NativeTimerSnapshot>('configure_timer', { input });
    onConfigured?.(latest);
  }).catch(error => console.warn('Blincho: Native timer update failed:', error));
}
/** Read a fresh native snapshot after every previously queued timer command has settled. */
export async function readNativeTimer(): Promise<NativeTimerSnapshot | null> {
  if (!window.__TAURI__) return null;
  await commandQueue;
  latest = await window.__TAURI__.core.invoke<NativeTimerSnapshot>('timer_snapshot');
  return latest;
}
/**
 * Defer the strict warning identified by timer version and warning epoch.
 * Accept 5, 10 or 15 minutes, or null to pause reminders until meeting end.
 * Return the native snapshot; reject unavailable-runtime, stale-action or IPC errors.
 */
export async function deferNativeMeetingBreak(version: number, warningEpoch: number, minutes: number | null): Promise<NativeTimerSnapshot> {
  if (!window.__TAURI__) throw new Error('Native meeting warning unavailable');
  const action = commandQueue.then(() => window.__TAURI__!.core.invoke<NativeTimerSnapshot>('defer_meeting_break', { version, warningEpoch, minutes }));
  commandQueue = action.then(snapshot => { latest = snapshot; }).catch(() => {});
  return action;
}
/**
 * Queue a reminder pause or resumption for the current meeting action token.
 * Return the native snapshot, including any associated break cancellation.
 * Reject unavailable-runtime, stale-token or IPC errors without blocking later commands.
 */
export async function setNativeMeetingRemindersPaused(token: number, paused: boolean): Promise<NativeTimerSnapshot> {
  if (!window.__TAURI__) throw new Error('Native meeting reminders unavailable');
  const action = commandQueue.then(() => window.__TAURI__!.core.invoke<NativeTimerSnapshot>('set_meeting_reminders_paused', { token, paused }));
  commandQueue = action.then(snapshot => { latest = snapshot; }).catch(() => {});
  return action;
}
/** Queue native history deletion after settings changes, preserving its consent boundary. */
export async function clearNativeMeetingHistory(): Promise<NativeTimerSnapshot | null> {
  if (!window.__TAURI__) return null;
  // Serialize with settings changes so a queued configuration cannot undo the boundary.
  const cleared = commandQueue.then(() => window.__TAURI__!.core.invoke<NativeTimerSnapshot>('clear_meeting_history'));
  commandQueue = cleared.then(snapshot => { latest = snapshot; }).catch(() => {});
  return cleared;
}
/** Install the desktop bridge once; allow another attempt after initialization fails. */
export function initializeTauriBridge(): Promise<void> {
  if (!window.__TAURI__) return Promise.resolve();
  if (!bridgeInitialization) bridgeInitialization = installTauriBridge().catch(error => { bridgeInitialization = undefined; throw error; });
  return bridgeInitialization;
}

/** Recover permitted legacy history once for the current local storage profile. */
export async function initializeTauriHistory(): Promise<void> {
  if (!window.__TAURI__) return;
  historyRecovery ??= createHistoryRecovery(localStorage, () => window.__TAURI__!.core.invoke('legacy_history'));
  const history = await historyRecovery.run();
  await initializeStatisticsPersistence(window.__TAURI__!.core.invoke);
  reportHistoryStartup(history);
}

export async function continueWithoutTauriHistory(): Promise<void> {
  if (!window.__TAURI__) return;
  historyRecovery ??= createHistoryRecovery(localStorage, () => window.__TAURI__!.core.invoke('legacy_history'));
  const history = await historyRecovery.continueWithoutHistory();
  await initializeStatisticsPersistence(window.__TAURI__!.core.invoke);
  reportHistoryStartup(history);
}

function reportHistoryStartup(history: HistoryStartupResult): void {
  // Diagnostics must not turn a successfully imported or explicitly skipped profile into a startup failure.
  try {
    void window.__TAURI__!.core.invoke('renderer_report', { report: { ready: true, history, entries: Object.keys(gatherLegacyHistory(localStorage)) } })
      .catch(error => console.warn('Blincho: History startup report failed:', error));
  } catch (error) { console.warn('Blincho: History startup report failed:', error); }
}

async function installTauriBridge(): Promise<void> {
  const api = window.__TAURI__;
  if (!api) return;
  const info = await api.core.invoke<{ platform: 'darwin' | 'win32' | 'linux'; edition?: 'app-store' | 'direct'; meetingDetectionSupported: boolean }>('desktop_info');
  const cameraGeneration = await api.core.invoke<number>('camera_activity_generation');
  let cameraRevision = 0;
  document.documentElement.dataset.platform = info.platform;
  document.documentElement.dataset.runtime = 'tauri';
  const command = (operation: string, flag?: boolean) => api.core.invoke<void>('desktop_command', { operation, flag: flag ?? null });
  window.desktopAPI = {
    isDesktop: true,
    platform: info.platform,
    edition: info.edition,
    meetingDetectionSupported: info.meetingDetectionSupported,
    configureLocalMcp: enabled => api.core.invoke('local_mcp_configure', { enabled }),
    getLocalMcpState: () => api.core.invoke('local_mcp_status'),
    publishLocalMcp: snapshot => api.core.invoke('local_mcp_publish', { snapshot }),
    takeLocalMcpCommands: () => api.core.invoke('local_mcp_take_commands'),
    checkMeetingActive: () => api.core.invoke('check_meeting_active'),
    requestNotificationPermission: () => api.core.invoke<boolean>('notification_permission'),
    showNotification: (title, body) => { void api.core.invoke('notification_send', {title, body}).catch(error => console.warn('Blincho: Notification failed:', error)); },
    flashWindow: () => { void api.core.invoke('attention').catch(error => console.warn('Blincho: Attention failed:', error)); },
    setLocale: locale => api.core.invoke('set_locale', { locale }),
    setCameraActivity: (active, label) => api.core.invoke('camera_activity_update', { input: { generation: cameraGeneration, revision: ++cameraRevision, active, label } }),
    setSymbioteBuild: mask => api.core.invoke('set_symbiote_build', { selection: { mask } }),
    syncSymbioteShortcut: (mask, name) => api.core.invoke('sync_symbiote_shortcut', { selection: { mask, name } }),
    createSymbioteShortcut: (mask, name) => api.core.invoke('create_symbiote_shortcut', { selection: { mask, name } }),
    getSymbioteShortcutStatus: () => api.core.invoke('symbiote_shortcut_status'),
    showSymbioteShortcut: () => api.core.invoke('show_symbiote_shortcut'),
    getUpdateState: () => api.core.invoke<UpdateState>('update_get_state'),
    setUpdatePolicy: policy => api.core.invoke<UpdateState>('update_set_policy', {policy}),
    checkForUpdates: () => api.core.invoke<UpdateState>('update_check'),
    downloadUpdate: version => api.core.invoke<UpdateState>('update_download', {version}),
    skipUpdate: version => api.core.invoke<UpdateState>('update_skip', {version}),
    onUpdateState: callback => { updateListeners.add(callback); return () => updateListeners.delete(callback); },
    openUpdateDownload: () => api.core.invoke<boolean>('update_open_download'),
    setAlwaysOnTop: flag => command('alwaysOnTop', flag), bringToFront: () => command('show-break'),
    setBreakFullscreen: flag => command('fullscreen', flag), minimizeToTray: () => command('hide'),
    setStrictLock: flag => command('strict', flag),
    getSystemIdleTime: async () => (await readNativeTimer())!.idleSeconds,
    getPowerState: async () => { const snapshot = (await readNativeTimer())!; return { locked: snapshot.locked, suspended: snapshot.suspended }; },
    ...(info.edition === 'app-store' ? {} : { lockComputer: () => api.core.invoke<boolean>('lock_computer') }),
    getPreferredLanguages: () => api.core.invoke<string[]>('preferred_languages'),
    onTriggerBreak: callback => { breaks.add(callback); return () => breaks.delete(callback); },
  };
  const unlisten: Array<() => void> = [];
  try {
    unlisten.push(await api.event.listen<NativeTimerSnapshot>('native-timer', event => {
      latest = event.payload;
      for (const callback of frames) callback(event.payload);
    }));
    unlisten.push(await api.event.listen<UpdateState>('update-state', event => { for (const callback of updateListeners) callback(event.payload); }));
    unlisten.push(await api.event.listen('trigger-break', () => { for (const callback of breaks) callback(); }));
    unlisten.push(await api.event.listen('statistics-before-quit', () => {
      // The error is presented by App's quit handler; keep native exit guarded.
      void requestNativeQuit().catch(() => {});
    }));
    await api.core.invoke('statistics_ready');
  } catch (error) {
    for (const unsubscribe of unlisten) unsubscribe();
    throw error;
  }
  document.addEventListener('click', event => {
    const anchor = (event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor || !anchor.href.startsWith('https:')) return;
    event.preventDefault();
    void api.core.invoke('open_external', {url:anchor.href}).catch(error => console.warn('Blincho: External link failed:', error));
  });
  installWindowDrag(document, () => api.window.getCurrentWindow().startDragging());
}
