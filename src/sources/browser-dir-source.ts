/* eslint-disable @typescript-eslint/no-explicit-any */
import { ArcadeCoreId, isKnownBiosFile } from "../config/arcade-db";
import {
  CustomArcadeMeta,
  OrderedArcadeGameConfig,
  buildArcadeGameConfig,
  extractRomShortName,
  isRomArchiveFile,
  sortAndCleanOrderedArcadeGames,
} from "./arcade-metadata";
import {
  idbGetSave,
  idbListStateSlots,
  idbPutSave,
} from "./idb-save-storage";
import type {
  ArcadeGameConfig,
  ArcadeRuntimeSource,
  BiosFileInfo,
  LoadProgress,
  SaveStateSlotMeta,
} from "./types";

const HANDLE_DB_NAME = "web-mame-local-handles";
const HANDLE_STORE_NAME = "handles";
const ROOT_HANDLE_KEY = "root-mame-dir";

const RESERVED_DIRS = new Set(["bios", "covers", "saves", "states", "artwork"]);

interface HandleRomEntry {
  romFileHandle: any;
  gameDirHandle?: any; // present if folder-based
  rootDirHandle: any;
  romName: string;
  romShortName: string;
}

const romHandleMap = new Map<string, HandleRomEntry>();
const biosHandleMap = new Map<string, { name: string; fileHandle: any }>();

// Fallback in-memory file maps for browsers using <input webkitdirectory>
const fallbackRomFileMap = new Map<string, File>();
const fallbackBiosFileMap = new Map<string, File>();

export interface CachedBrowserSession {
  rootHandle: any | null;
  displayDir: string;
  games: ArcadeGameConfig[];
  biosFiles: BiosFileInfo[];
}

let cachedBrowserSession: CachedBrowserSession | null = null;

export function getCachedBrowserSession(): CachedBrowserSession | null {
  return cachedBrowserSession;
}

export function clearCachedBrowserSession(): void {
  cachedBrowserSession = null;
}

export function hasFileSystemAccessApi(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

async function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(HANDLE_STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePersistedRootDirHandle(handle: any): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).put(handle, ROOT_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IDB errors
  }
}

