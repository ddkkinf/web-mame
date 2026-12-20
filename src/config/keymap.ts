import type { ArcadeButtonId } from "../components/ArcadeTouchControls";

export type KeyPresetId = "arcade-wasd" | "arrows-zxc" | "mame-classic" | "custom";

export interface ArcadeKeyBindings {
  up: string;
  down: string;
  left: string;
  right: string;
  b: string; // Arcade Button 1 (공격 / 주 액션)
  a: string; // Arcade Button 2 (점프 / 보조)
  y: string; // Arcade Button 3
  x: string; // Arcade Button 4
  l: string; // Arcade Button 5
  r: string; // Arcade Button 6
  select: string; // 코인 투입
  start: string; // 1P 시작
}

export interface StoredKeyConfig {
  preset: KeyPresetId;
  bindings: ArcadeKeyBindings;
  allowArrowFallback: boolean;
}

export interface KeyPresetDefinition {
  id: Exclude<KeyPresetId, "custom">;
  name: string;
  summary: string;
  bindings: ArcadeKeyBindings;
  allowArrowFallback: boolean;
}

export const KEY_PRESETS: KeyPresetDefinition[] = [
  {
    id: "arcade-wasd",
    name: "오락실 배치 (WASD + JKL)",
    summary: "왼손 이동(WASD/방향키) · 오른손 버튼(J 공격, K 점프, L/U/I/O)",
    allowArrowFallback: true,
    bindings: {
      up: "KeyW",
      down: "KeyS",
      left: "KeyA",
      right: "KeyD",
      b: "KeyJ",
      a: "KeyK",
      y: "KeyL",
      x: "KeyU",
      l: "KeyI",
      r: "KeyO",
      select: "Digit5",
      start: "Digit1",
    },
  },
  {
    id: "arrows-zxc",
    name: "에뮬레이터 기본 (방향키 + ZXC)",
    summary: "오른손 이동(↑↓←→) · 왼손 버튼(Z 공격, X 점프, C/A/S/D)",
    allowArrowFallback: false,
    bindings: {
      up: "ArrowUp",
      down: "ArrowDown",
      left: "ArrowLeft",
      right: "ArrowRight",
      b: "KeyZ",
      a: "KeyX",
      y: "KeyC",
      x: "KeyA",
      l: "KeyS",
      r: "KeyD",
      select: "Digit5",
      start: "Digit1",
    },
  },
  {
    id: "mame-classic",
    name: "MAME 클래식 (방향키 + Ctrl/Alt)",
    summary: "오른손 이동(↑↓←→) · 왼손 버튼(Ctrl 공격, Alt 점프, Space/Shift)",
    allowArrowFallback: false,
    bindings: {
      up: "ArrowUp",
      down: "ArrowDown",
      left: "ArrowLeft",
      right: "ArrowRight",
      b: "ControlLeft",
      a: "AltLeft",
      y: "Space",
      x: "ShiftLeft",
      l: "KeyZ",
      r: "KeyX",
      select: "Digit5",
      start: "Digit1",
    },
  },
];

export const ACTION_META: Array<{
  id: ArcadeButtonId;
  label: string;
  hint?: string;
}> = [
  { id: "up", label: "위 (UP)" },
  { id: "down", label: "아래 (DOWN)" },
  { id: "left", label: "왼쪽 (LEFT)" },
  { id: "right", label: "오른쪽 (RIGHT)" },
  { id: "b", label: "버튼 1", hint: "공격 / 주 액션" },
  { id: "a", label: "버튼 2", hint: "점프 / 폭탄" },
  { id: "y", label: "버튼 3", hint: "보조 / 약손" },
  { id: "x", label: "버튼 4", hint: "보조 / 강손" },
  { id: "l", label: "버튼 5", hint: "6버튼 게임용" },
  { id: "r", label: "버튼 6", hint: "6버튼 게임용" },
  { id: "select", label: "코인 투입", hint: "COIN" },
  { id: "start", label: "1P 시작", hint: "START" },
];

const STORAGE_KEY = "web-mame-keymap-v1";

export function getPresetConfig(
  presetId: Exclude<KeyPresetId, "custom">,
): StoredKeyConfig {
  const found =
    KEY_PRESETS.find((p) => p.id === presetId) ?? KEY_PRESETS[0];
  return {
    preset: found.id,
    bindings: { ...found.bindings },
    allowArrowFallback: found.allowArrowFallback,
  };
}

export function loadKeyConfig(): StoredKeyConfig {
  if (typeof window === "undefined") {
    return getPresetConfig("arcade-wasd");
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return getPresetConfig("arcade-wasd");
    const parsed = JSON.parse(raw) as Partial<StoredKeyConfig>;
    const defaults = getPresetConfig("arcade-wasd");
    if (!parsed?.bindings) return defaults;
    return {
      preset: parsed.preset ?? "custom",
      bindings: { ...defaults.bindings, ...parsed.bindings },
      allowArrowFallback:
        typeof parsed.allowArrowFallback === "boolean"
          ? parsed.allowArrowFallback
          : defaults.allowArrowFallback,
    };
  } catch {
    return getPresetConfig("arcade-wasd");
  }
}

export function saveKeyConfig(config: StoredKeyConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Builds a fast KeyboardEvent.code -> { button, player } lookup map.
 * Includes convenient non-conflicting secondary aliases (e.g. Arrow keys in WASD mode,
 * Enter for 1P Start, Tab/ShiftRight for Coin, plus 6/2 for 2P Coin/Start).
 */
export function buildCodeLookup(
  config: StoredKeyConfig,
): Map<string, { button: ArcadeButtonId; player: 1 | 2 }> {
  const map = new Map<string, { button: ArcadeButtonId; player: 1 | 2 }>();

  const primaryEntries = Object.entries(config.bindings) as Array<
    [ArcadeButtonId, string]
  >;
  for (const [button, code] of primaryEntries) {
    if (code) {
      map.set(code, { button, player: 1 });
    }
  }

  // Secondary non-conflicting convenience aliases
  const addAlias = (
    code: string,
    button: ArcadeButtonId,
    player: 1 | 2 = 1,
  ) => {
    if (!map.has(code)) {
      map.set(code, { button, player });
    }
  };

  if (config.allowArrowFallback) {
    addAlias("ArrowUp", "up", 1);
    addAlias("ArrowDown", "down", 1);
    addAlias("ArrowLeft", "left", 1);
    addAlias("ArrowRight", "right", 1);
  }

  addAlias("Enter", "start", 1);
  addAlias("NumpadEnter", "start", 1);
  addAlias("ShiftRight", "select", 1);
  addAlias("Tab", "select", 1);
  addAlias("Digit6", "select", 2);
  addAlias("Digit2", "start", 2);

  return map;
}

export function formatKeyCode(code: string): string {
  if (!code) return "-";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num${code.slice(6)}`;
  const special: Record<string, string> = {
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Space: "Space",
    ControlLeft: "LCtrl",
    ControlRight: "RCtrl",
    AltLeft: "LAlt",
    AltRight: "RAlt",
    ShiftLeft: "LShift",
    ShiftRight: "RShift",
    Enter: "Enter",
    Tab: "Tab",
    Backspace: "Bksp",
    Comma: ",",
    Period: ".",
    Slash: "/",
    Semicolon: ";",
    Quote: "'",
    BracketLeft: "[",
    BracketRight: "]",
  };
  return special[code] ?? code;
}
