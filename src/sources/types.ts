import type { ArcadeCoreId } from "../config/arcade-db";

export type GameSourceType =
  | "local-server"
  | "browser-dir"
  | "custom-zip"
  | "google-drive";

export interface BiosFileInfo {
  name: string; // e.g. "neogeo.zip"
  size?: number;
}

export interface ArcadeGameConfig {
  id: string;
  romName: string; // e.g. "mslug.zip"
  romShortName: string; // e.g. "mslug"
  title: string;
  originalTitle?: string;
  releaseYear?: number;
  developer?: string;
  genre?: string;
  description?: string;
  core: ArcadeCoreId;
  requiredBios?: string[];
  vertical?: boolean;
  coverImage?: string;
  badge?: string;
  category?: string;
  sourceType: GameSourceType;
  localPath?: string;
  totalSize?: number;
  gameFile: string; // e.g. '/api/local-mame/<id>/rom.zip' | 'browser-dir://<id>' | 'gdrive://<fileId>' | blob URL
  parentRom?: string;
}

export interface LoadProgress {
  phase: "downloading-rom" | "downloading-bios" | "loading-core" | "starting";
  loaded?: number;
  total?: number;
  message?: string;
}

export interface SaveStateSlotMeta {
  slot: number;
  updatedAt?: number;
  size: number;
  thumbnailUrl?: string;
}

/**
 * Runtime contract consumed by the Arcade emulator player (Game.tsx).
 * Completely decouples Nostalgist/RetroArch execution from where ROMs, BIOSes,
 * SRAM, save states, and cover images live.
 */
export interface ArcadeRuntimeSource {
  readonly storageLabel: string;
  readonly canSaveCoverDirectly: boolean;

  /** Loads the primary ROM zip as a File/Blob with its real filename (critical for MAME/FBNeo!) */
  loadRomFile(onProgress?: (p: LoadProgress) => void): Promise<File>;

  /** Loads all available BIOS archives (and optional parent ROM) for this game */
  loadBiosFiles(onProgress?: (p: LoadProgress) => void): Promise<File[]>;

  /** Loads persisted SRAM/NVRAM (.srm) if available */
  loadSram(core: ArcadeCoreId): Promise<Blob | null>;

  /** Persists SRAM/NVRAM (.srm) back to the backing store */
  saveSram(core: ArcadeCoreId, data: Blob): Promise<void>;

  /** Loads a save state slot (.state) for the given core */
  loadSaveState(core: ArcadeCoreId, slot: number): Promise<Blob | null>;

  /** Saves a save state slot (.state) and optional thumbnail (.png) */
  saveSaveState(
    core: ArcadeCoreId,
    slot: number,
    state: Blob,
    thumbnail?: Blob,
  ): Promise<void>;

  /** Lists available save state slots for this game & core */
  listSaveStateSlots(core: ArcadeCoreId): Promise<SaveStateSlotMeta[]>;

  /** Saves captured screenshot as cover.png for the launcher card */
  saveCoverImage(bytes: Uint8Array): Promise<void>;

  /** Optional cleanup hook when leaving Game.tsx */
  dispose?(): void;
}

export interface ArcadeCatalogResult {
  sourceType: GameSourceType;
  displayDir: string;
  games: ArcadeGameConfig[];
  biosFiles: BiosFileInfo[];
  isStaticHost?: boolean;
}

export interface LaunchArcadeSession {
  game: ArcadeGameConfig;
  source: ArcadeRuntimeSource;
}
