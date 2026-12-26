/* eslint-disable @typescript-eslint/no-explicit-any */
import { saveAs } from "file-saver";
import type { Nostalgist } from "nostalgist";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  ARCADE_CORES,
  ARCADE_CORE_MAP,
  ArcadeCoreId,
  lookupKnownArcadeRom,
} from "../config/arcade-db";
import {
  ArcadeCheatEntry,
  lookupArcadeCheats,
} from "../config/arcade-cheats";
import {
  ACTION_META,
  KEY_PRESETS,
  KeyPresetId,
  StoredKeyConfig,
  buildCodeLookup,
  formatKeyCode,
  getPresetConfig,
  loadKeyConfig,
  saveKeyConfig,
} from "../config/keymap";
import {
  VIDEO_QUALITY_PRESETS,
  VIDEO_QUALITY_PRESET_MAP,
  VideoQualityPresetId,
  loadVideoQualityPreset,
  saveVideoQualityPreset,
} from "../config/video-presets";
import { launchArcadeEmulator } from "../emulator/create-arcade";
import type {
  ArcadeGameConfig,
  ArcadeRuntimeSource,
  LoadProgress,
  SaveStateSlotMeta,
} from "../sources";
import {
  ArcadeButtonId,
  ArcadeTouchControls,
} from "./ArcadeTouchControls";
import {
  GameOrientation,
  enterFullscreenAndLock,
  getCurrentViewportOrientation,
  isMobileViewport,
  lockScreenOrientation,
  unlockScreenOrientation,
} from "../utils/screen-orientation";

function detectTouchPrimaryDevice(): boolean {
  if (typeof window === "undefined") return false;
  const coarseOnly =
    window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches ??
    false;
  if (coarseOnly) return true;
  const hasTouch =
    "ontouchstart" in window || (navigator?.maxTouchPoints ?? 0) > 0;
  const finePointer =
    window.matchMedia?.("(pointer: fine)")?.matches ?? false;
  return hasTouch && !finePointer;
}