export async function loadPersistedRootDirHandle(): Promise<any | null> {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
      const req = tx.objectStore(HANDLE_STORE_NAME).get(ROOT_HANDLE_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearPersistedRootDirHandle(): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).delete(ROOT_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

async function tryGetJsonFromHandle(
  dirHandle: any,
  fileName: string,
): Promise<CustomArcadeMeta> {
  try {
    const fh = await dirHandle.getFileHandle(fileName);
    const file: File = await fh.getFile();
    const parsed = JSON.parse(await file.text());
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function tryGetCoverObjectUrl(
  dirHandle: any,
  baseNames: string[],
): Promise<string | undefined> {
  const exts = [".png", ".jpg", ".jpeg", ".webp"];
  for (const base of baseNames) {
    for (const ext of exts) {
      try {
        const fh = await dirHandle.getFileHandle(`${base}${ext}`);
        const file: File = await fh.getFile();
        return URL.createObjectURL(file);
      } catch {
        // Not present
      }
    }
  }
  return undefined;
}

export async function scanDirectoryHandleForGames(rootHandle: any): Promise<{
  displayDir: string;
  games: ArcadeGameConfig[];
  biosFiles: BiosFileInfo[];
}> {
  romHandleMap.clear();
  biosHandleMap.clear();
  fallbackRomFileMap.clear();
  fallbackBiosFileMap.clear();

  let coversDirHandle: any | null = null;
  try {
    coversDirHandle = await rootHandle.getDirectoryHandle("covers");
  } catch {
    coversDirHandle = null;
  }

  // 1. Scan optional bios/ subfolder
  try {
    const biosDir = await rootHandle.getDirectoryHandle("bios");
    for await (const [name, entry] of biosDir.entries()) {
      if (name.startsWith(".") || entry.kind !== "file") continue;
      if (
        name.toLowerCase().endsWith(".zip") ||
        name.toLowerCase() === "hiscore.dat"
      ) {
        biosHandleMap.set(name.toLowerCase(), { name, fileHandle: entry });
      }
    }
  } catch {
    // No bios/ subfolder
  }

  const ordered: OrderedArcadeGameConfig[] = [];

  for await (const [name, entry] of rootHandle.entries()) {
    if (name.startsWith(".")) continue;

    if (entry.kind === "file") {
      if (isKnownBiosFile(name)) {
        biosHandleMap.set(name.toLowerCase(), { name, fileHandle: entry });
        continue;
      }
      if (isRomArchiveFile(name)) {
        const shortName = extractRomShortName(name);
        const file: File = await entry.getFile();
        const customMeta = await tryGetJsonFromHandle(
          rootHandle,
          `${shortName}.json`,
        );
        const coverImage =
          (coversDirHandle
            ? await tryGetCoverObjectUrl(coversDirHandle, [shortName])
            : undefined) ||
          (await tryGetCoverObjectUrl(rootHandle, [shortName]));

        const config = buildArcadeGameConfig({
          id: shortName,
          romName: name,
          customMeta,
          coverImage,
          gameFile: `browser-dir://${shortName}`,
          sourceType: "browser-dir",
          defaultBadge: "로컬 폴더",
          defaultDescription: `${rootHandle.name}/${name} 로컬 아케이드 ROM`,
          localPath: `${rootHandle.name}/${name}`,
          totalSize: file.size,
        });
        romHandleMap.set(shortName, {
          romFileHandle: entry,
          rootDirHandle: rootHandle,
          romName: name,
          romShortName: shortName,
        });
        ordered.push(config);
      }
    } else if (entry.kind === "directory") {
      if (RESERVED_DIRS.has(name.toLowerCase())) continue;

      const subZips: Array<{ name: string; fileHandle: any }> = [];
      for await (const [subName, subEntry] of entry.entries()) {
        if (subName.startsWith(".") || subEntry.kind !== "file") continue;
        if (isKnownBiosFile(subName)) {
          biosHandleMap.set(subName.toLowerCase(), {
            name: subName,
            fileHandle: subEntry,
          });
        } else if (isRomArchiveFile(subName)) {
          subZips.push({ name: subName, fileHandle: subEntry });
        }
      }

      if (subZips.length === 1) {
        const subZip = subZips[0];
        const shortName = extractRomShortName(subZip.name);
        const file: File = await subZip.fileHandle.getFile();
        const customMeta = await tryGetJsonFromHandle(entry, "game.json");
        const coverImage =
          (await tryGetCoverObjectUrl(entry, ["cover", "thumbnail"])) ||
          (coversDirHandle
            ? await tryGetCoverObjectUrl(coversDirHandle, [shortName])
            : undefined);

        const config = buildArcadeGameConfig({
          id: name,
          romName: subZip.name,
          customMeta,
          coverImage,
          gameFile: `browser-dir://${name}`,
          sourceType: "browser-dir",
          defaultBadge: "로컬 폴더",
          defaultDescription: `${rootHandle.name}/${name} 로컬 아케이드 게임`,
          localPath: `${rootHandle.name}/${name}`,
          totalSize: file.size,
        });
        romHandleMap.set(name, {
          romFileHandle: subZip.fileHandle,
          gameDirHandle: entry,
          rootDirHandle: rootHandle,
          romName: subZip.name,
          romShortName: shortName,
        });
        ordered.push(config);
      } else if (subZips.length > 1) {
        for (const subZip of subZips) {
          const shortName = extractRomShortName(subZip.name);
          const id = `${name}/${shortName}`;
          const file: File = await subZip.fileHandle.getFile();
          const customMeta = await tryGetJsonFromHandle(
            entry,
            `${shortName}.json`,
          );
          const coverImage =
            (await tryGetCoverObjectUrl(entry, [shortName])) ||
            (coversDirHandle
              ? await tryGetCoverObjectUrl(coversDirHandle, [shortName])
              : undefined);

          const config = buildArcadeGameConfig({
            id,
            romName: subZip.name,
            customMeta: { category: name, ...customMeta },
            coverImage,
            gameFile: `browser-dir://${id}`,
            sourceType: "browser-dir",
            defaultBadge: "로컬 폴더",
            defaultDescription: `${rootHandle.name}/${name}/${subZip.name}`,
            localPath: `${rootHandle.name}/${name}/${subZip.name}`,
            totalSize: file.size,
          });
          romHandleMap.set(id, {
            romFileHandle: subZip.fileHandle,
            rootDirHandle: rootHandle,
            romName: subZip.name,
            romShortName: shortName,
          });
          ordered.push(config);
        }
      }
    }
  }

  await savePersistedRootDirHandle(rootHandle);

  const games = sortAndCleanOrderedArcadeGames(ordered);
  const biosFiles: BiosFileInfo[] = [];
  for (const b of biosHandleMap.values()) {
    try {
      const f: File = await b.fileHandle.getFile();
      biosFiles.push({ name: b.name, size: f.size });
    } catch {
      biosFiles.push({ name: b.name });
    }
  }

  cachedBrowserSession = {
    rootHandle,
    displayDir: rootHandle.name,
    games,
    biosFiles,
  };

  return { displayDir: rootHandle.name, games, biosFiles };
}

/**
 * Fallback scanner for <input type="file" webkitdirectory multiple>
 */
export async function scanFileListForGames(fileList: FileList): Promise<{
  displayDir: string;
  games: ArcadeGameConfig[];
  biosFiles: BiosFileInfo[];
}> {
  romHandleMap.clear();
  biosHandleMap.clear();
  fallbackRomFileMap.clear();
  fallbackBiosFileMap.clear();

  const files = Array.from(fileList);
  if (files.length === 0) {
    return { displayDir: "선택된 폴더", games: [], biosFiles: [] };
  }

  const firstRel = (files[0] as any).webkitRelativePath || files[0].name;
  const rootName = firstRel.split("/")[0] || "선택된 폴더";

  const coversByShortName = new Map<string, File>();
  const jsonByPath = new Map<string, File>();

  for (const file of files) {
    const rel: string = (file as any).webkitRelativePath || file.name;
    const parts = rel.split("/").filter(Boolean);
    if (parts.some((p) => p.startsWith("."))) continue;
    const base = parts[parts.length - 1];
    const lower = base.toLowerCase();

    if (
      lower.endsWith(".png") ||
      lower.endsWith(".jpg") ||
      lower.endsWith(".jpeg") ||
      lower.endsWith(".webp")
    ) {
      const stem = lower.replace(/\.(png|jpe?g|webp)$/, "");
      coversByShortName.set(stem, file);
    } else if (lower.endsWith(".json")) {
      jsonByPath.set(parts.slice(1).join("/").toLowerCase(), file);
    } else if (
      isKnownBiosFile(base) ||
      (parts.length >= 3 && parts[1].toLowerCase() === "bios")
    ) {
      fallbackBiosFileMap.set(lower, file);
    }
  }

  const ordered: OrderedArcadeGameConfig[] = [];
  for (const file of files) {
    const rel: string = (file as any).webkitRelativePath || file.name;
    const parts = rel.split("/").filter(Boolean);
    if (parts.some((p) => p.startsWith("."))) continue;
    const base = parts[parts.length - 1];
    if (!isRomArchiveFile(base) || isKnownBiosFile(base)) continue;
    if (parts.length >= 3 && RESERVED_DIRS.has(parts[1].toLowerCase())) {
      continue;
    }

    const shortName = extractRomShortName(base);
    const id =
      parts.length >= 3 ? `${parts[1]}/${shortName}` : shortName;
    let customMeta: CustomArcadeMeta = {};
    const jsonFile =
      jsonByPath.get(`${shortName.toLowerCase()}.json`) ||
      (parts.length >= 3
        ? jsonByPath.get(`${parts[1].toLowerCase()}/game.json`)
        : undefined);
    if (jsonFile) {
      try {
        customMeta = JSON.parse(await jsonFile.text());
      } catch {
        // Ignore
      }
    }

    const coverFile = coversByShortName.get(shortName.toLowerCase());
    const coverImage = coverFile ? URL.createObjectURL(coverFile) : undefined;

    fallbackRomFileMap.set(id, file);
    ordered.push(
      buildArcadeGameConfig({
        id,
        romName: base,
        customMeta,
        coverImage,
        gameFile: `browser-dir://${id}`,
        sourceType: "browser-dir",
        defaultBadge: "로컬 폴더",
        defaultDescription: `${rel}`,
        localPath: rel,
        totalSize: file.size,
      }),
    );
  }

  const games = sortAndCleanOrderedArcadeGames(ordered);
  const biosFiles: BiosFileInfo[] = Array.from(
    fallbackBiosFileMap.values(),
  ).map((f) => ({ name: f.name, size: f.size }));

  cachedBrowserSession = {
    rootHandle: null,
    displayDir: rootName,
    games,
    biosFiles,
  };

  return { displayDir: rootName, games, biosFiles };
}

async function ensureWritableDir(
  rootHandle: any,
  segments: string[],
): Promise<any> {
  if (typeof rootHandle.requestPermission === "function") {
    const status = await rootHandle.queryPermission({ mode: "readwrite" });
    if (status !== "granted") {
      const req = await rootHandle.requestPermission({ mode: "readwrite" });
      if (req !== "granted") {
        throw new Error("폴더 쓰기 권한이 거부되었습니다.");
      }
    }
  }
  let dir = rootHandle;
  for (const seg of segments) {
    dir = await dir.getDirectoryHandle(seg, { create: true });
  }
  return dir;
}

async function writeBytesToDir(
  dirHandle: any,
  fileName: string,
  bytes: Uint8Array | Blob,
): Promise<void> {
  const fh = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  await writable.write(bytes);
  await writable.close();
}

async function readBlobFromDir(
  dirHandle: any,
  fileName: string,
): Promise<{ blob: Blob; lastModified: number } | null> {
  try {
    const fh = await dirHandle.getFileHandle(fileName);
    const file: File = await fh.getFile();
    return { blob: file, lastModified: file.lastModified };
  } catch {
    return null;
  }
}

export function createBrowserDirRuntimeSource(
  game: ArcadeGameConfig,
): ArcadeRuntimeSource {
  const handleEntry = romHandleMap.get(game.id);
  const fallbackFile = fallbackRomFileMap.get(game.id);
  const canWriteDirect = Boolean(handleEntry?.rootDirHandle);

  async function getSavesSubdir(
    core: ArcadeCoreId,
    create: boolean,
  ): Promise<any | null> {
    if (!handleEntry?.rootDirHandle) return null;
    try {
      if (create) {
        return await ensureWritableDir(handleEntry.rootDirHandle, [
          ".saves",
          handleEntry.romShortName,
          core,
        ]);
      }
      let dir = handleEntry.rootDirHandle;
      for (const seg of [".saves", handleEntry.romShortName, core]) {
        dir = await dir.getDirectoryHandle(seg);
      }
      return dir;
    } catch {
      return null;
    }
  }

  return {
    storageLabel: canWriteDirect ? "로컬 폴더" : "브라우저 저장소",
    canSaveCoverDirectly: canWriteDirect,

    async loadRomFile(onProgress?: (p: LoadProgress) => void): Promise<File> {
      onProgress?.({
        phase: "downloading-rom",
        message: `${game.romName} 읽는 중...`,
      });
      if (handleEntry) {
        const file: File = await handleEntry.romFileHandle.getFile();
        return new File([file], game.romName, { type: "application/zip" });
      }
      if (fallbackFile) {
        return new File([fallbackFile], game.romName, {
          type: "application/zip",
        });
      }
      throw new Error("선택된 로컬 폴더에서 ROM 파일을 찾을 수 없습니다.");
    },

    async loadBiosFiles(
      onProgress?: (p: LoadProgress) => void,
    ): Promise<File[]> {
      const files: File[] = [];
      if (biosHandleMap.size > 0) {
        onProgress?.({
          phase: "downloading-bios",
          message: `BIOS ${biosHandleMap.size}개 불러오는 중...`,
        });
        for (const entry of biosHandleMap.values()) {
          try {
            const f: File = await entry.fileHandle.getFile();
            files.push(
              new File([f], entry.name, { type: "application/octet-stream" }),
            );
          } catch {
            // Skip unreadable BIOS
          }
        }
      } else if (fallbackBiosFileMap.size > 0) {
        for (const f of fallbackBiosFileMap.values()) {
          files.push(
            new File([f], f.name, { type: "application/octet-stream" }),
          );
        }
      }
      return files;
    },

    async loadSram(core: ArcadeCoreId): Promise<Blob | null> {
      const dir = await getSavesSubdir(core, false);
      if (dir) {
        const res = await readBlobFromDir(dir, "game.srm");
        if (res) return res.blob;
      }
      const idb = await idbGetSave(game.id, core, "sram");
      return idb
        ? new Blob([idb.bytes as unknown as BlobPart], {
            type: "application/octet-stream",
          })
        : null;
    },

    async saveSram(core: ArcadeCoreId, data: Blob): Promise<void> {
      const bytes = new Uint8Array(await data.arrayBuffer());
      await idbPutSave(game.id, core, "sram", bytes);
      const dir = await getSavesSubdir(core, true);
      if (dir) {
        await writeBytesToDir(dir, "game.srm", bytes);
      }
    },

    async loadSaveState(
      core: ArcadeCoreId,
      slot: number,
    ): Promise<Blob | null> {
      const dir = await getSavesSubdir(core, false);
      if (dir) {
        const res = await readBlobFromDir(dir, `slot${slot}.state`);
        if (res) return res.blob;
      }
      const idb = await idbGetSave(game.id, core, "state", slot);
      return idb
        ? new Blob([idb.bytes as unknown as BlobPart], {
            type: "application/octet-stream",
          })
        : null;
    },

    async saveSaveState(
      core: ArcadeCoreId,
      slot: number,
      state: Blob,
      thumbnail?: Blob,
    ): Promise<void> {
      const stateBytes = new Uint8Array(await state.arrayBuffer());
      await idbPutSave(game.id, core, "state", stateBytes, slot);
      let thumbBytes: Uint8Array | undefined;
      if (thumbnail) {
        thumbBytes = new Uint8Array(await thumbnail.arrayBuffer());
        await idbPutSave(game.id, core, "thumb", thumbBytes, slot);
      }
      const dir = await getSavesSubdir(core, true);
      if (dir) {
        await writeBytesToDir(dir, `slot${slot}.state`, stateBytes);
        if (thumbBytes) {
          await writeBytesToDir(dir, `slot${slot}.png`, thumbBytes);
        }
      }
    },

    async listSaveStateSlots(core: ArcadeCoreId): Promise<SaveStateSlotMeta[]> {
      const dir = await getSavesSubdir(core, false);
      if (dir) {
        const slots: SaveStateSlotMeta[] = [];
        for (const slot of [1, 2, 3]) {
          const stateFile = await readBlobFromDir(dir, `slot${slot}.state`);
          if (stateFile) {
            const thumbFile = await readBlobFromDir(dir, `slot${slot}.png`);
            slots.push({
              slot,
              updatedAt: stateFile.lastModified,
              size: stateFile.blob.size,
              thumbnailUrl: thumbFile
                ? URL.createObjectURL(thumbFile.blob)
                : undefined,
            });
          }
        }
        if (slots.length > 0) return slots;
      }
      return idbListStateSlots(game.id, core);
    },

    async saveCoverImage(bytes: Uint8Array): Promise<void> {
      if (!handleEntry) {
        throw new Error("브라우저 쓰기 권한이 있는 폴더가 아닙니다.");
      }
      if (handleEntry.gameDirHandle) {
        await ensureWritableDir(handleEntry.rootDirHandle, []);
        await writeBytesToDir(handleEntry.gameDirHandle, "cover.png", bytes);
      } else {
        const coversDir = await ensureWritableDir(handleEntry.rootDirHandle, [
          "covers",
        ]);
        await writeBytesToDir(
          coversDir,
          `${handleEntry.romShortName}.png`,
          bytes,
        );
      }
    },
  };
}
