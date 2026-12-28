import { useSyncExternalStore } from 'react';

export type PowerState = 'active' | 'background' | 'paused';

export interface DesktopPowerState {
  occluded?: boolean;
  minimized?: boolean;
  focused?: boolean;
  visible?: boolean;
}

export interface PowerStateInput {
  documentHidden: boolean;
  documentHasFocus?: boolean;
  desktop?: DesktopPowerState | null;
}

declare global {
  interface Window {
    __crossnodeDesktopPowerState?: DesktopPowerState;
  }
}

/**
 * Resolves the workbench power tier from document visibility, focus, and optional
 * desktop shell occlusion/minimize state (absent in regular browsers).
 */
export function resolvePowerState(input: PowerStateInput): PowerState {
  const desktop = input.desktop;
  if (
    input.documentHidden === true ||
    desktop?.occluded === true ||
    desktop?.minimized === true ||
    desktop?.visible === false
  ) {
    return 'paused';
  }
  const focused =
    desktop && typeof desktop.focused === 'boolean'
      ? desktop.focused
      : input.documentHasFocus !== false;
  return focused ? 'active' : 'background';
}

function readCurrentPowerState(desktopOverride?: DesktopPowerState | null): PowerState {
  if (typeof document === 'undefined') return 'active';
  const desktop =
    desktopOverride !== undefined
      ? desktopOverride
      : typeof window !== 'undefined'
        ? window.__crossnodeDesktopPowerState
        : undefined;
  return resolvePowerState({
    documentHidden: document.hidden === true,
    documentHasFocus: typeof document.hasFocus === 'function' ? document.hasFocus() : true,
    desktop: desktop ?? null,
  });
}

let currentState: PowerState = readCurrentPowerState();
const listeners = new Set<() => void>();
let lifecycleCleanup: (() => void) | null = null;

function setSvgAnimationPlayback(paused: boolean) {
  if (typeof document === 'undefined') return;
  for (const svg of document.querySelectorAll('svg')) {
    const animatable = svg as SVGSVGElement & {
      pauseAnimations?: () => void;
      unpauseAnimations?: () => void;
    };
    try {
      if (paused) animatable.pauseAnimations?.();
      else animatable.unpauseAnimations?.();
    } catch {
      // Non-SMIL or detached SVGs may throw in some engines; ignore safely.
    }
  }
}

function setAvatarVideoPlayback(paused: boolean) {
  if (typeof document === 'undefined') return;
  for (const video of document.querySelectorAll<HTMLVideoElement>('.character-video video')) {
    try {
      if (paused) {
        if (!video.paused) {
          video.dataset.powerPausedVideo = '1';
          video.pause();
        }
      } else if (video.dataset.powerPausedVideo === '1') {
        delete video.dataset.powerPausedVideo;
        if (video.isConnected && video.hasAttribute('src')) {
          void video.play().catch(() => {});
        }
      }
    } catch {
      // Ignore detached or non-playable media elements.
    }
  }
}

function applyState(next: PowerState) {
  const prev = currentState;
  currentState = next;
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.powerState = next;
    if (next === 'paused') root.dataset.powerPaused = 'true';
    else delete root.dataset.powerPaused;
  }
  if (prev !== next) {
    if (next === 'paused') setSvgAnimationPlayback(true);
    else if (prev === 'paused') setSvgAnimationPlayback(false);
    if (next !== 'active') setAvatarVideoPlayback(true);
    else if (prev !== 'active') setAvatarVideoPlayback(false);
    for (const listener of listeners) listener();
  }
}

export function getPowerState(): PowerState {
  if (lifecycleCleanup) return currentState;
  return readCurrentPowerState();
}

export function isPowerPaused(): boolean {
  return getPowerState() === 'paused';
}

export function isPowerBackground(): boolean {
  return getPowerState() === 'background';
}

export function subscribePowerState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePowerState(): PowerState {
  return useSyncExternalStore(subscribePowerState, getPowerState, () => 'active');
}

/**
 * Installs global visibility, focus, and desktop power listeners and keeps
 * `<html data-power-state>` / `<html data-power-paused>` synchronized.
 */
export function initPowerLifecycle(): () => void {
  if (lifecycleCleanup) return lifecycleCleanup;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  const sync = (desktopOverride?: DesktopPowerState | null) => {
    applyState(readCurrentPowerState(desktopOverride));
  };
  const onVisibility = () => sync();
  const onFocus = () => sync();
  const onBlur = () => sync();
  const onDesktopPower = (event: Event) => {
    const detail = (event as CustomEvent<DesktopPowerState>).detail;
    if (detail && typeof detail === 'object') {
      window.__crossnodeDesktopPowerState = {
        ...window.__crossnodeDesktopPowerState,
        ...detail,
      };
    }
    sync(window.__crossnodeDesktopPowerState ?? detail ?? null);
  };

  sync();
  if (currentState === 'paused') setSvgAnimationPlayback(true);
  if (currentState !== 'active') setAvatarVideoPlayback(true);

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  window.addEventListener('crossnode:desktop-power', onDesktopPower);

  const cleanup = () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('crossnode:desktop-power', onDesktopPower);
    if (lifecycleCleanup === cleanup) lifecycleCleanup = null;
  };
  lifecycleCleanup = cleanup;
  return cleanup;
}
