import { useCallback, useRef, useState } from "preact/hooks";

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

export interface ArcadeTouchControlsProps {
  onButtonDown: (button: ArcadeButtonId) => void;
  onButtonUp: (button: ArcadeButtonId) => void;
}

const ACTION_BUTTONS: Array<{
  id: ArcadeButtonId;
  label: string;
  keyHint: string;
  colorClass: string;
}> = [
  {
    id: "y",
    label: "3",
    keyHint: "A",
    colorClass: "bg-sky-500/80 border-sky-300/60 active:bg-sky-400",
  },
  {
    id: "x",
    label: "4",
    keyHint: "S",
    colorClass: "bg-emerald-500/80 border-emerald-300/60 active:bg-emerald-400",
  },
  {
    id: "l",
    label: "5",
    keyHint: "Q",
    colorClass: "bg-violet-500/80 border-violet-300/60 active:bg-violet-400",
  },
  {
    id: "b",
    label: "1",
    keyHint: "Z",
    colorClass: "bg-rose-500/85 border-rose-300/70 active:bg-rose-400",
  },
  {
    id: "a",
    label: "2",
    keyHint: "X",
    colorClass: "bg-amber-500/85 border-amber-300/70 active:bg-amber-400",
  },
  {
    id: "r",
    label: "6",
    keyHint: "W",
    colorClass: "bg-indigo-500/80 border-indigo-300/60 active:bg-indigo-400",
  },
];

export function ArcadeTouchControls({
  onButtonDown,
  onButtonUp,
}: ArcadeTouchControlsProps) {
  const dpadRef = useRef<HTMLDivElement>(null);
  const activeDirsRef = useRef<Set<ArcadeButtonId>>(new Set());
  const dpadPointerIdRef = useRef<number | null>(null);
  const [knobOffset, setKnobOffset] = useState<{ x: number; y: number }>({
    x: 0,
    y: 0,
  });

  const syncDirs = useCallback(
    (nextDirs: Set<ArcadeButtonId>) => {
      const prev = activeDirsRef.current;
      for (const dir of prev) {
        if (!nextDirs.has(dir)) {
          onButtonUp(dir);
        }
      }
      for (const dir of nextDirs) {
        if (!prev.has(dir)) {
          onButtonDown(dir);
        }
      }
      activeDirsRef.current = nextDirs;
    },
    [onButtonDown, onButtonUp],
  );

  const updateStickFromPoint = useCallback(
    (clientX: number, clientY: number) => {
      const el = dpadRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const maxRadius = rect.width * 0.36;
      const dist = Math.hypot(dx, dy);

      if (dist > 0) {
        const clamped = Math.min(dist, maxRadius);
        setKnobOffset({
          x: (dx / dist) * clamped,
          y: (dy / dist) * clamped,
        });
      }

      const nextDirs = new Set<ArcadeButtonId>();
      const deadzone = rect.width * 0.14;
      if (dist >= deadzone) {
        const angle = (Math.atan2(dy, dx) * 180) / Math.PI; // -180..180
        // 8-way sector mapping with generous diagonal zones
        if (angle > -67.5 && angle < 67.5) nextDirs.add("right");
        if (angle > 112.5 || angle < -112.5) nextDirs.add("left");
        if (angle > 22.5 && angle < 157.5) nextDirs.add("down");
        if (angle < -22.5 && angle > -157.5) nextDirs.add("up");
      }
      syncDirs(nextDirs);
    },
    [syncDirs],
  );

  const releaseStick = useCallback(() => {
    dpadPointerIdRef.current = null;
    setKnobOffset({ x: 0, y: 0 });
    syncDirs(new Set());
  }, [syncDirs]);

  const bindActionPointer = (btn: ArcadeButtonId) => ({
    onPointerDown: (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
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

  return (
    <div class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex items-end justify-between px-3 pb-3 sm:px-5 sm:pb-5 select-none">
      {/* Left: 8-way Arcade Stick */}
      <div class="pointer-events-auto flex flex-col items-start gap-2">
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-amber-500/80 border border-amber-300/60 text-gray-950 font-black text-[11px] tracking-wider shadow-lg active:scale-95"
            {...bindActionPointer("select")}
          >
            COIN
          </button>
          <button
            type="button"
            class="px-3 py-1 rounded-full bg-rose-500/85 border border-rose-300/60 text-white font-black text-[11px] tracking-wider shadow-lg active:scale-95"
            {...bindActionPointer("start")}
          >
            1P START
          </button>
        </div>

        <div
          ref={dpadRef}
          class="relative w-32 h-32 sm:w-36 sm:h-36 rounded-full bg-gray-900/65 border-2 border-gray-600/60 backdrop-blur-sm shadow-2xl flex items-center justify-center touch-none"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            dpadPointerIdRef.current = e.pointerId;
            (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
            updateStickFromPoint(e.clientX, e.clientY);
          }}
          onPointerMove={(e) => {
            if (dpadPointerIdRef.current !== e.pointerId) return;
            e.preventDefault();
            updateStickFromPoint(e.clientX, e.clientY);
          }}
          onPointerUp={(e) => {
            if (dpadPointerIdRef.current !== e.pointerId) return;
            e.preventDefault();
            releaseStick();
          }}
          onPointerCancel={() => releaseStick()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {/* Crosshair guides */}
          <div class="absolute inset-x-6 top-1/2 h-0.5 -translate-y-1/2 bg-white/10 rounded-full" />
          <div class="absolute inset-y-6 left-1/2 w-0.5 -translate-x-1/2 bg-white/10 rounded-full" />
          {/* Ball-top arcade joystick knob */}
          <div
            class="w-12 h-12 sm:w-14 sm:h-14 rounded-full bg-gradient-to-br from-rose-400 to-rose-600 border-2 border-rose-200/80 shadow-xl shadow-rose-950/60 transition-transform duration-75"
            style={{
              transform: `translate(${knobOffset.x}px, ${knobOffset.y}px)`,
            }}
          />
        </div>
      </div>

      {/* Right: 6-Button Arcade Cluster */}
      <div class="pointer-events-auto grid grid-cols-3 gap-2 sm:gap-2.5 touch-none">
        {ACTION_BUTTONS.map((btn) => (
          <button
            key={btn.id}
            type="button"
            class={`w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 text-white font-black shadow-xl backdrop-blur-sm flex flex-col items-center justify-center leading-none transition-transform active:scale-90 ${btn.colorClass}`}
            {...bindActionPointer(btn.id)}
          >
            <span class="text-sm sm:text-base">{btn.label}</span>
            <span class="text-[9px] text-white/80 font-mono mt-0.5">
              {btn.keyHint}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
