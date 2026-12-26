import { useCallback, useEffect, useRef, useState } from "preact/hooks";

export type ArcadeButtonId =
  | "up"
  | "down"
  | "left"
  | "right"
  | "b"
  | "a"
  | "y"
  | "x"
  | "l"
  | "r"
  | "select"
  | "start";

export type TouchStickMode = "floating" | "dpad" | "fixed";
export type TouchButtonLayout = 2 | 4 | 6;
export type TouchPadScale = "sm" | "md" | "lg";

interface TouchPadSettings {
  stickMode: TouchStickMode;
  buttonLayout: TouchButtonLayout;
  scale: TouchPadScale;
  opacity: number; // 0.35 ~ 0.95
  haptics: boolean;
  showComboAndTurbo: boolean;
}

const TOUCH_SETTINGS_KEY = "web-mame-touchpad-v1";

const DEFAULT_SETTINGS: TouchPadSettings = {
  stickMode: "floating",
  buttonLayout: 4,
  scale: "md",
  opacity: 0.72,
  haptics: true,
  showComboAndTurbo: true,
};

function loadTouchSettings(): TouchPadSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(TOUCH_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<TouchPadSettings>;
    return {
      stickMode:
        parsed.stickMode === "floating" ||
        parsed.stickMode === "dpad" ||
        parsed.stickMode === "fixed"
          ? parsed.stickMode
          : DEFAULT_SETTINGS.stickMode,
      buttonLayout:
        parsed.buttonLayout === 2 ||
        parsed.buttonLayout === 4 ||
        parsed.buttonLayout === 6
          ? parsed.buttonLayout
          : DEFAULT_SETTINGS.buttonLayout,
      scale:
        parsed.scale === "sm" || parsed.scale === "md" || parsed.scale === "lg"
          ? parsed.scale
          : DEFAULT_SETTINGS.scale,
      opacity:
        typeof parsed.opacity === "number" &&
        parsed.opacity >= 0.3 &&
        parsed.opacity <= 1
          ? parsed.opacity
          : DEFAULT_SETTINGS.opacity,
      haptics:
        typeof parsed.haptics === "boolean"
          ? parsed.haptics
          : DEFAULT_SETTINGS.haptics,
      showComboAndTurbo:
        typeof parsed.showComboAndTurbo === "boolean"
          ? parsed.showComboAndTurbo
          : DEFAULT_SETTINGS.showComboAndTurbo,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function saveTouchSettings(settings: TouchPadSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TOUCH_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

export interface ArcadeTouchControlsProps {
  onButtonDown: (button: ArcadeButtonId) => void;
  onButtonUp: (button: ArcadeButtonId) => void;
  onTurboDown?: () => void;
  onTurboUp?: () => void;
  cssRotated?: boolean;
}

type PadTargetId = ArcadeButtonId | "combo12" | "turbo";

interface ActionButtonSpec {
  target: PadTargetId;
  label: string;
  subLabel?: string;
  primary?: boolean;
  idleClass: string;
  activeClass: string;
}

const BUTTON_SPECS: Record<
  "b" | "a" | "y" | "x" | "l" | "r" | "combo12" | "turbo",
  ActionButtonSpec
> = {
  b: {
    target: "b",
    label: "1",
    subLabel: "공격",
    primary: true,
    idleClass: "bg-rose-500/80 border-rose-200/75 text-white",
    activeClass:
      "bg-rose-400 border-white text-white scale-90 shadow-[0_0_20px_rgba(251,113,133,0.9)]",
  },
  a: {
    target: "a",
    label: "2",
    subLabel: "점프",
    primary: true,
    idleClass: "bg-amber-500/80 border-amber-200/75 text-gray-950",
    activeClass:
      "bg-amber-300 border-white text-gray-950 scale-90 shadow-[0_0_20px_rgba(251,191,36,0.9)]",
  },
  y: {
    target: "y",
    label: "3",
    idleClass: "bg-sky-500/75 border-sky-200/65 text-white",
    activeClass:
      "bg-sky-400 border-white text-white scale-90 shadow-[0_0_16px_rgba(56,189,248,0.85)]",
  },
  x: {
    target: "x",
    label: "4",
    idleClass: "bg-emerald-500/75 border-emerald-200/65 text-white",
    activeClass:
      "bg-emerald-400 border-white text-white scale-90 shadow-[0_0_16px_rgba(52,211,153,0.85)]",
  },
  l: {
    target: "l",
    label: "5",
    idleClass: "bg-violet-500/75 border-violet-200/65 text-white",
    activeClass:
      "bg-violet-400 border-white text-white scale-90 shadow-[0_0_16px_rgba(167,139,250,0.85)]",
  },
  r: {
    target: "r",
    label: "6",
    idleClass: "bg-indigo-500/75 border-indigo-200/65 text-white",
    activeClass:
      "bg-indigo-400 border-white text-white scale-90 shadow-[0_0_16px_rgba(129,140,248,0.85)]",
  },
  combo12: {
    target: "combo12",
    label: "1+2",
    idleClass: "bg-fuchsia-600/75 border-fuchsia-300/70 text-white",
    activeClass:
      "bg-fuchsia-400 border-white text-gray-950 scale-95 shadow-[0_0_16px_rgba(232,121,249,0.9)]",
  },
  turbo: {
    target: "turbo",
    label: "⚡연타",
    idleClass: "bg-orange-500/75 border-orange-200/70 text-white",
    activeClass:
      "bg-orange-300 border-white text-gray-950 scale-95 shadow-[0_0_16px_rgba(251,146,60,0.9)]",
  },
};

function expandTarget(target: PadTargetId): {
  buttons: ArcadeButtonId[];
  turbo: boolean;
} {
  if (target === "combo12") {
    return { buttons: ["b", "a"], turbo: false };
  }
  if (target === "turbo") {
    return { buttons: [], turbo: true };
  }
  return { buttons: [target], turbo: false };
}

/**
 * Converts viewport pointer delta into game-local delta when CSS 90deg rotation is active.
 */
function toLocalDelta(
  vx: number,
  vy: number,
  cssRotated: boolean,
): { dx: number; dy: number } {
  if (!cssRotated) return { dx: vx, dy: vy };
  return { dx: vy, dy: -vx };
}

/**
 * 8-way direction mapping with slightly wider cardinal zones (55 deg each)
 * and 35 deg diagonal zones so holding pure left/right/up/down feels crisp
 * without accidental diagonal jumps.
 */
function vectorToDirs(
  dx: number,
  dy: number,
  deadzone: number,
): Set<ArcadeButtonId> {
  const dirs = new Set<ArcadeButtonId>();
  const dist = Math.hypot(dx, dy);
  if (dist < deadzone) return dirs;

  const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // -180..180
  // Cardinal width = 55deg -> diagonal starts at 27.5deg from axis
  if (angle > -62.5 && angle < 62.5) dirs.add("right");
  if (angle > 117.5 || angle < -117.5) dirs.add("left");
  if (angle > 27.5 && angle < 152.5) dirs.add("down");
  if (angle < -27.5 && angle > -152.5) dirs.add("up");
  return dirs;
}

const SCALE_METRICS: Record<
  TouchPadScale,
  {
    stickBasePx: number;
    knobPx: number;
    dpadPx: number;
    primaryBtnPx: number;
    secondaryBtnPx: number;
    sixBtnPx: number;
  }
> = {
  sm: {
    stickBasePx: 112,
    knobPx: 46,
    dpadPx: 124,
    primaryBtnPx: 58,
    secondaryBtnPx: 48,
    sixBtnPx: 48,
  },
  md: {
    stickBasePx: 132,
    knobPx: 54,
    dpadPx: 146,
    primaryBtnPx: 68,
    secondaryBtnPx: 54,
    sixBtnPx: 54,
  },
  lg: {
    stickBasePx: 152,
    knobPx: 62,
    dpadPx: 168,
    primaryBtnPx: 78,
    secondaryBtnPx: 62,
    sixBtnPx: 60,
  },
};

export function ArcadeTouchControls({
  onButtonDown,
  onButtonUp,
  onTurboDown,
  onTurboUp,
  cssRotated = false,
}: ArcadeTouchControlsProps) {
  const [settings, setSettings] = useState<TouchPadSettings>(() =>
    loadTouchSettings(),
  );
  const [showSettings, setShowSettings] = useState(false);

  const updateSettings = useCallback((patch: Partial<TouchPadSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveTouchSettings(next);
      return next;
    });
  }, []);

  const vibrate = useCallback(
    (ms = 8) => {
      if (!settings.haptics) return;
      try {
        navigator?.vibrate?.(ms);
      } catch {
        // ignore unsupported browsers
      }
    },
    [settings.haptics],
  );

  // ---- Left Stick / D-Pad state ----
  const stickZoneRef = useRef<HTMLDivElement>(null);
  const stickBaseRef = useRef<HTMLDivElement>(null);
  const dpadRef = useRef<HTMLDivElement>(null);
  const stickPointerIdRef = useRef<number | null>(null);
  const stickOriginViewportRef = useRef<{ x: number; y: number } | null>(null);
  const activeDirsRef = useRef<Set<ArcadeButtonId>>(new Set());

  const [stickDragging, setStickDragging] = useState(false);
  const [floatingOffset, setFloatingOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [knobOffset, setKnobOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });
  const [activeDirs, setActiveDirs] = useState<Set<ArcadeButtonId>>(new Set());

  const syncDirs = useCallback(
    (nextDirs: Set<ArcadeButtonId>) => {
      const prev = activeDirsRef.current;
      let changed = false;
      for (const dir of prev) {
        if (!nextDirs.has(dir)) {
          onButtonUp(dir);
          changed = true;
        }
      }
      for (const dir of nextDirs) {
        if (!prev.has(dir)) {
          onButtonDown(dir);
          changed = true;
        }
      }
      if (changed) {
        activeDirsRef.current = nextDirs;
        setActiveDirs(new Set(nextDirs));
        if (nextDirs.size > 0) vibrate(6);
      }
    },
    [onButtonDown, onButtonUp, vibrate],
  );

  const releaseStick = useCallback(() => {
    stickPointerIdRef.current = null;
    stickOriginViewportRef.current = null;
    setStickDragging(false);
    setKnobOffset({ x: 0, y: 0 });
    setFloatingOffset({ x: 0, y: 0 });
    syncDirs(new Set());
  }, [syncDirs]);

  const metrics = SCALE_METRICS[settings.scale];

  const handleStickPointerDown = useCallback(
    (e: PointerEvent) => {
      if (stickPointerIdRef.current !== null) return;
      e.preventDefault();
      e.stopPropagation();
      stickPointerIdRef.current = e.pointerId;
      (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
      setStickDragging(true);

      if (settings.stickMode === "floating") {
        const baseEl = stickBaseRef.current;
        if (baseEl) {
          const rect = baseEl.getBoundingClientRect();
          const restCx = rect.left + rect.width / 2;
          const restCy = rect.top + rect.height / 2;
          const { dx, dy } = toLocalDelta(
            e.clientX - restCx,
            e.clientY - restCy,
            cssRotated,
          );
          const maxShift = metrics.stickBasePx * 0.45;
          const clampedX = Math.max(-maxShift, Math.min(maxShift, dx));
          const clampedY = Math.max(-maxShift, Math.min(maxShift, dy));
          setFloatingOffset({ x: clampedX, y: clampedY });
        }
        stickOriginViewportRef.current = { x: e.clientX, y: e.clientY };
        setKnobOffset({ x: 0, y: 0 });
        syncDirs(new Set());
        return;
      }

      // Fixed stick or D-Pad: compute immediately relative to element center
      const targetEl =
        settings.stickMode === "dpad" ? dpadRef.current : stickBaseRef.current;
      if (!targetEl) return;
      const rect = targetEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      stickOriginViewportRef.current = { x: cx, y: cy };

      const { dx, dy } = toLocalDelta(e.clientX - cx, e.clientY - cy, cssRotated);
      const maxRadius = metrics.stickBasePx * 0.38;
      const dist = Math.hypot(dx, dy);
      if (dist > 0) {
        const clamped = Math.min(dist, maxRadius);
        setKnobOffset({ x: (dx / dist) * clamped, y: (dy / dist) * clamped });
      }
      const deadzone =
        settings.stickMode === "dpad"
          ? metrics.dpadPx * 0.08
          : metrics.stickBasePx * 0.1;
      syncDirs(vectorToDirs(dx, dy, deadzone));
    },
    [cssRotated, metrics.dpadPx, metrics.stickBasePx, settings.stickMode, syncDirs],
  );

  const handleStickPointerMove = useCallback(
    (e: PointerEvent) => {
      if (stickPointerIdRef.current !== e.pointerId) return;
      e.preventDefault();
      const origin = stickOriginViewportRef.current;
      if (!origin) return;

      const vx = e.clientX - origin.x;
      const vy = e.clientY - origin.y;
      let { dx, dy } = toLocalDelta(vx, vy, cssRotated);

      const maxRadius = metrics.stickBasePx * 0.38;
      const dist = Math.hypot(dx, dy);

      // In floating mode, gently follow the thumb if dragged far beyond maxRadius
      // so quick left<->right reversals stay super responsive!
      if (settings.stickMode === "floating" && dist > maxRadius * 1.35) {
        const excess = dist - maxRadius * 1.35;
        const shiftVx = (vx / dist) * excess;
        const shiftVy = (vy / dist) * excess;
        const nextOrigin = {
          x: origin.x + shiftVx,
          y: origin.y + shiftVy,
        };
        stickOriginViewportRef.current = nextOrigin;
        const localShift = toLocalDelta(shiftVx, shiftVy, cssRotated);
        setFloatingOffset((prev) => {
          const maxShift = metrics.stickBasePx * 0.55;
          return {
            x: Math.max(-maxShift, Math.min(maxShift, prev.x + localShift.dx)),
            y: Math.max(-maxShift, Math.min(maxShift, prev.y + localShift.dy)),
          };
        });
        dx = (dx / dist) * (maxRadius * 1.35);
        dy = (dy / dist) * (maxRadius * 1.35);
      }

      const clampedDist = Math.hypot(dx, dy);
      if (clampedDist > 0) {
        const clamped = Math.min(clampedDist, maxRadius);
        setKnobOffset({
          x: (dx / clampedDist) * clamped,
          y: (dy / clampedDist) * clamped,
        });
      } else {
        setKnobOffset({ x: 0, y: 0 });
      }

      const deadzone =
        settings.stickMode === "dpad"
          ? metrics.dpadPx * 0.08
          : metrics.stickBasePx * 0.1;
      syncDirs(vectorToDirs(dx, dy, deadzone));
    },
    [cssRotated, metrics.dpadPx, metrics.stickBasePx, settings.stickMode, syncDirs],
  );

  // ---- Right Action Buttons (Unified Multi-Touch + Thumb-Slide) ----
  const actionPadRef = useRef<HTMLDivElement>(null);
  const pointerTargetsRef = useRef<Map<number, Set<PadTargetId>>>(new Map());
  const activeActionButtonsRef = useRef<Set<ArcadeButtonId>>(new Set());
  const activeTurboRef = useRef<boolean>(false);
  const [pressedTargets, setPressedTargets] = useState<Set<PadTargetId>>(
    new Set(),
  );

  const reconcileActionPointers = useCallback(() => {
    const nextTargets = new Set<PadTargetId>();
    const nextButtons = new Set<ArcadeButtonId>();
    let nextTurbo = false;

    for (const targetSet of pointerTargetsRef.current.values()) {
      for (const t of targetSet) {
        nextTargets.add(t);
        const expanded = expandTarget(t);
        for (const b of expanded.buttons) nextButtons.add(b);
        if (expanded.turbo) nextTurbo = true;
      }
    }

    const prevButtons = activeActionButtonsRef.current;
    let newlyPressed = false;
    for (const b of prevButtons) {
      if (!nextButtons.has(b)) {
        onButtonUp(b);
      }
    }
    for (const b of nextButtons) {
      if (!prevButtons.has(b)) {
        onButtonDown(b);
        newlyPressed = true;
      }
    }
    activeActionButtonsRef.current = nextButtons;

    if (nextTurbo !== activeTurboRef.current) {
      activeTurboRef.current = nextTurbo;
      if (nextTurbo) {
        onTurboDown?.();
        newlyPressed = true;
      } else {
        onTurboUp?.();
      }
    }

    if (newlyPressed) vibrate(10);
    setPressedTargets(nextTargets);
  }, [onButtonDown, onButtonUp, onTurboDown, onTurboUp, vibrate]);

  const hitTestActionTargets = useCallback(
    (clientX: number, clientY: number): Set<PadTargetId> => {
      const container = actionPadRef.current;
      const hits = new Set<PadTargetId>();
      if (!container) return hits;

      const els = container.querySelectorAll<HTMLElement>("[data-pad-target]");
      const pad = 6; // generous touch forgiveness margin (px)
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        const target = el.dataset.padTarget as PadTargetId | undefined;
        if (!target) continue;
        const r = el.getBoundingClientRect();
        if (
          clientX >= r.left - pad &&
          clientX <= r.right + pad &&
          clientY >= r.top - pad &&
          clientY <= r.bottom + pad
        ) {
          hits.add(target);
        }
      }
      return hits;
    },
    [],
  );

  const handleActionPadPointerDown = useCallback(
    (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
      const hits = hitTestActionTargets(e.clientX, e.clientY);
      pointerTargetsRef.current.set(e.pointerId, hits);
      reconcileActionPointers();
    },
    [hitTestActionTargets, reconcileActionPointers],
  );

  const handleActionPadPointerMove = useCallback(
    (e: PointerEvent) => {
      if (!pointerTargetsRef.current.has(e.pointerId)) return;
      e.preventDefault();
      const hits = hitTestActionTargets(e.clientX, e.clientY);
      pointerTargetsRef.current.set(e.pointerId, hits);
      reconcileActionPointers();
    },
    [hitTestActionTargets, reconcileActionPointers],
  );

  const handleActionPadPointerEnd = useCallback(
    (e: PointerEvent) => {
      if (!pointerTargetsRef.current.has(e.pointerId)) return;
      e.preventDefault();
      pointerTargetsRef.current.delete(e.pointerId);
      reconcileActionPointers();
    },
    [reconcileActionPointers],
  );

  // Release everything safely on unmount or window blur
  useEffect(() => {
    const releaseAll = () => {
      releaseStick();
      if (pointerTargetsRef.current.size > 0) {
        pointerTargetsRef.current.clear();
        reconcileActionPointers();
      }
    };
    window.addEventListener("blur", releaseAll);
    return () => {
      window.removeEventListener("blur", releaseAll);
      releaseAll();
    };
  }, [reconcileActionPointers, releaseStick]);

  // Simple direct pointer binding for utility buttons (COIN / START)
  const bindUtilityButton = (btn: "select" | "start") => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
      vibrate(10);
      onButtonDown(btn);
    },
    onPointerUp: (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onButtonUp(btn);
    },
    onPointerCancel: (e: PointerEvent) => {
      e.preventDefault();
      onButtonUp(btn);
    },
    onContextMenu: (e: Event) => e.preventDefault(),
  });

  const renderActionButton = (
    spec: ActionButtonSpec,
    sizePx: number,
    extraClass = "",
  ) => {
    const isPressed = pressedTargets.has(spec.target);
    return (
      <div
        key={spec.target}
        data-pad-target={spec.target}
        style={{ width: `${sizePx}px`, height: `${sizePx}px` }}
        class={`rounded-full border-2 font-black shadow-xl backdrop-blur-sm flex flex-col items-center justify-center leading-none select-none transition-transform duration-75 ${
          isPressed ? spec.activeClass : spec.idleClass
        } ${extraClass}`}
      >
        <span class={spec.primary ? "text-lg sm:text-xl" : "text-sm sm:text-base"}>
          {spec.label}
        </span>
        {spec.subLabel && (
          <span class="text-[10px] font-bold opacity-85 mt-0.5">
            {spec.subLabel}
          </span>
        )}
      </div>
    );
  };

  const renderUtilityPill = (spec: ActionButtonSpec) => {
    const isPressed = pressedTargets.has(spec.target);
    return (
      <div
        key={spec.target}
        data-pad-target={spec.target}
        class={`px-3 py-1.5 rounded-full border text-[11px] font-extrabold tracking-tight shadow-lg backdrop-blur-sm select-none transition-transform duration-75 ${
          isPressed ? spec.activeClass : spec.idleClass
        }`}
      >
        {spec.label}
      </div>
    );
  };

  const isUp = activeDirs.has("up");
  const isDown = activeDirs.has("down");
  const isLeft = activeDirs.has("left");
  const isRight = activeDirs.has("right");

  return (
    <div class="pointer-events-none absolute inset-0 z-30 select-none overflow-hidden">
      {/* Bottom Center: Compact COIN / 1P START / Pad Settings Pill */}
      <div
        class="pointer-events-auto absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1.5 z-40"
        style={{ opacity: Math.min(1, settings.opacity + 0.12) }}
      >
        <button
          type="button"
          class="px-2.5 py-1 rounded-full bg-amber-500/80 border border-amber-200/60 text-gray-950 font-black text-[10px] tracking-wider shadow-lg active:scale-90 touch-none"
          {...bindUtilityButton("select")}
        >
          COIN
        </button>
        <button
          type="button"
          class="px-2.5 py-1 rounded-full bg-rose-500/85 border border-rose-200/60 text-white font-black text-[10px] tracking-wider shadow-lg active:scale-90 touch-none"
          {...bindUtilityButton("start")}
        >
          1P
        </button>
        <button
          type="button"
          class={`px-2 py-1 rounded-full border text-[10px] font-bold shadow-lg active:scale-90 transition-colors ${
            showSettings
              ? "bg-sky-500 text-gray-950 border-sky-200"
              : "bg-gray-900/80 text-gray-200 border-gray-600/70"
          }`}
          title="가상 패드 설정"
          onClick={(e) => {
            e.stopPropagation();
            setShowSettings((v) => !v);
          }}
        >
          ⚙️ 패드
        </button>
      </div>

      {/* Floating Pad Settings Popover */}
      {showSettings && (
        <div
          class="pointer-events-auto absolute bottom-12 left-1/2 -translate-x-1/2 z-50 w-[min(320px,calc(100%-1.5rem))] rounded-2xl border border-gray-700 bg-gray-950/95 backdrop-blur-md p-3.5 shadow-2xl text-gray-100 space-y-3"
          onClick={(e) => e.stopPropagation()}
        >
          <div class="flex items-center justify-between">
            <span class="text-xs font-extrabold text-sky-300">
              🕹️ 가상 패드 설정
            </span>
            <button
              type="button"
              class="text-xs text-gray-400 hover:text-white px-1.5 py-0.5 rounded bg-gray-800"
              onClick={() => setShowSettings(false)}
            >
              닫기
            </button>
          </div>

          {/* Stick Mode */}
          <div>
            <div class="text-[10px] text-gray-400 font-semibold mb-1">
              왼쪽 방향키 방식
            </div>
            <div class="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "floating", label: "플로팅 스틱" },
                  { id: "dpad", label: "십자키" },
                  { id: "fixed", label: "고정 스틱" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  class={`py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                    settings.stickMode === opt.id
                      ? "bg-sky-500/25 border-sky-400 text-sky-200"
                      : "bg-gray-900 border-gray-800 text-gray-400"
                  }`}
                  onClick={() => updateSettings({ stickMode: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Button Count */}
          <div>
            <div class="text-[10px] text-gray-400 font-semibold mb-1">
              오른쪽 버튼 수 (엄지 슬라이드 지원)
            </div>
            <div class="grid grid-cols-3 gap-1">
              {([2, 4, 6] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  class={`py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                    settings.buttonLayout === cnt
                      ? "bg-rose-500/25 border-rose-400 text-rose-200"
                      : "bg-gray-900 border-gray-800 text-gray-400"
                  }`}
                  onClick={() => updateSettings({ buttonLayout: cnt })}
                >
                  {cnt}버튼
                </button>
              ))}
            </div>
          </div>

          {/* Size */}
          <div>
            <div class="text-[10px] text-gray-400 font-semibold mb-1">
              버튼 크기
            </div>
            <div class="grid grid-cols-3 gap-1">
              {(
                [
                  { id: "sm", label: "작게" },
                  { id: "md", label: "보통" },
                  { id: "lg", label: "크게" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  class={`py-1.5 rounded-lg text-[11px] font-bold border transition-colors ${
                    settings.scale === opt.id
                      ? "bg-amber-500/25 border-amber-400 text-amber-200"
                      : "bg-gray-900 border-gray-800 text-gray-400"
                  }`}
                  onClick={() => updateSettings({ scale: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Opacity Slider */}
          <div>
            <div class="flex items-center justify-between text-[10px] text-gray-400 font-semibold mb-1">
              <span>투명도</span>
              <span class="font-mono text-gray-200">
                {Math.round(settings.opacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              min="35"
              max="95"
              step="5"
              value={Math.round(settings.opacity * 100)}
              onInput={(e) =>
                updateSettings({
                  opacity: Number((e.currentTarget as HTMLInputElement).value) / 100,
                })
              }
              class="w-full accent-sky-400"
            />
          </div>

          {/* Toggles */}
          <div class="flex items-center justify-between gap-2 pt-1 border-t border-gray-800">
            <label class="flex items-center gap-1.5 text-[11px] text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.showComboAndTurbo}
                onChange={(e) =>
                  updateSettings({
                    showComboAndTurbo: (e.currentTarget as HTMLInputElement)
                      .checked,
                  })
                }
                class="accent-fuchsia-400"
              />
              1+2 동시 / ⚡연타 버튼
            </label>
            <label class="flex items-center gap-1.5 text-[11px] text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.haptics}
                onChange={(e) =>
                  updateSettings({
                    haptics: (e.currentTarget as HTMLInputElement).checked,
                  })
                }
                class="accent-emerald-400"
              />
              진동
            </label>
          </div>
        </div>
      )}

      {/* Left Control Zone: Generous Touch Area for Floating/Fixed Stick or 8-Way D-Pad */}
      <div
        ref={stickZoneRef}
        class="pointer-events-auto absolute bottom-0 left-0 w-[44%] max-w-[260px] h-[230px] sm:h-[260px] flex items-end justify-start pl-4 pb-10 sm:pl-6 sm:pb-10 touch-none"
        style={{ opacity: settings.opacity }}
        onPointerDown={handleStickPointerDown}
        onPointerMove={handleStickPointerMove}
        onPointerUp={(e) => {
          if (stickPointerIdRef.current !== e.pointerId) return;
          e.preventDefault();
          releaseStick();
        }}
        onPointerCancel={(e) => {
          if (stickPointerIdRef.current !== e.pointerId) return;
          releaseStick();
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {settings.stickMode === "dpad" ? (
          /* Crisp 8-way Cross D-Pad */
          <div
            ref={dpadRef}
            style={{
              width: `${metrics.dpadPx}px`,
              height: `${metrics.dpadPx}px`,
            }}
            class="relative flex items-center justify-center rounded-full bg-gray-900/35 border border-white/15 backdrop-blur-[2px]"
          >
            {/* Vertical bar */}
            <div class="absolute inset-y-2 left-1/2 -translate-x-1/2 w-[34%] rounded-xl bg-gray-900/85 border border-white/25 shadow-xl" />
            {/* Horizontal bar */}
            <div class="absolute inset-x-2 top-1/2 -translate-y-1/2 h-[34%] rounded-xl bg-gray-900/85 border border-white/25 shadow-xl" />

            {/* Directional highlight segments */}
            <div
              class={`absolute top-2.5 left-1/2 -translate-x-1/2 w-[30%] h-[30%] rounded-t-lg flex items-center justify-center text-xs font-black transition-colors ${
                isUp ? "bg-rose-500/90 text-white shadow-[0_0_12px_rgba(244,63,94,0.9)]" : "text-white/55"
              }`}
            >
              ▲
            </div>
            <div
              class={`absolute bottom-2.5 left-1/2 -translate-x-1/2 w-[30%] h-[30%] rounded-b-lg flex items-center justify-center text-xs font-black transition-colors ${
                isDown ? "bg-rose-500/90 text-white shadow-[0_0_12px_rgba(244,63,94,0.9)]" : "text-white/55"
              }`}
            >
              ▼
            </div>
            <div
              class={`absolute left-2.5 top-1/2 -translate-y-1/2 w-[30%] h-[30%] rounded-l-lg flex items-center justify-center text-xs font-black transition-colors ${
                isLeft ? "bg-rose-500/90 text-white shadow-[0_0_12px_rgba(244,63,94,0.9)]" : "text-white/55"
              }`}
            >
              ◀
            </div>
            <div
              class={`absolute right-2.5 top-1/2 -translate-y-1/2 w-[30%] h-[30%] rounded-r-lg flex items-center justify-center text-xs font-black transition-colors ${
                isRight ? "bg-rose-500/90 text-white shadow-[0_0_12px_rgba(244,63,94,0.9)]" : "text-white/55"
              }`}
            >
              ▶
            </div>
            {/* Center dimple */}
            <div class="relative z-10 w-5 h-5 rounded-full bg-gray-800/95 border border-white/15" />
          </div>
        ) : (
          /* Floating or Fixed 8-way Arcade Stick */
          <div
            ref={stickBaseRef}
            style={{
              width: `${metrics.stickBasePx}px`,
              height: `${metrics.stickBasePx}px`,
              transform:
                settings.stickMode === "floating"
                  ? `translate(${floatingOffset.x}px, ${floatingOffset.y}px)`
                  : undefined,
            }}
            class={`relative rounded-full bg-gray-900/55 border-2 backdrop-blur-sm shadow-2xl flex items-center justify-center ${
              stickDragging
                ? "border-rose-400/75"
                : "border-white/25 transition-transform duration-150"
            }`}
          >
            {/* 4-direction subtle guides with active glow */}
            <span
              class={`absolute top-1.5 left-1/2 -translate-x-1/2 text-[10px] font-black ${
                isUp ? "text-rose-400 scale-125" : "text-white/25"
              }`}
            >
              ▲
            </span>
            <span
              class={`absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[10px] font-black ${
                isDown ? "text-rose-400 scale-125" : "text-white/25"
              }`}
            >
              ▼
            </span>
            <span
              class={`absolute left-2 top-1/2 -translate-y-1/2 text-[10px] font-black ${
                isLeft ? "text-rose-400 scale-125" : "text-white/25"
              }`}
            >
              ◀
            </span>
            <span
              class={`absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-black ${
                isRight ? "text-rose-400 scale-125" : "text-white/25"
              }`}
            >
              ▶
            </span>

            {/* Ball-top arcade joystick knob (zero transition lag while dragging) */}
            <div
              style={{
                width: `${metrics.knobPx}px`,
                height: `${metrics.knobPx}px`,
                transform: `translate(${knobOffset.x}px, ${knobOffset.y}px)`,
              }}
              class={`rounded-full bg-gradient-to-br from-rose-400 to-rose-600 border-2 border-rose-100/85 shadow-xl shadow-rose-950/70 ${
                stickDragging ? "" : "transition-transform duration-100"
              }`}
            />
          </div>
        )}
      </div>

      {/* Right Action Pad: Unified Multi-Touch + Thumb-Slide Surface */}
      <div
        ref={actionPadRef}
        class="pointer-events-auto absolute bottom-0 right-0 flex flex-col items-end justify-end pr-4 pb-10 sm:pr-6 sm:pb-10 gap-2.5 touch-none"
        style={{ opacity: settings.opacity }}
        onPointerDown={handleActionPadPointerDown}
        onPointerMove={handleActionPadPointerMove}
        onPointerUp={handleActionPadPointerEnd}
        onPointerCancel={handleActionPadPointerEnd}
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* Optional 1+2 Combo & Turbo Pills */}
        {settings.showComboAndTurbo && (
          <div class="flex items-center gap-2 pr-1">
            {renderUtilityPill(BUTTON_SPECS.combo12)}
            {onTurboDown && renderUtilityPill(BUTTON_SPECS.turbo)}
          </div>
        )}

        {settings.buttonLayout === 2 && (
          /* Ergonomic 2-Button Angled Arc */
          <div class="flex items-end gap-3.5">
            <div class="translate-y-2">
              {renderActionButton(BUTTON_SPECS.b, metrics.primaryBtnPx + 6)}
            </div>
            <div class="-translate-y-3">
              {renderActionButton(BUTTON_SPECS.a, metrics.primaryBtnPx + 6)}
            </div>
          </div>
        )}

        {settings.buttonLayout === 4 && (
          /* Ergonomic 4-Button Arcade Arc (Larger Primary 1 & 2, Offset 3 & 4 above) */
          <div class="flex flex-col items-end gap-2">
            <div class="flex items-center gap-3 pr-1">
              {renderActionButton(BUTTON_SPECS.y, metrics.secondaryBtnPx)}
              <div class="-translate-y-2">
                {renderActionButton(BUTTON_SPECS.x, metrics.secondaryBtnPx)}
              </div>
            </div>
            <div class="flex items-end gap-3.5 pr-3">
              <div class="translate-y-1">
                {renderActionButton(BUTTON_SPECS.b, metrics.primaryBtnPx)}
              </div>
              <div class="-translate-y-2">
                {renderActionButton(BUTTON_SPECS.a, metrics.primaryBtnPx)}
              </div>
            </div>
          </div>
        )}

        {settings.buttonLayout === 6 && (
          /* 6-Button Fighting Game Arc */
          <div class="flex flex-col items-end gap-2">
            <div class="flex items-center gap-2">
              {renderActionButton(BUTTON_SPECS.y, metrics.sixBtnPx)}
              <div class="-translate-y-1.5">
                {renderActionButton(BUTTON_SPECS.x, metrics.sixBtnPx)}
              </div>
              {renderActionButton(BUTTON_SPECS.l, metrics.sixBtnPx)}
            </div>
            <div class="flex items-center gap-2 pr-2">
              {renderActionButton(BUTTON_SPECS.b, metrics.sixBtnPx)}
              <div class="-translate-y-1.5">
                {renderActionButton(BUTTON_SPECS.a, metrics.sixBtnPx)}
              </div>
              {renderActionButton(BUTTON_SPECS.r, metrics.sixBtnPx)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