function formatSlotTime(ts?: number): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleString("ko-KR", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export interface GameProps {
  game: ArcadeGameConfig;
  source: ArcadeRuntimeSource;
  onExit: () => void;
  onCoreChanged?: (core: ArcadeCoreId) => void;
}

export function Game({ game, source, onExit, onCoreChanged }: GameProps) {
  const [activeCore, setActiveCore] = useState<ArcadeCoreId>(game.core);
  const [isLoading, setIsLoading] = useState(true);
  const [loadMessage, setLoadMessage] = useState<string>("에뮬레이터 준비 중...");
  const [bootError, setBootError] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [crtEnabled, setCrtEnabled] = useState(false);
  const [videoPreset, setVideoPreset] = useState<VideoQualityPresetId>(() =>
    loadVideoQualityPreset(),
  );
  const [fillScreen, setFillScreen] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showControlsModal, setShowControlsModal] = useState(false);
  const [keyConfig, setKeyConfig] = useState<StoredKeyConfig>(() =>
    loadKeyConfig(),
  );
  const [rebindingAction, setRebindingAction] = useState<ArcadeButtonId | null>(
    null,
  );
  const [showKeyHintBar, setShowKeyHintBar] = useState(true);
  const [hideChrome, setHideChrome] = useState(false);
  const [cursorHidden, setCursorHidden] = useState(true);
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [isSavingBeforeExit, setIsSavingBeforeExit] = useState(false);
  const [slotBusy, setSlotBusy] = useState<"saving" | "loading" | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<1 | 2 | 3>(1);
  const [pauseTransparent, setPauseTransparent] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("web-mame-pause-transparent") === "1";
    } catch {
      return false;
    }
  });
  const [pauseMenuHidden, setPauseMenuHidden] = useState(false);
  const [showTouchPad, setShowTouchPad] = useState<boolean>(() =>
    detectTouchPrimaryDevice(),
  );
  const [connectedGamepadName, setConnectedGamepadName] = useState<
    string | null
  >(null);
  const isVerticalGame = useMemo(
    () => Boolean(game.vertical ?? lookupKnownArcadeRom(game.romName)?.vertical),
    [game.romName, game.vertical],
  );
  const targetOrientation: GameOrientation = isVerticalGame
    ? "portrait"
    : "landscape";
  const [viewportOrientation, setViewportOrientation] =
    useState<GameOrientation>(() => getCurrentViewportOrientation());
  const [cssRotated, setCssRotated] = useState(false);
  const gameCheats = useMemo(
    () => lookupArcadeCheats(game.romShortName),
    [game.romShortName],
  );
  const swapAttackJump = useMemo(
    () => Boolean(lookupKnownArcadeRom(game.romName)?.swapAttackJump),
    [game.romName],
  );
  const mapGameButton = useCallback(
    (btn: ArcadeButtonId): ArcadeButtonId => {
      if (!swapAttackJump) return btn;
      if (btn === "b") return "a";
      if (btn === "a") return "b";
      return btn;
    },
    [swapAttackJump],
  );
  const [showCheatPanel, setShowCheatPanel] = useState<boolean>(
    () => lookupArcadeCheats(game.romShortName).length > 0,
  );
  const [runningCheatId, setRunningCheatId] = useState<string | null>(null);
  const [turboMode, setTurboMode] = useState<boolean>(false);
  const [isSpinActive, setIsSpinActive] = useState<boolean>(false);
  const turboModeRef = useRef<boolean>(false);
  const isPausedRef = useRef<boolean>(false);
  const handleTogglePauseRef = useRef<() => void>(() => {});
  const turboHoldSourcesRef = useRef<Set<string>>(new Set());
  const spinHoldSourcesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    turboModeRef.current = turboMode;
  }, [turboMode]);
  useEffect(() => {
    isPausedRef.current = isPaused;
    if (!isPaused) {
      setPauseMenuHidden(false);
    }
  }, [isPaused]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [slots, setSlots] = useState<SaveStateSlotMeta[]>([]);
  const [toast, setToast] = useState<string>("");
  const [toastActive, setToastActive] = useState(false);

  const canvasHostRef = useRef<HTMLDivElement>(null);
  const nostalgistRef = useRef<Nostalgist | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const cursorTimerRef = useRef<number | null>(null);
  const isExitingRef = useRef(false);
  const pendingFullscreenRef = useRef(false);
  const wasPausedBeforeExitModalRef = useRef(false);
  const pendingStateRestoreRef = useRef<Blob | null>(null);
  const heldButtonsRef = useRef<Map<string, { button: ArcadeButtonId; player: 1 | 2 }>>(
    new Map(),
  );

  const showToast = useCallback((message: string, duration = 2600) => {
    setToast(message);
    setToastActive(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastActive(false);
    }, duration);
  }, []);

  const codeLookup = useMemo(() => buildCodeLookup(keyConfig), [keyConfig]);

  const applyKeyConfig = useCallback((next: StoredKeyConfig) => {
    setKeyConfig(next);
    saveKeyConfig(next);
  }, []);

  const handleSelectKeyPreset = useCallback(
    (presetId: Exclude<KeyPresetId, "custom">) => {
      const next = getPresetConfig(presetId);
      applyKeyConfig(next);
      setRebindingAction(null);
      const def = KEY_PRESETS.find((p) => p.id === presetId);
      if (def) {
        showToast(`⌨️ 키 프리셋 변경: ${def.name}`, 2200);
      }
    },
    [applyKeyConfig, showToast],
  );

  const refreshSlots = useCallback(
    async (core: ArcadeCoreId) => {
      const list = await source.listSaveStateSlots(core).catch(() => []);
      setSlots(list);
    },
    [source],
  );

  // Boot Nostalgist emulator whenever game or activeCore changes
  useEffect(() => {
    let cancelled = false;
    isExitingRef.current = false;

    const host = canvasHostRef.current;
    if (!host) return;

    // Fresh canvas element for each core launch
    host.innerHTML = "";
    const canvas = document.createElement("canvas");
    canvas.className = "arcade-canvas";
    canvas.tabIndex = 0;
    host.appendChild(canvas);

    setIsLoading(true);
    setBootError(null);
    setIsPaused(false);
    setIsMuted(false);
    setLoadMessage(`${game.romName} 준비 중...`);

    const onProgress = (p: LoadProgress) => {
      if (cancelled) return;
      if (p.message) setLoadMessage(p.message);
    };

    refreshSlots(activeCore);

    launchArcadeEmulator({
      canvas,
      core: activeCore,
      source,
      videoPreset,
      onProgress,
      onCoreError: (msg) => {
        if (cancelled) return;
        setBootError(
          `현재 코어(${ARCADE_CORE_MAP[activeCore].shortLabel})와 이 ROM 파일(${game.romName})의 롬셋이 일치하지 않습니다.\n(${msg})`,
        );
      },
    })
      .then(async (instance) => {
        if (cancelled) {
          try {
            instance.exit({ removeCanvas: true });
          } catch {
            // ignore
          }
          return;
        }
        nostalgistRef.current = instance;

        // If user switched video shader/quality mid-game, restore seamless snapshot
        const pendingSnapshot = pendingStateRestoreRef.current;
        pendingStateRestoreRef.current = null;
        if (pendingSnapshot) {
          try {
            await instance.loadState(pendingSnapshot);
          } catch {
            // Ignore if core state restore fails
          }
        }

        setIsLoading(false);
        canvas.focus();
        const presetInfo = VIDEO_QUALITY_PRESET_MAP[videoPreset];
        if (pendingSnapshot) {
          showToast(`🎨 화질 변경 완료: ${presetInfo.label}`, 2200);
          return;
        }
        const currentKeys = loadKeyConfig();
        const b = currentKeys.bindings;
        const moveHint = currentKeys.allowArrowFallback
          ? `${formatKeyCode(b.up)}${formatKeyCode(b.left)}${formatKeyCode(b.down)}${formatKeyCode(b.right)}/방향키`
          : `${formatKeyCode(b.up)}${formatKeyCode(b.left)}${formatKeyCode(b.down)}${formatKeyCode(b.right)}`;
        showToast(
          `${game.title} (${ARCADE_CORE_MAP[activeCore].shortLabel} · ${presetInfo.shortLabel})\n이동: ${moveHint} · 공격/점프: ${formatKeyCode(b.b)} / ${formatKeyCode(b.a)} · 코인: ${formatKeyCode(b.select)} · 시작: ${formatKeyCode(b.start)}`,
          3800,
        );
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("[web-mame] launch failed:", err);
        setIsLoading(false);
        setBootError(
          err instanceof Error
            ? err.message
            : "아케이드 ROM을 실행하는 중 오류가 발생했습니다.",
        );
      });

    return () => {
      cancelled = true;
      const inst = nostalgistRef.current;
      nostalgistRef.current = null;
      if (inst) {
        try {
          inst.exit({ removeCanvas: true });
        } catch {
          // ignore
        }
      }
      if (host) {
        host.innerHTML = "";
      }
    };
  }, [game, source, activeCore, videoPreset, refreshSlots, showToast]);

  const lockGameOrientation = useCallback(async () => {
    return lockScreenOrientation(targetOrientation);
  }, [targetOrientation]);

  const unlockGameOrientation = useCallback(() => {
    unlockScreenOrientation();
  }, []);

  const requestMaximizeScreen = useCallback(
    async (allowCssFallback = false) => {
      const { fullscreen, locked } =
        await enterFullscreenAndLock(targetOrientation);
      pendingFullscreenRef.current = !fullscreen;
      if (locked) {
        setCssRotated(false);
        return true;
      }
      if (
        allowCssFallback &&
        isMobileViewport() &&
        getCurrentViewportOrientation() !== targetOrientation
      ) {
        setCssRotated((prev) => !prev);
      }
      return fullscreen;
    },
    [targetOrientation],
  );

  // Save SRAM automatically before leaving (with short timeout so Exit never hangs)
  const performExit = useCallback(async () => {
    if (isExitingRef.current) return;
    isExitingRef.current = true;
    setShowExitConfirm(false);
    setIsSavingBeforeExit(false);
    setShowMenu(false);
    setIsPaused(false);
    unlockGameOrientation();
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    }
    const inst = nostalgistRef.current;
    if (inst) {
      try {
        const sram = await Promise.race([
          inst.saveSRAM(),
          new Promise<null>((r) => window.setTimeout(() => r(null), 1000)),
        ]);
        if (sram && sram.size > 0) {
          await Promise.race([
            source.saveSram(activeCore, sram),
            new Promise<void>((r) => window.setTimeout(r, 2000)),
          ]);
        }
      } catch {
        // Not all arcade cores produce SRAM
      }
      try {
        nostalgistRef.current = null;
        inst.exit({ removeCanvas: true });
      } catch {
        // ignore
      }
    }
    source.dispose?.();
    onExit();
  }, [activeCore, onExit, source, unlockGameOrientation]);

  const handleRequestExit = useCallback(() => {
    if (isExitingRef.current) return;
    // If still loading or failed to boot, exit immediately without prompting to save
    if (isLoading || bootError || !nostalgistRef.current) {
      performExit();
      return;
    }
    wasPausedBeforeExitModalRef.current = isPaused;
    if (!isPaused) {
      try {
        nostalgistRef.current.pause();
      } catch {
        // ignore
      }
      setIsPaused(true);
    }
    setShowMenu(false);
    setShowExitConfirm(true);
  }, [bootError, isLoading, isPaused, performExit]);

  const handleCancelExit = useCallback(() => {
    if (isSavingBeforeExit) return;
    setShowExitConfirm(false);
    if (!wasPausedBeforeExitModalRef.current && nostalgistRef.current) {
      try {
        nostalgistRef.current.resume();
      } catch {
        // ignore
      }
      setIsPaused(false);
    }
  }, [isSavingBeforeExit]);

  const handleSaveAndExit = useCallback(
    async (slot: number = selectedSlot) => {
      if (isSavingBeforeExit || isExitingRef.current) return;
      const inst = nostalgistRef.current;
      if (!inst) {
        performExit();
        return;
      }
      setIsSavingBeforeExit(true);
      try {
        const result = await Promise.race([
          inst.saveState(),
          new Promise<null>((r) => window.setTimeout(() => r(null), 4000)),
        ]);
        if (result) {
          await Promise.race([
            source.saveSaveState(
              activeCore,
              slot,
              result.state,
              result.thumbnail,
            ),
            new Promise<void>((r) => window.setTimeout(r, 4000)),
          ]);
        }
      } catch (err) {
        console.warn("[web-mame] save before exit failed:", err);
      }
      await performExit();
    },
    [activeCore, isSavingBeforeExit, performExit, selectedSlot, source],
  );

  // Lock screen orientation based on game type (portrait for vertical shmups, landscape for horizontal games)
  useEffect(() => {
    const syncViewportOrientation = () => {
      const current = getCurrentViewportOrientation();
      setViewportOrientation(current);
      if (current === targetOrientation) {
        setCssRotated(false);
      }
    };
    syncViewportOrientation();
    lockGameOrientation();
    window.addEventListener("resize", syncViewportOrientation);
    window.addEventListener("orientationchange", syncViewportOrientation);
    return () => {
      window.removeEventListener("resize", syncViewportOrientation);
      window.removeEventListener("orientationchange", syncViewportOrientation);
      unlockGameOrientation();
    };
  }, [lockGameOrientation, targetOrientation, unlockGameOrientation]);

  // Fullscreen listener (re-apply orientation lock right after entering fullscreen for Android Chrome)
  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (active) {
        pendingFullscreenRef.current = false;
        lockGameOrientation();
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, [lockGameOrientation]);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        await lockGameOrientation();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showToast("전체 화면 전환이 차단되었습니다.");
    }
  }, [lockGameOrientation, showToast]);

  const handleInsertCoin = useCallback(
    (player: 1 | 2 = 1) => {
      const inst = nostalgistRef.current;
      if (!inst) return;
      inst.press({ button: "select", player, time: 110 }).catch(() => undefined);
      showToast(player === 1 ? "🪙 1P 코인 투입!" : "🪙 2P 코인 투입!", 1200);
    },
    [showToast],
  );

  const handlePressStart = useCallback(
    (player: 1 | 2 = 1) => {
      const inst = nostalgistRef.current;
      if (!inst) return;
      inst.press({ button: "start", player, time: 110 }).catch(() => undefined);
      showToast(player === 1 ? "▶ 1P START" : "▶ 2P START", 1200);
    },
    [showToast],
  );

  const handleTogglePause = useCallback(() => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    if (isPaused) {
      inst.resume();
      setIsPaused(false);
      showToast("▶ 게임 재개", 1200);
    } else {
      inst.pause();
      setIsPaused(true);
      showToast("⏸ 일시 정지", 1200);
    }
  }, [isPaused, showToast]);

  useEffect(() => {
    handleTogglePauseRef.current = handleTogglePause;
  }, [handleTogglePause]);

  const handleToggleMute = useCallback(() => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    inst.sendCommand("MUTE");
    setIsMuted((prev) => {
      const next = !prev;
      showToast(next ? "🔇 음소거" : "🔊 소리 켜짐", 1200);
      return next;
    });
  }, [showToast]);

  const handleRestart = useCallback(() => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    inst.restart();
    setIsPaused(false);
    setShowMenu(false);
    showToast("🔄 머신 리셋", 1500);
  }, [showToast]);

  const handleSaveSlot = useCallback(
    async (slot: number) => {
      const inst = nostalgistRef.current;
      if (!inst || slotBusy) return;
      setSlotBusy("saving");
      try {
        const result = await inst.saveState();
        await source.saveSaveState(
          activeCore,
          slot,
          result.state,
          result.thumbnail,
        );
        await refreshSlots(activeCore);
        showToast(`💾 슬롯 ${slot} 저장 완료 (${source.storageLabel})`);
      } catch (err) {
        showToast(
          err instanceof Error
            ? `저장 실패: ${err.message}`
            : `슬롯 ${slot} 저장에 실패했습니다.`,
        );
      } finally {
        setSlotBusy(null);
      }
    },
    [activeCore, refreshSlots, showToast, slotBusy, source],
  );

  const handleLoadSlot = useCallback(
    async (slot: number) => {
      const inst = nostalgistRef.current;
      if (!inst || slotBusy) return;
      setSlotBusy("loading");
      try {
        const stateBlob = await source.loadSaveState(activeCore, slot);
        if (!stateBlob) {
          showToast(`슬롯 ${slot}에 저장된 데이터가 없습니다.`);
          return;
        }
        // IMPORTANT: Resume RetroArch BEFORE sending LOAD_STATE so the main loop
        // processes the state load immediately instead of stalling while paused.
        if (isPausedRef.current) {
          inst.resume();
          setIsPaused(false);
          await new Promise<void>((r) =>
            window.requestAnimationFrame(() => r()),
          );
        }
        await inst.loadState(stateBlob);
        setShowMenu(false);
        setCursorHidden(true);
        inst.getCanvas()?.focus();
        showToast(`📂 슬롯 ${slot} 불러오기 완료`, 1800);
      } catch (err) {
        showToast(
          err instanceof Error
            ? `불러오기 실패: ${err.message}`
            : `슬롯 ${slot} 불러오기에 실패했습니다.`,
        );
      } finally {
        setSlotBusy(null);
      }
    },
    [activeCore, showToast, slotBusy, source],
  );

  const handleSaveSramManual = useCallback(async () => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    try {
      const sram = await inst.saveSRAM();
      if (!sram || sram.size === 0) {
        showToast("이 게임은 하이스코어/NVRAM 저장 데이터가 아직 없습니다.");
        return;
      }
      await source.saveSram(activeCore, sram);
      showToast(`🏆 하이스코어/NVRAM 저장 완료 (${source.storageLabel})`);
    } catch (err) {
      showToast(
        err instanceof Error ? `NVRAM 저장 실패: ${err.message}` : "NVRAM 저장 실패",
      );
    }
  }, [activeCore, showToast, source]);

  const handleCaptureCover = useCallback(async () => {
    const inst = nostalgistRef.current;
    if (!inst) return;
    try {
      let pngBlob: Blob | null = null;
      try {
        pngBlob = await inst.screenshot();
      } catch {
        const canvas = inst.getCanvas();
        pngBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), "image/png"),
        );
      }
      if (!pngBlob) {
        showToast("화면을 캡처하지 못했습니다.");
        return;
      }
      if (source.canSaveCoverDirectly) {
        const bytes = new Uint8Array(await pngBlob.arrayBuffer());
        await source.saveCoverImage(bytes);
        showToast(`🖼️ 커버 이미지 저장 완료 (${source.storageLabel})`);
      } else {
        saveAs(pngBlob, `${game.romShortName}.png`);
        showToast(`🖼️ ${game.romShortName}.png 다운로드 완료`);
      }
      setShowMenu(false);
    } catch (err) {
      showToast(
        err instanceof Error ? `커버 저장 실패: ${err.message}` : "커버 저장 실패",
      );
    }
  }, [game.romShortName, showToast, source]);

  const handleSwitchCore = useCallback(
    (nextCore: ArcadeCoreId) => {
      if (nextCore === activeCore) return;
      pendingStateRestoreRef.current = null;
      setShowMenu(false);
      setActiveCore(nextCore);
      onCoreChanged?.(nextCore);
    },
    [activeCore, onCoreChanged],
  );

  const handleSelectVideoPreset = useCallback(
    async (nextPreset: VideoQualityPresetId) => {
      if (nextPreset === videoPreset) return;
      saveVideoQualityPreset(nextPreset);
      setShowMenu(false);
      const inst = nostalgistRef.current;
      if (inst && !isLoading && !bootError) {
        try {
          const snap = await Promise.race([
            inst.saveState(),
            new Promise<null>((r) => window.setTimeout(() => r(null), 1500)),
          ]);
          if (snap?.state) {
            pendingStateRestoreRef.current = snap.state;
          }
        } catch {
          pendingStateRestoreRef.current = null;
        }
      }
      setIsPaused(false);
      setVideoPreset(nextPreset);
    },
    [bootError, isLoading, videoPreset],
  );

  // Turbo Fire (연타) & 360° Lever Spin (레버 돌리기) engine
  useEffect(() => {
    const SPIN_STEPS: ArcadeButtonId[][] = [
      ["up"],
      ["up", "right"],
      ["right"],
      ["down", "right"],
      ["down"],
      ["down", "left"],
      ["left"],
      ["up", "left"],
    ];

    let turboIsDown = false;
    let spinStepIdx = 0;
    const activeSpinDirs = new Set<ArcadeButtonId>();

    const releaseTurbo = () => {
      if (turboIsDown) {
        nostalgistRef.current?.pressUp({
          button: mapGameButton("b"),
          player: 1,
        });
        turboIsDown = false;
      }
    };

    const releaseSpin = () => {
      if (activeSpinDirs.size > 0) {
        const inst = nostalgistRef.current;
        for (const dir of activeSpinDirs) {
          inst?.pressUp({ button: dir, player: 1 });
        }
        activeSpinDirs.clear();
      }
    };

    const turboTimer = window.setInterval(() => {
      const inst = nostalgistRef.current;
      if (
        !inst ||
        isLoading ||
        bootError ||
        isPaused ||
        showControlsModal ||
        showExitConfirm ||
        turboHoldSourcesRef.current.size === 0
      ) {
        releaseTurbo();
        return;
      }
      const btn = mapGameButton("b");
      if (turboIsDown) {
        inst.pressUp({ button: btn, player: 1 });
        turboIsDown = false;
      } else {
        inst.pressDown({ button: btn, player: 1 });
        turboIsDown = true;
      }
    }, 34);

    const spinTimer = window.setInterval(() => {
      const inst = nostalgistRef.current;
      if (
        !inst ||
        isLoading ||
        bootError ||
        isPaused ||
        showControlsModal ||
        showExitConfirm ||
        spinHoldSourcesRef.current.size === 0
      ) {
        releaseSpin();
        return;
      }
      const nextDirs = new Set<ArcadeButtonId>(
        SPIN_STEPS[spinStepIdx % SPIN_STEPS.length],
      );
      spinStepIdx += 1;
      for (const dir of activeSpinDirs) {
        if (!nextDirs.has(dir)) {
          inst.pressUp({ button: dir, player: 1 });
          activeSpinDirs.delete(dir);
        }
      }
      for (const dir of nextDirs) {
        if (!activeSpinDirs.has(dir)) {
          inst.pressDown({ button: dir, player: 1 });
          activeSpinDirs.add(dir);
        }
      }
    }, 28);

    return () => {
      window.clearInterval(turboTimer);
      window.clearInterval(spinTimer);
      releaseTurbo();
      releaseSpin();
    };
  }, [bootError, isLoading, isPaused, mapGameButton, showControlsModal, showExitConfirm]);

  // Live-remappable physical-code keyboard router (immune to Korean IME, zero restart on rebind!)
  useEffect(() => {
    const releaseAllHeld = () => {
      const inst = nostalgistRef.current;
      if (inst) {
        for (const target of heldButtonsRef.current.values()) {
          try {
            inst.pressUp({ button: target.button, player: target.player });
          } catch {
            // ignore
          }
        }
      }
      heldButtonsRef.current.clear();
      for (const key of Array.from(turboHoldSourcesRef.current)) {
        if (key.startsWith("key:")) turboHoldSourcesRef.current.delete(key);
      }
      for (const key of Array.from(spinHoldSourcesRef.current)) {
        if (key.startsWith("key:")) spinHoldSourcesRef.current.delete(key);
      }
      setIsSpinActive(spinHoldSourcesRef.current.size > 0);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Exit confirmation modal intercepts Escape
      if (showExitConfirm) {
        if (e.code === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          handleCancelExit();
        }
        return;
      }

      // Interactive key rebinding inside the Controls Modal
      if (showControlsModal) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (rebindingAction) {
          if (e.code === "Escape") {
            setRebindingAction(null);
            return;
          }
          if (e.code === "MetaLeft" || e.code === "MetaRight") return;
          const nextBindings = { ...keyConfig.bindings, [rebindingAction]: e.code };
          applyKeyConfig({
            preset: "custom",
            bindings: nextBindings,
            allowArrowFallback: keyConfig.allowArrowFallback,
          });
          setRebindingAction(null);
          return;
        }
        if (e.code === "Escape") {
          setShowControlsModal(false);
        }
        return;
      }

      const inst = nostalgistRef.current;
      if (!inst) return;

      // Allow browser system shortcuts (Cmd+R, Cmd+W, Ctrl+R, etc.)
      if (e.metaKey) return;

      if (e.code === "F5") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          handleSaveSlot(selectedSlot);
        }
        return;
      }
      if (e.code === "F6" || e.code === "F8") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          handleLoadSlot(selectedSlot);
        }
        return;
      }
      if (e.code === "F7") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          const nextSlot = ((selectedSlot % 3) + 1) as 1 | 2 | 3;
          setSelectedSlot(nextSlot);
          const hasData = slots.some((s) => s.slot === nextSlot);
          showToast(
            `💾 현재 슬롯: 슬롯 ${nextSlot} (${hasData ? "저장됨" : "비어 있음"})`,
            1600,
          );
        }
        return;
      }
      if (
        (e.code === "Escape" ||
          (e.code === "KeyP" && !codeLookup.has("KeyP"))) &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          handleTogglePause();
        }
        return;
      }

      // Dedicated Turbo Fire hold keys (H or T)
      if (
        (e.code === "KeyH" || e.code === "KeyT") &&
        !e.ctrlKey &&
        !e.altKey &&
        !codeLookup.has(e.code)
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        turboHoldSourcesRef.current.add(`key:${e.code}`);
        return;
      }

      // Dedicated 360° Lever Spin hold keys (G or R)
      if (
        (e.code === "KeyG" || e.code === "KeyR") &&
        !e.ctrlKey &&
        !e.altKey &&
        !codeLookup.has(e.code)
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        spinHoldSourcesRef.current.add(`key:${e.code}`);
        setIsSpinActive(true);
        return;
      }

      const mapped = codeLookup.get(e.code);
      if (mapped) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (mapped.button === "b" && mapped.player === 1 && turboModeRef.current) {
          turboHoldSourcesRef.current.add(`key:${e.code}`);
          return;
        }
        if (!e.repeat && !heldButtonsRef.current.has(e.code)) {
          const resolved = {
            button: mapGameButton(mapped.button),
            player: mapped.player,
          };
          heldButtonsRef.current.set(e.code, resolved);
          inst.pressDown({ button: resolved.button, player: resolved.player });
        }
        return;
      }

      // Block unmapped keys from accidentally triggering RetroArch's raw default bindings
      if (!e.ctrlKey && !e.altKey && e.code !== "F11" && e.code !== "F12") {
        e.stopImmediatePropagation();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (showControlsModal || showExitConfirm) {
        e.stopImmediatePropagation();
        return;
      }
      if (turboHoldSourcesRef.current.delete(`key:${e.code}`)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      if (spinHoldSourcesRef.current.delete(`key:${e.code}`)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setIsSpinActive(spinHoldSourcesRef.current.size > 0);
      }
      const inst = nostalgistRef.current;
      if (!inst) return;
      const held = heldButtonsRef.current.get(e.code) ?? codeLookup.get(e.code);
      if (held) {
        e.preventDefault();
        e.stopImmediatePropagation();
        heldButtonsRef.current.delete(e.code);
        inst.pressUp({ button: held.button, player: held.player });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", releaseAllHeld);
    return () => {
      releaseAllHeld();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", releaseAllHeld);
    };
  }, [
    applyKeyConfig,
    codeLookup,
    handleCancelExit,
    handleLoadSlot,
    handleSaveSlot,
    handleTogglePause,
    keyConfig,
    mapGameButton,
    rebindingAction,
    selectedSlot,
    showControlsModal,
    showExitConfirm,
    showToast,
    slots,
  ]);

  const handleTouchDown = useCallback(
    (button: ArcadeButtonId) => {
      if (button === "b" && turboModeRef.current) {
        turboHoldSourcesRef.current.add("touch:b");
        return;
      }
      nostalgistRef.current?.pressDown({
        button: mapGameButton(button),
        player: 1,
      });
    },
    [mapGameButton],
  );

  const handleTouchUp = useCallback(
    (button: ArcadeButtonId) => {
      if (button === "b" && turboHoldSourcesRef.current.delete("touch:b")) {
        return;
      }
      nostalgistRef.current?.pressUp({
        button: mapGameButton(button),
        player: 1,
      });
    },
    [mapGameButton],
  );

  const handleTouchTurboDown = useCallback(() => {
    turboHoldSourcesRef.current.add("touch:turbo");
  }, []);

  const handleTouchTurboUp = useCallback(() => {
    turboHoldSourcesRef.current.delete("touch:turbo");
  }, []);

  const handleRunCheatMacro = useCallback(
    async (cheat: ArcadeCheatEntry) => {
      const inst = nostalgistRef.current;
      if (!inst || runningCheatId) return;
      setRunningCheatId(cheat.id);
      try {
        for (const btn of cheat.sequence) {
          inst.pressDown({ button: btn, player: 1 });
          await new Promise((r) => window.setTimeout(r, 75));
          inst.pressUp({ button: btn, player: 1 });
          await new Promise((r) => window.setTimeout(r, 75));
        }
        showToast(`✨ ${cheat.name} 커맨드 입력 완료!`);
      } finally {
        setRunningCheatId(null);
      }
    },
    [runningCheatId, showToast],
  );

  // Physical Gamepad bridge (Razer Kishi, Backbone, GameSir, Xbox, DualSense, 8BitDo)
  useEffect(() => {
    if (typeof window === "undefined" || !navigator.getGamepads) return;

    const STICK_DEADZONE = 0.35;
    const prevPressed = new Set<ArcadeButtonId>();
    let prevPauseShortcut = false;
    let rafId = 0;
    let lastConnectedId: string | null = null;

    const releaseAllGamepadButtons = () => {
      const inst = nostalgistRef.current;
      for (const btn of prevPressed) {
        inst?.pressUp({ button: mapGameButton(btn), player: 1 });
      }
      prevPressed.clear();
      turboHoldSourcesRef.current.delete("gamepad:r2");
      turboHoldSourcesRef.current.delete("gamepad:b");
      if (spinHoldSourcesRef.current.delete("gamepad:l2")) {
        setIsSpinActive(spinHoldSourcesRef.current.size > 0);
      }
    };

    const getPrimaryGamepad = (): Gamepad | null => {
      try {
        const pads = navigator.getGamepads();
        if (!pads) return null;
        for (let i = 0; i < pads.length; i++) {
          const gp = pads[i];
          if (gp && gp.connected) return gp;
        }
      } catch {
        // Ignore SecurityError / unsupported contexts
      }
      return null;
    };

    const isBtnPressed = (gp: Gamepad, idx: number): boolean => {
      const b = gp.buttons[idx];
      if (!b) return false;
      return b.pressed || b.value > 0.5;
    };

    const syncConnectionState = (gp: Gamepad | null, notify: boolean) => {
      const nextId = gp ? gp.id || "Gamepad" : null;
      if (nextId === lastConnectedId) return;
      lastConnectedId = nextId;
      setConnectedGamepadName(nextId);

      if (nextId) {
        // Auto-hide unnecessary overlays/toolbars and maximize screen when a gamepad is detected
        setShowTouchPad(false);
        setShowKeyHintBar(false);
        setShowCheatPanel(false);
        setShowMenu(false);
        setHideChrome(true);
        requestMaximizeScreen();
        if (notify) {
          showToast(
            `🎮 게임패드 인식됨 — 불필요한 창 숨김 · 화면 최대화 (${isVerticalGame ? "세로 고정" : "가로 고정"})`,
          );
        }
      } else {
        releaseAllGamepadButtons();
        setHideChrome(false);
        pendingFullscreenRef.current = false;
        if (detectTouchPrimaryDevice()) {
          setShowTouchPad(true);
        }
        if (notify) {
          showToast("게임패드 연결 해제됨");
        }
      }
    };

    const onGamepadConnected = (e: GamepadEvent) => {
      syncConnectionState(e.gamepad, true);
    };

    const onGamepadDisconnected = () => {
      syncConnectionState(getPrimaryGamepad(), true);
    };

    // Detect already-plugged USB-C / Lightning controllers (e.g. Razer Kishi) immediately
    const initialPad = getPrimaryGamepad();
    if (initialPad) {
      syncConnectionState(initialPad, true);
    }

    const poll = () => {
      const gp = getPrimaryGamepad();
      if (gp && !lastConnectedId) {
        syncConnectionState(gp, true);
      } else if (!gp && lastConnectedId) {
        syncConnectionState(null, true);
      }

      const inst = nostalgistRef.current;
      if (!gp || !inst || isLoading || bootError || showControlsModal || showExitConfirm) {
        prevPauseShortcut = false;
        if (prevPressed.size > 0) {
          releaseAllGamepadButtons();
        }
        rafId = window.requestAnimationFrame(poll);
        return;
      }

      // Pause menu shortcut: L3 (10), R3 (11), Home/Guide (16), or Select (8) + Start (9)
      const selectPressed = isBtnPressed(gp, 8);
      const startPressed = isBtnPressed(gp, 9);
      const pauseShortcutPressed =
        isBtnPressed(gp, 10) ||
        isBtnPressed(gp, 11) ||
        isBtnPressed(gp, 16) ||
        (selectPressed && startPressed);

      if (pauseShortcutPressed && !prevPauseShortcut) {
        prevPauseShortcut = true;
        releaseAllGamepadButtons();
        handleTogglePauseRef.current();
        rafId = window.requestAnimationFrame(poll);
        return;
      }
      prevPauseShortcut = pauseShortcutPressed;

      if (isPausedRef.current) {
        if (prevPressed.size > 0) {
          releaseAllGamepadButtons();
        }
        rafId = window.requestAnimationFrame(poll);
        return;
      }

      const nextPressed = new Set<ArcadeButtonId>();

      // Left analog stick
      const axX = gp.axes[0] ?? 0;
      const axY = gp.axes[1] ?? 0;
      if (axX < -STICK_DEADZONE) nextPressed.add("left");
      if (axX > STICK_DEADZONE) nextPressed.add("right");
      if (axY < -STICK_DEADZONE) nextPressed.add("up");
      if (axY > STICK_DEADZONE) nextPressed.add("down");

      // Standard D-Pad buttons (12: Up, 13: Down, 14: Left, 15: Right)
      if (isBtnPressed(gp, 12)) nextPressed.add("up");
      if (isBtnPressed(gp, 13)) nextPressed.add("down");
      if (isBtnPressed(gp, 14)) nextPressed.add("left");
      if (isBtnPressed(gp, 15)) nextPressed.add("right");

      // Non-standard Android HID D-Pad hat fallback (axes 6/7)
      if (gp.mapping !== "standard" && gp.axes.length >= 8) {
        const hatX = gp.axes[6] ?? 0;
        const hatY = gp.axes[7] ?? 0;
        if (hatX < -0.5) nextPressed.add("left");
        if (hatX > 0.5) nextPressed.add("right");
        if (hatY < -0.5) nextPressed.add("up");
        if (hatY > 0.5) nextPressed.add("down");
      }

      // Action buttons (Xbox / Razer Kishi / Backbone / PlayStation standard layout)
      // X (left, idx 2) -> Btn 1 (b / 공격), A (bottom, idx 0) -> Btn 2 (a / 점프)
      // Y (top, idx 3) -> Btn 3 (y), B (right, idx 1) -> Btn 4 (x)
      // LB -> Btn 5 (l), RB -> Btn 6 (r), View/Select -> Coin (select), Menu/Start -> 1P (start)
      // R2 (RT, idx 7) -> Dedicated Turbo Fire (연타), L2 (LT, idx 6) -> Dedicated 360° Lever Spin (레버 돌리기)
      const r2Pressed = isBtnPressed(gp, 7);
      const l2Pressed = isBtnPressed(gp, 6);

      if (r2Pressed) {
        turboHoldSourcesRef.current.add("gamepad:r2");
      } else {
        turboHoldSourcesRef.current.delete("gamepad:r2");
      }

      if (l2Pressed) {
        if (!spinHoldSourcesRef.current.has("gamepad:l2")) {
          spinHoldSourcesRef.current.add("gamepad:l2");
          setIsSpinActive(true);
        }
      } else if (spinHoldSourcesRef.current.delete("gamepad:l2")) {
        setIsSpinActive(spinHoldSourcesRef.current.size > 0);
      }

      const btnXPressed = isBtnPressed(gp, 2);
      if (btnXPressed && turboModeRef.current) {
        turboHoldSourcesRef.current.add("gamepad:b");
      } else {
        turboHoldSourcesRef.current.delete("gamepad:b");
        if (btnXPressed) nextPressed.add("b");
      }
      if (isBtnPressed(gp, 0)) nextPressed.add("a");
      if (isBtnPressed(gp, 3)) nextPressed.add("y");
      if (isBtnPressed(gp, 1)) nextPressed.add("x");
      if (isBtnPressed(gp, 4)) nextPressed.add("l");
      if (isBtnPressed(gp, 5)) nextPressed.add("r");
      if (isBtnPressed(gp, 8)) nextPressed.add("select");
      if (isBtnPressed(gp, 9)) nextPressed.add("start");

      // Emit only edge transitions
      for (const btn of prevPressed) {
        if (!nextPressed.has(btn)) {
          inst.pressUp({ button: mapGameButton(btn), player: 1 });
          prevPressed.delete(btn);
        }
      }
      for (const btn of nextPressed) {
        if (!prevPressed.has(btn)) {
          inst.pressDown({ button: mapGameButton(btn), player: 1 });
          prevPressed.add(btn);
        }
      }

      rafId = window.requestAnimationFrame(poll);
    };

    window.addEventListener("gamepadconnected", onGamepadConnected);
    window.addEventListener("gamepaddisconnected", onGamepadDisconnected);
    rafId = window.requestAnimationFrame(poll);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("gamepadconnected", onGamepadConnected);
      window.removeEventListener("gamepaddisconnected", onGamepadDisconnected);
      releaseAllGamepadButtons();
    };
  }, [
    bootError,
    isLoading,
    isVerticalGame,
    mapGameButton,
    requestMaximizeScreen,
    showControlsModal,
    showExitConfirm,
    showToast,
  ]);

  const slotMap = new Map(slots.map((s) => [s.slot, s]));

  const shouldHideCursor =
    cursorHidden &&
    !isLoading &&
    !bootError &&
    !isPaused &&
    !showMenu &&
    !showExitConfirm &&
    !showControlsModal;

  useEffect(() => {
    return () => {
      if (cursorTimerRef.current !== null) {
        window.clearTimeout(cursorTimerRef.current);
      }
    };
  }, []);

  const handleScreenMouseMove = useCallback(() => {
    if (cursorTimerRef.current !== null) {
      window.clearTimeout(cursorTimerRef.current);
    }
    setCursorHidden(false);
    cursorTimerRef.current = window.setTimeout(() => {
      setCursorHidden(true);
    }, 1500);
  }, []);

  const isOrientationMismatch =
    isMobileViewport() &&
    viewportOrientation !== targetOrientation &&
    !cssRotated;

  return (
    <div
      class={`game ${isVerticalGame ? "game--vertical" : "game--horizontal"} ${hideChrome ? "game--immersive" : ""} ${cssRotated ? "game--css-rotate" : ""}`}
    >
      {/* Navigation Sidebar (Landscape) / Top Bar (Portrait) — hidden in gamepad immersive mode */}
      {(!hideChrome || isLoading || Boolean(bootError)) && (
      <div class="game__header">
        <div class="game__header__nav">
          {/* Exit to Launcher (Always visible first so it's never clipped on mobile) */}
          <button
            type="button"
            class="game__header__item bg-rose-500/20 text-rose-300 hover:bg-rose-500/35 hover:text-white"
            title="게임 종료 (목록으로 돌아가기)"
            onClick={handleRequestExit}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>

          {/* Pause / Resume (Always visible second) */}
          <button
            type="button"
            class={`game__header__item ${isPaused ? "bg-amber-500 text-gray-950" : "bg-amber-500/15 text-amber-300 hover:bg-amber-500/30"}`}
            title={isPaused ? "게임 재개 (P)" : "일시 정지 (P)"}
            onClick={handleTogglePause}
          >
            {isPaused ? (
              <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
            ) : (
              <svg class="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
              </svg>
            )}
          </button>

          {/* Menu Toggle */}
          <button
            type="button"
            class={`game__header__item ${showMenu ? "bg-rose-500/30 text-rose-300" : ""}`}
            title="메뉴 (세이브 슬롯 / 코어 변경 / 커버 저장)"
            onClick={() => setShowMenu((v) => !v)}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>

          {/* Insert Coin */}
          <button
            type="button"
            class="game__header__item text-amber-300"
            title="1P 코인 투입 (단축키: 5 또는 우측 Shift)"
            onClick={() => handleInsertCoin(1)}
          >
            <span class="font-mono font-black text-[11px] leading-none block px-0.5">
              COIN
            </span>
          </button>

          {/* 1P Start */}
          <button
            type="button"
            class="game__header__item text-rose-300"
            title="1P 시작 (단축키: 1 또는 Enter)"
            onClick={() => handlePressStart(1)}
          >
            <span class="font-mono font-black text-[11px] leading-none block px-0.5">
              1P
            </span>
          </button>

          {/* Quick Save / Load Current Slot */}
          <button
            type="button"
            class="game__header__item"
            title={`슬롯 ${selectedSlot} 빠른 저장 (F5)`}
            onClick={() => handleSaveSlot(selectedSlot)}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" />
            </svg>
          </button>

          <button
            type="button"
            class="game__header__item"
            title={`슬롯 ${selectedSlot} 빠른 불러오기 (F6 / F8)`}
            onClick={() => handleLoadSlot(selectedSlot)}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
            </svg>
          </button>

          {/* Turbo Fire Mode Toggle (연타 모드 ON/OFF) */}
          <button
            type="button"
            class={`game__header__item ${turboMode ? "bg-amber-500 text-gray-950 font-bold" : "text-amber-300/80"}`}
            title={
              turboMode
                ? "연타 모드 켜짐 (공격 버튼 누르고 있으면 자동 연타 · 클릭해 끄기)"
                : "연타 모드 켜기 (또는 키보드 H/T · 패드 R2 홀드)"
            }
            onClick={() => {
              setTurboMode((prev) => {
                const next = !prev;
                showToast(
                  next
                    ? "⚡ 연타 모드 ON (공격 키 꾹 누르면 자동 연타)"
                    : "연타 모드 OFF",
                  1600,
                );
                return next;
              });
            }}
          >
            <span class="text-sm leading-none block">⚡</span>
          </button>

          {/* 360° Lever Spin Hold Button (레버 돌리기) */}
          <button
            type="button"
            class={`game__header__item ${isSpinActive ? "bg-sky-500 text-gray-950" : "text-sky-300/90"}`}
            title="레버 돌리기 (누르고 있으면 360° 고속 회전 · 키보드 G/R · 패드 L2)"
            onPointerDown={(e) => {
              e.preventDefault();
              (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId);
              spinHoldSourcesRef.current.add("toolbar");
              setIsSpinActive(true);
            }}
            onPointerUp={(e) => {
              e.preventDefault();
              spinHoldSourcesRef.current.delete("toolbar");
              setIsSpinActive(spinHoldSourcesRef.current.size > 0);
            }}
            onPointerCancel={() => {
              spinHoldSourcesRef.current.delete("toolbar");
              setIsSpinActive(spinHoldSourcesRef.current.size > 0);
            }}
          >
            <span class="text-sm leading-none block">🌀</span>
          </button>

          {/* Keymap / Controls Settings */}
          <button
            type="button"
            class={`game__header__item ${showControlsModal ? "text-amber-300 bg-amber-500/20" : ""}`}
            title="조작키 설정 (WASD+JKL / 방향키+ZXC / 직접 지정)"
            onClick={() => {
              setShowMenu(false);
              setShowControlsModal(true);
            }}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M3 7a2 2 0 012-2h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7zm4 3h.01M10 10h.01M14 10h.01M17 10h.01M7 14h10" />
            </svg>
          </button>

          {/* Cheat Sheet Toggle (shown for games with built-in secret commands) */}
          {gameCheats.length > 0 && (
            <button
              type="button"
              class={`game__header__item ${showCheatPanel ? "text-amber-300 bg-amber-500/20" : "text-amber-300/80"}`}
              title="치트키 / 비밀 커맨드 보기"
              onClick={() => setShowCheatPanel((v) => !v)}
            >
              <span class="text-sm leading-none">✨</span>
            </button>
          )}

          {/* Virtual Arcade Pad Toggle */}
          <button
            type="button"
            class={`game__header__item ${showTouchPad ? "text-sky-300 bg-sky-500/20" : ""}`}
            title="가상 아케이드 스틱 / 버튼 표시 전환"
            onClick={() => setShowTouchPad((v) => !v)}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 5v2m0 4v2m0 4v2M5 5a2 2 0 00-2 2v3a2 2 0 110 4v3a2 2 0 002 2h14a2 2 0 002-2v-3a2 2 0 110-4V7a2 2 0 00-2-2H5z" />
            </svg>
          </button>

          {/* Fullscreen */}
          <button
            type="button"
            class="game__header__item"
            title={isFullscreen ? "전체 화면 종료" : "전체 화면"}
            onClick={toggleFullscreen}
          >
            <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
            </svg>
          </button>

          {/* Exit to Launcher */}
        </div>

        {/* Slide-out Function Drawer */}
        {showMenu && (
          <div class="game__header__fns game__header__fns--toggled w-72 max-h-[85vh] overflow-y-auto">
            <div class="px-4 py-2.5 border-b border-gray-700/80">
              <div class="text-xs font-bold text-gray-100 truncate">
                {game.title}
              </div>
              <div class="text-[11px] font-mono text-gray-400 flex items-center justify-between mt-0.5">
                <span>{game.romName}</span>
                <span class="px-1.5 py-0.5 rounded bg-gray-900 text-rose-300">
                  {source.storageLabel}
                </span>
              </div>
            </div>

            {/* Save State Slots */}
            <div class="px-3 py-2.5 border-b border-gray-700/80">
              <div class="text-[11px] font-semibold text-gray-400 mb-2">
                즉시 저장 슬롯 ({ARCADE_CORE_MAP[activeCore].shortLabel})
              </div>
              <div class="space-y-1.5">
                {[1, 2, 3].map((slot) => {
                  const meta = slotMap.get(slot);
                  return (
                    <div
                      key={slot}
                      class="flex items-center justify-between gap-2 rounded-lg bg-gray-900/90 border border-gray-700/70 px-2.5 py-1.5"
                    >
                      <div class="flex items-center gap-2 min-w-0">
                        {meta?.thumbnailUrl ? (
                          <img
                            src={meta.thumbnailUrl}
                            alt={`슬롯 ${slot}`}
                            class="w-9 h-7 rounded object-cover border border-gray-700 shrink-0"
                          />
                        ) : (
                          <div class="w-9 h-7 rounded bg-gray-800 border border-gray-700/70 flex items-center justify-center text-[10px] font-mono text-gray-500 shrink-0">
                            #{slot}
                          </div>
                        )}
                        <div class="min-w-0">
                          <div class="text-xs font-medium text-gray-200">
                            슬롯 {slot}
                          </div>
                          <div class="text-[10px] text-gray-500 truncate">
                            {meta ? formatSlotTime(meta.updatedAt) : "비어 있음"}
                          </div>
                        </div>
                      </div>
                      <div class="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          class="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/35 text-rose-300 text-[11px] font-semibold"
                          onClick={() => handleSaveSlot(slot)}
                        >
                          저장
                        </button>
                        <button
                          type="button"
                          disabled={!meta}
                          class={`px-2 py-1 rounded text-[11px] font-semibold ${
                            meta
                              ? "bg-sky-500/20 hover:bg-sky-500/35 text-sky-300"
                              : "bg-gray-800 text-gray-600 cursor-not-allowed"
                          }`}
                          onClick={() => handleLoadSlot(slot)}
                        >
                          로드
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Video Quality / Shader Presets */}
            <div class="px-3 py-2.5 border-b border-gray-700/80">
              <div class="text-[11px] font-semibold text-gray-400 mb-1.5">
                화질 / 셰이더 필터
              </div>
              <div class="grid grid-cols-2 gap-1">
                {VIDEO_QUALITY_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    title={preset.description}
                    class={`px-2 py-1.5 rounded text-[11px] font-medium text-left border transition-colors ${
                      videoPreset === preset.id
                        ? "border-amber-400 bg-amber-500/20 text-amber-200"
                        : "border-gray-700 bg-gray-900/70 text-gray-300 hover:bg-gray-700/70"
                    }`}
                    onClick={() => handleSelectVideoPreset(preset.id)}
                  >
                    {preset.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            {/* Core Switcher */}
            <div class="px-3 py-2.5 border-b border-gray-700/80">
              <div class="text-[11px] font-semibold text-gray-400 mb-1.5">
                에뮬레이터 코어 변경
              </div>
              <div class="grid grid-cols-2 gap-1">
                {ARCADE_CORES.map((core) => (
                  <button
                    key={core.id}
                    type="button"
                    class={`px-2 py-1.5 rounded text-[11px] font-medium text-left border transition-colors ${
                      activeCore === core.id
                        ? "border-rose-500 bg-rose-500/20 text-rose-200"
                        : "border-gray-700 bg-gray-900/70 text-gray-300 hover:bg-gray-700/70"
                    }`}
                    onClick={() => handleSwitchCore(core.id)}
                  >
                    {core.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            {/* Quick Actions */}
            <div class="py-1">
              <button
                type="button"
                class="game__header__fns__item"
                onClick={() => {
                  handleInsertCoin(2);
                  setShowMenu(false);
                }}
              >
                <span>🪙</span>
                <span>2P 코인 투입 (6)</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={() => {
                  handlePressStart(2);
                  setShowMenu(false);
                }}
              >
                <span>🎮</span>
                <span>2P START (2)</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={handleToggleMute}
              >
                <span>{isMuted ? "🔊" : "🔇"}</span>
                <span>{isMuted ? "음소거 해제" : "음소거"}</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={() => setCrtEnabled((v) => !v)}
              >
                <span>📺</span>
                <span>CRT 스캔라인: {crtEnabled ? "켜짐" : "꺼짐"}</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={() => setFillScreen((v) => !v)}
              >
                <span>📐</span>
                <span>
                  화면 비율: {fillScreen ? "화면 채우기" : "원본 비율"}
                </span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={handleSaveSramManual}
              >
                <span>🏆</span>
                <span>하이스코어 / NVRAM 수동 저장</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={handleCaptureCover}
              >
                <span>🖼️</span>
                <span>현재 화면을 커버 이미지로 저장</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={() => {
                  setShowMenu(false);
                  setShowControlsModal(true);
                }}
              >
                <span>⌨️</span>
                <span>조작키 설정 / 프리셋 변경</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item"
                onClick={() => {
                  setShowMenu(false);
                  setHideChrome(true);
                  setShowKeyHintBar(false);
                  setShowCheatPanel(false);
                  requestMaximizeScreen(true);
                }}
              >
                <span>🖥️</span>
                <span>화면 최대화 (툴바 숨김 · {isVerticalGame ? "세로 고정" : "가로 고정"})</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item text-amber-300"
                onClick={handleRestart}
              >
                <span>🔄</span>
                <span>아케이드 머신 리셋</span>
              </button>
              <button
                type="button"
                class="game__header__fns__item text-rose-300"
                onClick={handleRequestExit}
              >
                <span>🚪</span>
                <span>런처로 돌아가기</span>
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {/* Main Arcade Screen */}
      <div
        class={`game__screen ${fillScreen ? "game__screen--fill" : ""} ${VIDEO_QUALITY_PRESET_MAP[videoPreset].pixelatedCanvas ? "game__screen--pixelated" : ""} ${shouldHideCursor ? "game__screen--hide-cursor" : ""}`}
        onMouseMove={handleScreenMouseMove}
        onClick={() => {
          if (showMenu) setShowMenu(false);
          if (pendingFullscreenRef.current) {
            requestMaximizeScreen();
          }
          setCursorHidden(true);
          nostalgistRef.current?.getCanvas()?.focus();
        }}
      >
        <div ref={canvasHostRef} class="arcade-canvas-host" />

        {/* Subtle floating restore button when toolbar is auto-hidden (e.g. gamepad immersive mode) */}
        {hideChrome && !isLoading && !bootError && !showExitConfirm && (
          <div class="absolute top-2 left-2 z-30 flex items-center gap-1.5 opacity-35 hover:opacity-100 active:opacity-100 transition-opacity">
            <button
              type="button"
              class="px-2.5 py-1.5 rounded-full bg-gray-900/85 border border-gray-700/80 text-gray-100 text-[11px] font-bold shadow-lg backdrop-blur-sm"
              title="툴바 / 메뉴 표시"
              onClick={(e) => {
                e.stopPropagation();
                setHideChrome(false);
              }}
            >
              ☰ 메뉴
            </button>
            <button
              type="button"
              class="px-2.5 py-1.5 rounded-full bg-rose-600/80 border border-rose-400/60 text-white text-[11px] font-bold shadow-lg backdrop-blur-sm"
              title="게임 종료"
              onClick={(e) => {
                e.stopPropagation();
                handleRequestExit();
              }}
            >
              ✕ 종료
            </button>
            {cssRotated && (
              <button
                type="button"
                class="px-2.5 py-1.5 rounded-full bg-amber-500/85 border border-amber-300/70 text-gray-950 text-[11px] font-bold shadow-lg backdrop-blur-sm"
                title="강제 회전 해제"
                onClick={(e) => {
                  e.stopPropagation();
                  setCssRotated(false);
                }}
              >
                🔄 회전 해제
              </button>
            )}
          </div>
        )}

        {/* One-tap Orientation / Fullscreen Button when mobile viewport doesn't match game orientation */}
        {isOrientationMismatch && !isLoading && !bootError && !showExitConfirm && (
          <button
            type="button"
            class="absolute top-2 right-2 z-30 px-3 py-1.5 rounded-full bg-amber-500/90 hover:bg-amber-400 text-gray-950 text-[11px] font-extrabold shadow-xl border border-amber-200/70 backdrop-blur-sm"
            onClick={(e) => {
              e.stopPropagation();
              requestMaximizeScreen(true);
            }}
          >
            🔄 {isVerticalGame ? "세로 화면 고정" : "가로 화면 전환"}
          </button>
        )}

        {/* Subtle CRT Scanlines Overlay */}
        {crtEnabled && !isLoading && !bootError && (
          <div class="crt-overlay pointer-events-none" />
        )}

        {/* Loading Overlay */}
        {isLoading && (
          <div class="absolute inset-0 z-20 flex flex-col items-center justify-center bg-gray-950/95 px-6 text-center">
            <div class="w-11 h-11 rounded-full border-4 border-rose-500/30 border-t-rose-500 animate-spin mb-4" />
            <div class="text-sm font-bold text-gray-100">{game.title}</div>
            <div class="text-xs text-gray-400 font-mono mt-1">
              {loadMessage}
            </div>
            <div class="text-[11px] text-gray-500 mt-3">
              최초 코어 로딩 시 6~10MB WASM 바이너리를 내려받으며, 이후 브라우저에 캐시됩니다.
            </div>
          </div>
        )}

        {/* Boot Error Overlay */}
        {bootError && (
          <div class="absolute inset-0 z-20 flex flex-col items-center justify-center bg-gray-950/95 px-6 text-center">
            <div class="max-w-md w-full rounded-2xl border border-rose-500/40 bg-gray-900 p-6 shadow-2xl">
              <div class="text-lg font-bold text-rose-400 mb-2">
                ROM 실행에 실패했습니다
              </div>
              <p class="text-xs text-gray-300 leading-relaxed mb-4 break-words">
                {bootError}
              </p>
              <div class="text-[11px] text-gray-400 bg-gray-950 rounded-lg p-3 text-left space-y-1 mb-4">
                <div>• ROM이 선택한 코어({ARCADE_CORE_MAP[activeCore].shortLabel}) 롬셋과 호환되지 않을 수 있습니다.</div>
                <div>• 네오지오 게임은 폴더에 <code class="text-amber-300">neogeo.zip</code> BIOS가 함께 있어야 합니다.</div>
                <div>• 아래 버튼으로 다른 코어(FBNeo ↔ MAME 2003+)로 바로 재시도해 보세요.</div>
              </div>
              <div class="flex flex-wrap items-center justify-center gap-2">
                {ARCADE_CORES.filter((c) => c.id !== activeCore).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    class="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs text-gray-200 font-medium"
                    onClick={() => handleSwitchCore(c.id)}
                  >
                    {c.shortLabel}로 재시도
                  </button>
                ))}
                <button
                  type="button"
                  class="px-4 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold"
                  onClick={performExit}
                >
                  런처로 돌아가기
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Paused Overlay */}
        {isPaused && !isLoading && !bootError && !showExitConfirm && (
          <>
            {/* Compact corner pill while peeking at the paused screen */}
            <div
              class={`absolute top-3 right-3 z-30 flex items-center gap-1.5 transition-all duration-200 ease-out ${
                pauseMenuHidden
                  ? "opacity-100 translate-y-0 pointer-events-auto"
                  : "opacity-0 -translate-y-2 pointer-events-none"
              }`}
            >
              <button
                type="button"
                class="px-3 py-1.5 rounded-full bg-gray-900/80 hover:bg-gray-900 border border-amber-400/50 text-amber-200 text-xs font-bold shadow-xl backdrop-blur-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setPauseMenuHidden(false);
                }}
              >
                ⏸ 메뉴 보이기
              </button>
              <button
                type="button"
                class="px-3 py-1.5 rounded-full bg-amber-500/90 hover:bg-amber-400 text-gray-950 text-xs font-extrabold shadow-xl"
                onClick={(e) => {
                  e.stopPropagation();
                  handleTogglePause();
                }}
              >
                ▶ 계속
              </button>
            </div>

            {/* Full pause menu modal with smooth fade/scale transition */}
            <div
              class={`absolute inset-0 z-30 flex items-center justify-center p-4 transition-all duration-200 ease-out ${
                pauseMenuHidden
                  ? "opacity-0 pointer-events-none bg-transparent"
                  : pauseTransparent
                    ? "opacity-100 pointer-events-auto bg-transparent"
                    : "opacity-100 pointer-events-auto bg-black/65 backdrop-blur-sm"
              }`}
              onClick={() => setPauseMenuHidden(true)}
            >
              <div
                class={`w-full max-w-xs max-h-[92vh] overflow-y-auto rounded-2xl border p-4 shadow-2xl text-center space-y-2.5 transition-all duration-200 ease-out ${
                  pauseMenuHidden
                    ? "scale-95 translate-y-1 opacity-0"
                    : pauseTransparent
                      ? "scale-100 translate-y-0 border-white/25 bg-gray-950/35 opacity-55 hover:opacity-95"
                      : "scale-100 translate-y-0 border-gray-700 bg-gray-900/95 opacity-100"
                }`}
                onClick={(e) => e.stopPropagation()}
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="text-base font-extrabold text-amber-300">
                    ⏸ 일시 정지
                  </div>
                  <div class="flex items-center gap-1">
                    <button
                      type="button"
                      class={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
                        pauseTransparent
                          ? "border-sky-400/70 bg-sky-500/25 text-sky-200"
                          : "border-gray-700 bg-gray-800/80 text-gray-300 hover:bg-gray-700"
                      }`}
                      title="정지 메뉴 투명도 전환"
                      onClick={() => {
                        setPauseTransparent((prev) => {
                          const next = !prev;
                          try {
                            window.localStorage.setItem(
                              "web-mame-pause-transparent",
                              next ? "1" : "0",
                            );
                          } catch {
                            // Ignore
                          }
                          return next;
                        });
                      }}
                    >
                      {pauseTransparent ? "👁 불투명" : "👁 투명"}
                    </button>
                    <button
                      type="button"
                      class="px-2 py-1 rounded-lg text-[10px] font-bold border border-gray-700 bg-gray-800/80 hover:bg-gray-700 text-gray-300"
                      title="정지 화면 전체 보기 (메뉴 잠시 숨기기)"
                      onClick={() => setPauseMenuHidden(true)}
                    >
                      화면 보기
                    </button>
                  </div>
                </div>
                <div class="text-xs text-gray-400 truncate">{game.title}</div>
                <div
                  class={`rounded-xl border p-2 text-left ${
                    pauseTransparent
                      ? "border-white/15 bg-gray-950/40"
                      : "border-gray-800 bg-gray-950/80"
                  }`}
                >
                  <div class="text-[10px] font-semibold text-gray-400 mb-1.5 px-0.5">
                    🎨 화질 필터 ({VIDEO_QUALITY_PRESET_MAP[videoPreset].shortLabel})
                  </div>
                  <div class="grid grid-cols-2 gap-1">
                    {VIDEO_QUALITY_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={isSavingBeforeExit}
                        class={`px-1.5 py-1 rounded-lg text-[10px] font-bold border transition-colors truncate ${
                          videoPreset === preset.id
                            ? "border-amber-400 bg-amber-500/25 text-amber-200"
                            : "border-gray-800 bg-gray-900/80 text-gray-300 hover:bg-gray-800"
                        }`}
                        onClick={() => handleSelectVideoPreset(preset.id)}
                      >
                        {preset.shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
                <div
                  class={`rounded-xl border p-2 text-left ${
                    pauseTransparent
                      ? "border-white/15 bg-gray-950/40"
                      : "border-gray-800 bg-gray-950/80"
                  }`}
                >
                  <div class="text-[10px] font-semibold text-gray-400 mb-1.5 px-0.5">
                    💾 저장 슬롯 선택
                  </div>
                  <div class="grid grid-cols-3 gap-1">
                    {([1, 2, 3] as const).map((slot) => {
                      const meta = slotMap.get(slot);
                      const active = selectedSlot === slot;
                      return (
                        <button
                          key={slot}
                          type="button"
                          disabled={isSavingBeforeExit || Boolean(slotBusy)}
                          class={`px-1.5 py-1.5 rounded-lg border text-center transition-colors ${
                            active
                              ? "border-sky-400 bg-sky-500/25 text-sky-100"
                              : "border-gray-800 bg-gray-900/80 text-gray-300 hover:bg-gray-800"
                          }`}
                          onClick={() => setSelectedSlot(slot)}
                        >
                          <div class="text-[11px] font-bold leading-tight">
                            슬롯 {slot}
                          </div>
                          <div class="text-[9px] text-gray-400 truncate mt-0.5">
                            {meta ? formatSlotTime(meta.updatedAt) || "저장됨" : "비어 있음"}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div class="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isSavingBeforeExit || Boolean(slotBusy)}
                    class="w-full py-2 rounded-xl bg-gray-800/90 hover:bg-gray-700 disabled:opacity-50 text-gray-100 text-xs font-semibold"
                    onClick={() => handleSaveSlot(selectedSlot)}
                  >
                    {slotBusy === "saving"
                      ? `💾 슬롯 ${selectedSlot} 저장 중...`
                      : `💾 슬롯 ${selectedSlot} 저장`}
                  </button>
                  <button
                    type="button"
                    disabled={
                      isSavingBeforeExit ||
                      Boolean(slotBusy) ||
                      !slotMap.has(selectedSlot)
                    }
                    class={`w-full py-2 rounded-xl text-xs font-semibold ${
                      slotMap.has(selectedSlot)
                        ? "bg-sky-500/20 hover:bg-sky-500/35 border border-sky-500/40 disabled:opacity-60 text-sky-200"
                        : "bg-gray-800/60 text-gray-500 cursor-not-allowed"
                    }`}
                    onClick={() => handleLoadSlot(selectedSlot)}
                  >
                    {slotBusy === "loading"
                      ? `📂 슬롯 ${selectedSlot} 불러오는 중...`
                      : `📂 슬롯 ${selectedSlot} 로드`}
                  </button>
                  <button
                    type="button"
                    disabled={isSavingBeforeExit || Boolean(slotBusy)}
                    class="w-full py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-500/40 disabled:opacity-50 text-emerald-200 text-xs font-bold"
                    onClick={() => handleSaveAndExit(selectedSlot)}
                  >
                    {isSavingBeforeExit
                      ? "💾 저장 중..."
                      : `💾 슬롯 ${selectedSlot} 저장 후 종료`}
                  </button>
                  <button
                    type="button"
                    disabled={isSavingBeforeExit || Boolean(slotBusy)}
                    class="w-full py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/40 disabled:opacity-50 text-rose-200 text-xs font-bold"
                    onClick={performExit}
                  >
                    🚪 그냥 종료
                  </button>
                  <button
                    type="button"
                    disabled={isSavingBeforeExit || Boolean(slotBusy)}
                    class="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-gray-950 text-xs font-extrabold shadow"
                    onClick={handleTogglePause}
                  >
                    ▶ 계속 하기
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {/* Exit Confirmation Modal (Ask whether to save before exiting) */}
        {showExitConfirm && (
          <div
            class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
            onClick={handleCancelExit}
          >
            <div
              class="w-full max-w-xs rounded-2xl border border-gray-700 bg-gray-900/95 p-5 shadow-2xl text-center space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div class="text-base font-extrabold text-gray-100">
                🚪 게임을 종료할까요?
              </div>
              <div class="text-xs text-gray-400 leading-relaxed">
                <span class="font-semibold text-gray-200">{game.title}</span>
                <br />
                종료하기 전에 현재 진행 상태를 슬롯 {selectedSlot}에 저장할까요?
              </div>
              <div class="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={isSavingBeforeExit}
                  class="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-gray-950 text-xs font-extrabold shadow"
                  onClick={() => handleSaveAndExit(selectedSlot)}
                >
                  {isSavingBeforeExit
                    ? "💾 저장 중..."
                    : `💾 저장 후 종료 (슬롯 ${selectedSlot})`}
                </button>
                <button
                  type="button"
                  disabled={isSavingBeforeExit}
                  class="w-full py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-500/40 disabled:opacity-50 text-rose-200 text-xs font-bold"
                  onClick={performExit}
                >
                  🚪 저장하지 않고 종료
                </button>
                <button
                  type="button"
                  disabled={isSavingBeforeExit}
                  class="w-full py-2 rounded-xl bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-gray-200 text-xs font-semibold"
                  onClick={handleCancelExit}
                >
                  취소 (계속 플레이)
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Built-in Cheat / Secret Command Overlay (e.g., Bubble Bobble) */}
        {showCheatPanel &&
          gameCheats.length > 0 &&
          !isLoading &&
          !bootError && (
            <div class="absolute top-3 right-3 z-30 w-[min(340px,calc(100%-1.5rem))] rounded-2xl border border-amber-500/40 bg-gray-950/92 backdrop-blur-md p-3.5 shadow-2xl text-gray-100">
              <div class="flex items-center justify-between gap-2 mb-2">
                <div class="flex items-center gap-1.5">
                  <span class="text-sm">✨</span>
                  <span class="text-xs font-extrabold text-amber-300">
                    {game.title} 비밀 치트키
                  </span>
                </div>
                <button
                  type="button"
                  class="text-xs text-gray-400 hover:text-white px-1.5 py-0.5 rounded hover:bg-gray-800"
                  onClick={() => setShowCheatPanel(false)}
                >
                  ✕
                </button>
              </div>
              <p class="text-[11px] text-gray-400 mb-2.5">
                타이틀 화면(코인 넣기 전)에서 직접 입력하거나{" "}
                <strong class="text-amber-200">자동 입력</strong>을 누르세요.
              </p>
              <div class="space-y-2 max-h-[55vh] overflow-y-auto pr-0.5">
                {gameCheats.map((cheat) => (
                  <div
                    key={cheat.id}
                    class="rounded-xl border border-gray-800 bg-gray-900/90 p-2.5 space-y-1.5"
                  >
                    <div class="flex items-center justify-between gap-2">
                      <div class="flex items-center gap-1.5 min-w-0">
                        <span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold shrink-0">
                          {cheat.badge}
                        </span>
                        <span class="text-xs font-bold text-gray-100 truncate">
                          {cheat.name}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={Boolean(runningCheatId)}
                        class="px-2 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-gray-950 text-[10px] font-extrabold shrink-0"
                        onClick={() => handleRunCheatMacro(cheat)}
                      >
                        {runningCheatId === cheat.id ? "입력 중..." : "⚡ 자동 입력"}
                      </button>
                    </div>
                    <div class="text-[11px] text-gray-400 leading-snug">
                      {cheat.effect}
                    </div>
                    <div class="flex flex-wrap items-center gap-1 pt-0.5">
                      {cheat.stepsLabel.map((step, idx) => (
                        <span
                          key={idx}
                          class="px-1.5 py-0.5 rounded bg-gray-950 border border-gray-700 font-mono text-[10px] text-amber-200"
                        >
                          {step}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        {/* Virtual Touch Arcade Controls */}
        {showTouchPad && !isLoading && !bootError && (
          <ArcadeTouchControls
            onButtonDown={handleTouchDown}
            onButtonUp={handleTouchUp}
            onTurboDown={handleTouchTurboDown}
            onTurboUp={handleTouchTurboUp}
            cssRotated={cssRotated}
          />
        )}

        {/* Compact Live Key Hint Bar (Desktop) */}
        {showKeyHintBar && !showTouchPad && !isLoading && !bootError && (
          <div class="absolute bottom-2.5 right-3 z-20 hidden sm:flex items-center gap-2 rounded-full bg-gray-950/80 border border-gray-800/90 backdrop-blur px-3 py-1 text-[11px] text-gray-300 shadow-lg">
            <span>
              이동{" "}
              <kbd class="kbd">
                {keyConfig.preset === "arcade-wasd"
                  ? "WASD / ↑↓←→"
                  : `${formatKeyCode(keyConfig.bindings.up)}${formatKeyCode(keyConfig.bindings.left)}${formatKeyCode(keyConfig.bindings.down)}${formatKeyCode(keyConfig.bindings.right)}`}
              </kbd>
            </span>
            <span>
              공격 <kbd class="kbd">{formatKeyCode(keyConfig.bindings.b)}</kbd>
            </span>
            <span>
              점프 <kbd class="kbd">{formatKeyCode(keyConfig.bindings.a)}</kbd>
            </span>
            <span>
              코인 <kbd class="kbd">{formatKeyCode(keyConfig.bindings.select)}</kbd>
            </span>
            <span>
              시작 <kbd class="kbd">{formatKeyCode(keyConfig.bindings.start)}</kbd>
            </span>
            <button
              type="button"
              class="ml-1 px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/35 text-rose-300 font-semibold"
              onClick={(e) => {
                e.stopPropagation();
                setShowControlsModal(true);
              }}
            >
              키 변경
            </button>
            <button
              type="button"
              class="text-gray-500 hover:text-gray-300 px-0.5"
              title="힌트 숨기기"
              onClick={(e) => {
                e.stopPropagation();
                setShowKeyHintBar(false);
              }}
            >
              ✕
            </button>
          </div>
        )}

        {/* Toast */}
        <div class={`toast ${toastActive ? "toast--active" : ""}`}>{toast}</div>
      </div>

      {/* Interactive Controls & Key Remapping Modal */}
      {showControlsModal && (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => {
            setRebindingAction(null);
            setShowControlsModal(false);
          }}
        >
          <div
            class="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-gray-800 bg-gray-900 p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="flex items-center justify-between">
              <div>
                <h3 class="text-base font-bold text-gray-100">
                  ⌨️ 아케이드 조작키 설정
                </h3>
                <p class="text-[11px] text-gray-400 mt-0.5">
                  프리셋을 고르거나 각 버튼을 눌러 원하는 키로 즉시 변경할 수 있습니다 (재시작 불필요)
                </p>
              </div>
              <button
                type="button"
                class="text-gray-400 hover:text-white text-sm px-2 py-1"
                onClick={() => {
                  setRebindingAction(null);
                  setShowControlsModal(false);
                }}
              >
                ✕
              </button>
            </div>

            {/* Key Presets */}
            <div class="grid grid-cols-1 gap-2">
              {KEY_PRESETS.map((preset) => {
                const active = keyConfig.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    class={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-all ${
                      active
                        ? "border-rose-500 bg-rose-500/15 text-rose-100"
                        : "border-gray-800 bg-gray-950/80 text-gray-300 hover:border-gray-700 hover:bg-gray-800/60"
                    }`}
                    onClick={() => handleSelectKeyPreset(preset.id)}
                  >
                    <div class="flex items-center justify-between">
                      <span class="text-xs font-bold">{preset.name}</span>
                      {active && (
                        <span class="px-1.5 py-0.5 rounded bg-rose-500 text-white text-[10px] font-bold">
                          사용 중
                        </span>
                      )}
                    </div>
                    <div class="text-[11px] text-gray-400 mt-0.5">
                      {preset.summary}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Individual Rebindable Keys */}
            <div>
              <div class="flex items-center justify-between mb-2">
                <span class="text-xs font-semibold text-gray-300">
                  개별 키 지정 (항목 클릭 후 원하는 키 입력 · ESC 취소)
                </span>
                <label class="flex items-center gap-1.5 text-[11px] text-gray-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={keyConfig.allowArrowFallback}
                    onChange={(e) =>
                      applyKeyConfig({
                        ...keyConfig,
                        allowArrowFallback: (e.currentTarget as HTMLInputElement)
                          .checked,
                      })
                    }
                    class="accent-rose-500"
                  />
                  방향키 이동 항상 함께 허용
                </label>
              </div>
              <div class="grid grid-cols-2 gap-2">
                {ACTION_META.map((action) => {
                  const isListening = rebindingAction === action.id;
                  const code = keyConfig.bindings[action.id];
                  return (
                    <button
                      key={action.id}
                      type="button"
                      class={`flex items-center justify-between rounded-lg border px-3 py-2 text-xs transition-all ${
                        isListening
                          ? "border-amber-400 bg-amber-500/20 text-amber-200 animate-pulse"
                          : "border-gray-800 bg-gray-950/90 text-gray-200 hover:border-gray-700"
                      }`}
                      onClick={() =>
                        setRebindingAction(isListening ? null : action.id)
                      }
                    >
                      <span class="text-left">
                        <span class="font-medium">{action.label}</span>
                        {action.hint && (
                          <span class="text-[10px] text-gray-500 ml-1.5">
                            {action.hint}
                          </span>
                        )}
                      </span>
                      <kbd class="kbd">
                        {isListening ? "키 입력..." : formatKeyCode(code)}
                      </kbd>
                    </button>
                  );
                })}
              </div>
            </div>

            <div class="text-[11px] text-gray-400 leading-relaxed pt-2 border-t border-gray-800 space-y-1.5">
              <div>
                • 보조 단축키: <kbd class="kbd">Tab</kbd>/<kbd class="kbd">RShift</kbd> 코인 · <kbd class="kbd">Enter</kbd> 1P 시작 · <kbd class="kbd">F5</kbd> 현재 슬롯 저장 · <kbd class="kbd">F6</kbd>/<kbd class="kbd">F8</kbd> 현재 슬롯 로드 · <kbd class="kbd">F7</kbd> 슬롯 전환 · <kbd class="kbd">Esc</kbd>/<kbd class="kbd">P</kbd> 정지 메뉴<br />
                • 편의 키: <kbd class="kbd">H</kbd>/<kbd class="kbd">T</kbd> ⚡ 공격 연타 (홀드) · <kbd class="kbd">G</kbd>/<kbd class="kbd">R</kbd> 🌀 레버 360° 돌리기 (홀드)
              </div>
              <div class="rounded-lg bg-gray-950/90 border border-gray-800 px-3 py-2 text-gray-300">
                <div class="flex items-center justify-between gap-2 mb-1">
                  <span class="font-bold text-emerald-300">
                    🎮 물리 게임패드 (Razer Kishi · Backbone · Xbox · PS)
                  </span>
                  {connectedGamepadName ? (
                    <span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-mono truncate max-w-[180px]">
                      연결됨
                    </span>
                  ) : (
                    <span class="text-[10px] text-gray-500">
                      아무 버튼이나 누르면 자동 인식
                    </span>
                  )}
                </div>
                <div class="text-[11px] text-gray-400">
                  이동: 십자키 / 좌측 스틱 · 버튼 1~4: <kbd class="kbd">X</kbd> <kbd class="kbd">A</kbd> <kbd class="kbd">Y</kbd> <kbd class="kbd">B</kbd> · 버튼 5~6: <kbd class="kbd">L1</kbd> <kbd class="kbd">R1</kbd> · 코인: <kbd class="kbd">Select</kbd> · 시작: <kbd class="kbd">Start</kbd><br />
                  <span class="text-amber-300">⚡ 연타: <kbd class="kbd">R2</kbd> 홀드</span> · <span class="text-sky-300">🌀 레버 돌리기: <kbd class="kbd">L2</kbd> 홀드</span> · <span class="text-rose-300">⏸ 정지 메뉴: <kbd class="kbd">L3</kbd>/<kbd class="kbd">R3</kbd> 또는 <kbd class="kbd">Select</kbd>+<kbd class="kbd">Start</kbd></span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
