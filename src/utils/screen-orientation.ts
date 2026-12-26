export type GameOrientation = "portrait" | "landscape";

export function isMobileViewport(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
  const hasTouch =
    "ontouchstart" in window || (navigator?.maxTouchPoints ?? 0) > 0;
  return (
    coarse ||
    (hasTouch && Math.min(window.innerWidth, window.innerHeight) <= 900)
  );
}

export function getCurrentViewportOrientation(): GameOrientation {
  if (typeof window === "undefined") return "landscape";
  return window.innerHeight > window.innerWidth ? "portrait" : "landscape";
}

export async function lockScreenOrientation(
  target: GameOrientation,
): Promise<boolean> {
  try {
    const orientation = window.screen?.orientation as
      | (ScreenOrientation & { lock?: (o: string) => Promise<void> })
      | undefined;
    if (orientation && typeof orientation.lock === "function") {
      await orientation.lock(target);
      return true;
    }
  } catch {
    // Requires fullscreen on Android Chrome, or unsupported on iOS Safari
  }
  return false;
}

export function unlockScreenOrientation(): void {
  try {
    const orientation = window.screen?.orientation as
      | (ScreenOrientation & { unlock?: () => void })
      | undefined;
    orientation?.unlock?.();
  } catch {
    // Ignore
  }
}

/**
 * Request fullscreen + lock screen orientation.
 * Calling this directly inside a click/tap handler preserves the user gesture
 * required by Android Chrome for fullscreen + orientation.lock().
 */
export async function enterFullscreenAndLock(
  target: GameOrientation,
): Promise<{ fullscreen: boolean; locked: boolean }> {
  let fullscreen = Boolean(document.fullscreenElement);
  if (!fullscreen) {
    try {
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (typeof el.requestFullscreen === "function") {
        await el.requestFullscreen();
        fullscreen = true;
      } else if (typeof el.webkitRequestFullscreen === "function") {
        await Promise.resolve(el.webkitRequestFullscreen());
        fullscreen = Boolean(document.fullscreenElement);
      }
    } catch {
      fullscreen = false;
    }
  }
  const locked = await lockScreenOrientation(target);
  return { fullscreen, locked };
}
