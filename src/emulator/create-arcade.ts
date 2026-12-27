import { Nostalgist } from "nostalgist";
import type { ArcadeCoreId } from "../config/arcade-db";
import {
  VIDEO_QUALITY_PRESET_MAP,
  type VideoQualityPresetId,
} from "../config/video-presets";
import type { ArcadeRuntimeSource, LoadProgress } from "../sources";

export interface LaunchArcadeOptions {
  canvas: HTMLCanvasElement;
  core: ArcadeCoreId;
  source: ArcadeRuntimeSource;
  videoPreset?: VideoQualityPresetId;
  onProgress?: (progress: LoadProgress) => void;
  onCoreError?: (message: string) => void;
}

/**
 * Internal RetroArch key targets used by Nostalgist's pressDown/pressUp router.
 * Actual user keyboard mappings (presets + custom rebinds) are handled in Game.tsx
 * via src/config/keymap.ts so players can switch presets or rebind keys live without restarting.
 */
export const ARCADE_RETROARCH_CONFIG: Record<string, string | number | boolean> =
  {
    audio_enable: true,
    audio_sync: true,
    savestate_auto_load: false,
    savestate_thumbnail_enable: true,
    video_smooth: false,
    video_allow_rotate: true,
    aspect_ratio_index: 22, // Core provided aspect ratio (handles vertical shmups automatically!)
    video_scale_integer: false,

    // Hardware gamepads (Razer Kishi, Backbone, Xbox, DualSense, 8BitDo, etc.)
    // are handled deterministically in Game.tsx via the Web Gamepad API so mobile
    // browsers never double-trigger or miss Select/Start/Stick inputs.
    input_autodetect_enable: false,
    input_joypad_driver: "null",

    // Player 1 internal RetroPad targets
    input_player1_up: "up",
    input_player1_down: "down",
    input_player1_left: "left",
    input_player1_right: "right",
    input_player1_b: "z",
    input_player1_a: "x",
    input_player1_y: "a",
    input_player1_x: "s",
    input_player1_l: "q",
    input_player1_r: "w",
    input_player1_select: "rshift",
    input_player1_start: "enter",

    // Player 2 internal RetroPad targets: share 1P directional & action keys so
    // both 1P and 2P are controlled simultaneously with the same inputs
    // (keyboard, virtual pad, gamepad, turbo, and 360° spin).
    // Coin (select) and Start remain separate so 2P can join on demand.
    input_player2_up: "up",
    input_player2_down: "down",
    input_player2_left: "left",
    input_player2_right: "right",
    input_player2_b: "z",
    input_player2_a: "x",
    input_player2_y: "a",
    input_player2_x: "s",
    input_player2_l: "q",
    input_player2_r: "w",
    input_player2_select: "backspace",
    input_player2_start: "equals",
  };

export const ARCADE_CORE_OPTIONS: Record<ArcadeCoreId, Record<string, string>> =
  {
    fbneo: {
      "fbneo-diagnostic-input": "None",
      "fbneo-frameskip-type": "disabled",
      "fbneo-samplerate": "48000",
    },
    mame2003_plus: {
      "mame2003-plus_skip_disclaimer": "enabled",
      "mame2003-plus_skip_warnings": "enabled",
      "mame2003-plus_sample_rate": "48000",
    },
    mame2003: {
      "mame2003-skip_disclaimer": "enabled",
      "mame2003-skip_warnings": "enabled",
    },
    fbalpha2012_neogeo: {
      "fba-diagnostic-input": "None",
    },
  };

function ensureEmscriptenDir(FS: any, dirPath: string): void {
  const parts = dirPath.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur += `/${part}`;
    try {
      FS.mkdir(cur);
    } catch {
      // Already exists
    }
  }
}

export async function launchArcadeEmulator(
  options: LaunchArcadeOptions,
): Promise<Nostalgist> {
  const {
    canvas,
    core,
    source,
    videoPreset = "sharp",
    onProgress,
    onCoreError,
  } = options;
  const quality =
    VIDEO_QUALITY_PRESET_MAP[videoPreset] ?? VIDEO_QUALITY_PRESET_MAP.sharp;

  const romFile = await source.loadRomFile(onProgress);
  const biosFiles = await source.loadBiosFiles(onProgress);
  const sramBlob = await source.loadSram(core).catch(() => null);

  // Deduplicate BIOS files vs primary ROM filename
  const romLower = romFile.name.toLowerCase();
  const extraBios = biosFiles.filter((f) => f.name.toLowerCase() !== romLower);

  // Pre-read BIOS bytes so we can mirror them into core-specific system subdirectories
  const biosBuffers = await Promise.all(
    extraBios.map(async (file) => ({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  );

  onProgress?.({
    phase: "loading-core",
    message: `${core} WebAssembly 코어 로딩 중...`,
  });

  const toNamedFile = (file: File) => ({
    fileName: file.name,
    fileContent: file,
  });

  const nostalgist = await Nostalgist.launch({
    element: canvas,
    core,
    shader: quality.shader,
    // IMPORTANT: Nostalgist treats bare File instances as Blob and renames them to data1.zip!
    // Passing { fileName, fileContent } preserves exact MAME/FBNeo ROM & BIOS filenames.
    rom: [toNamedFile(romFile), ...extraBios.map(toNamedFile)],
    bios: extraBios.length > 0 ? extraBios.map(toNamedFile) : undefined,
    sram: sramBlob ?? undefined,
    cache: {
      core: true,
      shader: true,
    },
    size: "auto",
    style: {
      width: "100%",
      height: "100%",
    },
    respondToGlobalEvents: false,
    onLog: (entry) => {
      const msg = entry.message || "";
      if (entry.level === "error") {
        console.warn(`[retroarch:${entry.source}]`, msg);
      }
      if (
        /romset is unknown|driver not found|failed to load content|rom at index .* is required/i.test(
          msg,
        )
      ) {
        onCoreError?.(msg);
      }
    },
    retroarchConfig: {
      ...ARCADE_RETROARCH_CONFIG,
      video_smooth: quality.smooth,
      video_shader_enable: Boolean(quality.shader),
    },
    retroarchCoreConfig: ARCADE_CORE_OPTIONS[core] || {},
    beforeLaunch: async (instance) => {
      onProgress?.({
        phase: "starting",
        message: "아케이드 머신 부팅 중...",
      });

      if (biosBuffers.length > 0) {
        try {
          const FS = instance.getEmscriptenFS();
          const subDirs = [
            "/home/web_user/retroarch/userdata/system/fbneo",
            "/home/web_user/retroarch/userdata/system/mame2003-plus",
            "/home/web_user/retroarch/userdata/system/mame2003",
          ];
          for (const dir of subDirs) {
            ensureEmscriptenDir(FS, dir);
            for (const item of biosBuffers) {
              try {
                FS.writeFile(`${dir}/${item.name}`, item.bytes);
              } catch {
                // Ignore individual write error
              }
            }
          }
        } catch {
          // Non-fatal if FS structure differs
        }
      }
    },
  });

  return nostalgist;
}
