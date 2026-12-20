/* eslint-disable @typescript-eslint/no-explicit-any */
import { ArcadeCoreId, isKnownBiosFile } from "../config/arcade-db";
import { md5Hex } from "../utils/md5";
import {
  CustomArcadeMeta,
  OrderedArcadeGameConfig,
  buildArcadeGameConfig,
  extractRomShortName,
  isRomArchiveFile,
  sortAndCleanOrderedArcadeGames,
} from "./arcade-metadata";
import {
  DRIVE_FOLDER_MIME,
  DriveFileMeta,
  createDriveFolder,
  downloadDriveFileBytes,
  ensureDriveFolderPath,
  listAllAccessibleDriveFiles,
  listDriveChildren,
  updateDriveFileBytes,
  uploadNewDriveFile,
} from "./google-drive/api";
import {
  GoogleAuthSession,
  GoogleUserProfile,
  getGoogleUserProfile,
  signInWithGoogle,
  signOutGoogle,
} from "./google-drive/auth";
import {
  clearAllDriveCache,
  getCachedDriveFile,
  putCachedDriveFile,
} from "./google-drive/cache";
import type {
  ArcadeGameConfig,
  ArcadeRuntimeSource,
  BiosFileInfo,
  LoadProgress,
  SaveStateSlotMeta,
} from "./types";

export const GOOGLE_DRIVE_ROOT_FOLDER_NAME = "Web-MAME";
const DRIVE_CATALOG_STORAGE_KEY = "web-mame-gdrive-catalog";
const RESERVED_DIRS = new Set(["bios", "covers", "saves", "states", "artwork"]);

export interface CachedGoogleDriveSession {
  rootFolderId: string;
  rootFolderName: string;
  displayDir: string;
  user: GoogleUserProfile | null;
  games: ArcadeGameConfig[];
  biosFiles: BiosFileInfo[];
  scannedAt?: number;
}

export interface DriveUploadProgress {
  uploaded: number;
  skipped: number;
  total: number;
  currentFile: string;
}

interface DriveRomRef {
  file: DriveFileMeta;
  folderId?: string;
  isFolderBased: boolean;
}

let cachedDriveSession: CachedGoogleDriveSession | null = null;
const driveRomRefMap = new Map<string, DriveRomRef>();
const driveBiosFileMap = new Map<string, DriveFileMeta>();

function guessMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".zip")) return "application/zip";
  return "application/octet-stream";
}

function isCacheFresh(
  cached: { fileId: string; md5Checksum?: string; modifiedTime?: string } | null,
  remote: DriveFileMeta,
): boolean {
  if (!cached || cached.fileId !== remote.id) return false;
  if (remote.md5Checksum && cached.md5Checksum) {
    return cached.md5Checksum === remote.md5Checksum;
  }
  if (remote.modifiedTime && cached.modifiedTime) {
    return cached.modifiedTime === remote.modifiedTime;
  }
  return false;
}

async function downloadDriveFileCached(
  cacheKey: string,
  file: DriveFileMeta,
): Promise<Uint8Array> {
  const cached = await getCachedDriveFile(cacheKey);
  if (cached && isCacheFresh(cached, file)) {
    return cached.bytes;
  }
  const bytes = await downloadDriveFileBytes(file.id);
  await putCachedDriveFile({
    key: cacheKey,
    fileId: file.id,
    md5Checksum: file.md5Checksum,
    modifiedTime: file.modifiedTime,
    size: bytes.byteLength,
    bytes,
  });
  return bytes;
}

interface PersistedDriveCatalog {
  rootFolderId: string;
  rootFolderName: string;
  displayDir: string;
  userEmail?: string;
  scannedAt?: number;
  games: Array<Omit<ArcadeGameConfig, "coverImage">>;
  biosFiles: BiosFileInfo[];
}

function persistDriveCatalog(session: CachedGoogleDriveSession | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!session) {
      window.localStorage.removeItem(DRIVE_CATALOG_STORAGE_KEY);
      return;
    }
    const payload: PersistedDriveCatalog = {
      rootFolderId: session.rootFolderId,
      rootFolderName: session.rootFolderName,
      displayDir: session.displayDir,
      userEmail: session.user?.email,
      scannedAt: session.scannedAt ?? Date.now(),
      games: session.games.map(({ coverImage: _c, ...rest }) => rest),
      biosFiles: session.biosFiles,
    };
    window.localStorage.setItem(
      DRIVE_CATALOG_STORAGE_KEY,
      JSON.stringify(payload),
    );
  } catch {
    // Ignore
  }
}

export async function loadPersistedGoogleDriveCatalog(): Promise<CachedGoogleDriveSession | null> {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DRIVE_CATALOG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedDriveCatalog;
    if (!Array.isArray(parsed?.games)) return null;

    const currentUser = getGoogleUserProfile();
    if (
      parsed.userEmail &&
      currentUser?.email &&
      parsed.userEmail !== currentUser.email
    ) {
      return null;
    }

    const hydratedGames: ArcadeGameConfig[] = [];
    for (const item of parsed.games) {
      let coverImage: string | undefined;
      const cachedCover = await getCachedDriveFile(`cover::${item.id}`);
      if (cachedCover) {
        coverImage = URL.createObjectURL(
          new Blob([cachedCover.bytes as unknown as BlobPart], {
            type: "image/png",
          }),
        );
      }
      hydratedGames.push({ ...item, coverImage });
    }

    const session: CachedGoogleDriveSession = {
      rootFolderId: parsed.rootFolderId,
      rootFolderName: parsed.rootFolderName,
      displayDir: parsed.displayDir,
      user: currentUser,
      games: hydratedGames,
      biosFiles: parsed.biosFiles || [],
      scannedAt: parsed.scannedAt,
    };
    cachedDriveSession = session;
    return session;
  } catch {
    return null;
  }
}

export function getCachedGoogleDriveSession(): CachedGoogleDriveSession | null {
  return cachedDriveSession;
}

export function clearCachedGoogleDriveSession(): void {
  cachedDriveSession = null;
  driveRomRefMap.clear();
  driveBiosFileMap.clear();
}

export async function connectGoogleDriveAccount(options?: {
  prompt?: "" | "consent" | "select_account";
}): Promise<GoogleAuthSession> {
  return signInWithGoogle(options);
}

export async function disconnectGoogleDriveAccount(): Promise<void> {
  clearCachedGoogleDriveSession();
  persistDriveCatalog(null);
  await signOutGoogle();
}

export async function scanGoogleDriveGames(): Promise<CachedGoogleDriveSession> {
  const allFiles = await listAllAccessibleDriveFiles();

  let rootFolder =
    allFiles.find(
      (f) =>
        f.mimeType === DRIVE_FOLDER_MIME &&
        f.name === GOOGLE_DRIVE_ROOT_FOLDER_NAME,
    ) ?? null;

  if (!rootFolder) {
    rootFolder = await createDriveFolder(GOOGLE_DRIVE_ROOT_FOLDER_NAME, "root");
  }

  const childrenByParentId = new Map<string, DriveFileMeta[]>();
  for (const file of allFiles) {
    for (const parentId of file.parents || []) {
      let list = childrenByParentId.get(parentId);
      if (!list) {
        list = [];
        childrenByParentId.set(parentId, list);
      }
      list.push(file);
    }
  }

  driveRomRefMap.clear();
  driveBiosFileMap.clear();

  const rootChildren = childrenByParentId.get(rootFolder.id) || [];
  const coversFolder = rootChildren.find(
    (c) =>
      c.mimeType === DRIVE_FOLDER_MIME && c.name.toLowerCase() === "covers",
  );
  const biosFolder = rootChildren.find(
    (c) => c.mimeType === DRIVE_FOLDER_MIME && c.name.toLowerCase() === "bios",
  );

  const coverByStem = new Map<string, DriveFileMeta>();
  const registerCoversIn = (files: DriveFileMeta[]) => {
    for (const f of files) {
      if (f.mimeType === DRIVE_FOLDER_MIME) continue;
      const lower = f.name.toLowerCase();
      if (/\.(png|jpe?g|webp)$/.test(lower)) {
        coverByStem.set(lower.replace(/\.(png|jpe?g|webp)$/, ""), f);
      }
    }
  };
  registerCoversIn(rootChildren);
  if (coversFolder) {
    registerCoversIn(childrenByParentId.get(coversFolder.id) || []);
  }

  if (biosFolder) {
    for (const f of childrenByParentId.get(biosFolder.id) || []) {
      if (f.mimeType !== DRIVE_FOLDER_MIME && !f.name.startsWith(".")) {
        driveBiosFileMap.set(f.name.toLowerCase(), f);
      }
    }
  }

  const jsonInRoot = new Map<string, DriveFileMeta>();
  for (const f of rootChildren) {
    if (f.mimeType !== DRIVE_FOLDER_MIME && f.name.toLowerCase().endsWith(".json")) {
      jsonInRoot.set(f.name.toLowerCase(), f);
    }
  }

  const ordered: OrderedArcadeGameConfig[] = [];

  const loadCoverUrl = async (
    gameId: string,
    coverMeta?: DriveFileMeta,
  ): Promise<string | undefined> => {
    if (!coverMeta) return undefined;
    try {
      const bytes = await downloadDriveFileCached(`cover::${gameId}`, coverMeta);
      return URL.createObjectURL(
        new Blob([bytes as unknown as BlobPart], {
          type: guessMimeType(coverMeta.name),
        }),
      );
    } catch {
      return undefined;
    }
  };

  const loadJsonMeta = async (
    cacheKey: string,
    jsonMeta?: DriveFileMeta,
  ): Promise<CustomArcadeMeta> => {
    if (!jsonMeta) return {};
    try {
      const bytes = await downloadDriveFileCached(cacheKey, jsonMeta);
      return JSON.parse(new TextDecoder("utf-8").decode(bytes));
    } catch {
      return {};
    }
  };

  for (const child of rootChildren) {
    if (child.name.startsWith(".")) continue;

    if (child.mimeType !== DRIVE_FOLDER_MIME) {
      if (isKnownBiosFile(child.name)) {
        driveBiosFileMap.set(child.name.toLowerCase(), child);
        continue;
      }
      if (isRomArchiveFile(child.name)) {
        const shortName = extractRomShortName(child.name);
        const id = `gdrive:${shortName}`;
        const customMeta = await loadJsonMeta(
          `meta::${id}`,
          jsonInRoot.get(`${shortName.toLowerCase()}.json`),
        );
        const coverImage = await loadCoverUrl(
          id,
          coverByStem.get(shortName.toLowerCase()),
        );
        driveRomRefMap.set(id, {
          file: child,
          folderId: rootFolder.id,
          isFolderBased: false,
        });
        ordered.push(
          buildArcadeGameConfig({
            id,
            romName: child.name,
            customMeta,
            coverImage,
            gameFile: `gdrive://${child.id}`,
            sourceType: "google-drive",
            defaultBadge: "Google Drive",
            defaultDescription: `Google Drive (${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name})`,
            localPath: `Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name}`,
            totalSize: Number(child.size) || undefined,
          }),
        );
      }
    } else {
      if (RESERVED_DIRS.has(child.name.toLowerCase())) continue;
      const subChildren = childrenByParentId.get(child.id) || [];
      const subZips: DriveFileMeta[] = [];
      for (const sc of subChildren) {
        if (sc.mimeType === DRIVE_FOLDER_MIME || sc.name.startsWith(".")) {
          continue;
        }
        if (isKnownBiosFile(sc.name)) {
          driveBiosFileMap.set(sc.name.toLowerCase(), sc);
        } else if (isRomArchiveFile(sc.name)) {
          subZips.push(sc);
        }
      }

      if (subZips.length === 1) {
        const romFile = subZips[0];
        const shortName = extractRomShortName(romFile.name);
        const id = `gdrive:${child.name}`;
        const jsonFile = subChildren.find(
          (f) => f.name.toLowerCase() === "game.json",
        );
        const coverFile =
          subChildren.find((f) =>
            /^(cover|thumbnail)\.(png|jpe?g|webp)$/i.test(f.name),
          ) || coverByStem.get(shortName.toLowerCase());
        const customMeta = await loadJsonMeta(`meta::${id}`, jsonFile);
        const coverImage = await loadCoverUrl(id, coverFile);

        driveRomRefMap.set(id, {
          file: romFile,
          folderId: child.id,
          isFolderBased: true,
        });
        ordered.push(
          buildArcadeGameConfig({
            id,
            romName: romFile.name,
            customMeta,
            coverImage,
            gameFile: `gdrive://${romFile.id}`,
            sourceType: "google-drive",
            defaultBadge: "Google Drive",
            defaultDescription: `Google Drive (${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name})`,
            localPath: `Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name}`,
            totalSize: Number(romFile.size) || undefined,
          }),
        );
      } else if (subZips.length > 1) {
        for (const romFile of subZips) {
          const shortName = extractRomShortName(romFile.name);
          const id = `gdrive:${child.name}/${shortName}`;
          const coverImage = await loadCoverUrl(
            id,
            coverByStem.get(shortName.toLowerCase()),
          );
          driveRomRefMap.set(id, {
            file: romFile,
            folderId: child.id,
            isFolderBased: false,
          });
          ordered.push(
            buildArcadeGameConfig({
              id,
              romName: romFile.name,
              customMeta: { category: child.name },
              coverImage,
              gameFile: `gdrive://${romFile.id}`,
              sourceType: "google-drive",
              defaultBadge: "Google Drive",
              defaultDescription: `Google Drive (${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name}/${romFile.name})`,
              localPath: `Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name}/${romFile.name}`,
              totalSize: Number(romFile.size) || undefined,
            }),
          );
        }
      }
    }
  }

  const games = sortAndCleanOrderedArcadeGames(ordered);
  const biosFiles: BiosFileInfo[] = Array.from(driveBiosFileMap.values()).map(
    (b) => ({
      name: b.name,
      size: Number(b.size) || undefined,
    }),
  );

  const session: CachedGoogleDriveSession = {
    rootFolderId: rootFolder.id,
    rootFolderName: rootFolder.name,
    displayDir: `Google Drive/${rootFolder.name}`,
    user: getGoogleUserProfile(),
    games,
    biosFiles,
    scannedAt: Date.now(),
  };

  cachedDriveSession = session;
  persistDriveCatalog(session);
  return session;
}

export async function uploadFilesToGoogleDrive(
  files: File[],
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number }> {
  const session = cachedDriveSession ?? (await scanGoogleDriveGames());
  const rootId = session.rootFolderId;

  const existingRoot = await listDriveChildren(rootId);
  const existingByName = new Map(
    existingRoot.map((f) => [f.name.toLowerCase(), f]),
  );

  let uploaded = 0;
  let skipped = 0;
  const total = files.length;

  for (const file of files) {
    onProgress?.({ uploaded, skipped, total, currentFile: file.name });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const existing = existingByName.get(file.name.toLowerCase());
    if (existing?.md5Checksum && existing.md5Checksum === md5Hex(bytes)) {
      skipped += 1;
      continue;
    }
    const mime = guessMimeType(file.name);
    if (existing) {
      await updateDriveFileBytes(existing.id, bytes, mime);
    } else {
      await uploadNewDriveFile(rootId, file.name, bytes, mime);
    }
    uploaded += 1;
  }

  onProgress?.({ uploaded, skipped, total, currentFile: "" });
  return { uploaded, skipped };
}

export function createGoogleDriveRuntimeSource(
  game: ArcadeGameConfig,
): ArcadeRuntimeSource {
  const folderCache = new Map<string, string>();

  async function ensureSession(): Promise<CachedGoogleDriveSession> {
    if (cachedDriveSession && driveRomRefMap.has(game.id)) {
      return cachedDriveSession;
    }
    return scanGoogleDriveGames();
  }

  async function getSavesFolderId(core: ArcadeCoreId): Promise<string> {
    const session = await ensureSession();
    return ensureDriveFolderPath(
      session.rootFolderId,
      [".saves", game.romShortName, core],
      folderCache,
    );
  }

  async function upsertFileInFolder(
    folderId: string,
    fileName: string,
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<DriveFileMeta> {
    const children = await listDriveChildren(folderId);
    const existing = children.find(
      (c) => c.name.toLowerCase() === fileName.toLowerCase(),
    );
    if (existing) {
      return updateDriveFileBytes(existing.id, bytes, mimeType);
    }
    return uploadNewDriveFile(folderId, fileName, bytes, mimeType);
  }

  return {
    storageLabel: "Google Drive",
    canSaveCoverDirectly: true,

    async loadRomFile(onProgress?: (p: LoadProgress) => void): Promise<File> {
      await ensureSession();
      const ref = driveRomRefMap.get(game.id);
      if (!ref) {
        throw new Error("Google Drive에서 ROM 파일을 찾지 못했습니다.");
      }
      onProgress?.({
        phase: "downloading-rom",
        message: `Google Drive에서 ${game.romName} 내려받는 중...`,
      });
      const bytes = await downloadDriveFileCached(`rom::${game.id}`, ref.file);
      return new File([bytes as unknown as BlobPart], game.romName, {
        type: "application/zip",
      });
    },

    async loadBiosFiles(
      onProgress?: (p: LoadProgress) => void,
    ): Promise<File[]> {
      await ensureSession();
      if (driveBiosFileMap.size === 0) return [];
      onProgress?.({
        phase: "downloading-bios",
        message: `Google Drive BIOS ${driveBiosFileMap.size}개 준비 중...`,
      });
      const files: File[] = [];
      for (const bios of driveBiosFileMap.values()) {
        try {
          const bytes = await downloadDriveFileCached(
            `bios::${bios.name.toLowerCase()}`,
            bios,
          );
          files.push(
            new File([bytes as unknown as BlobPart], bios.name, {
              type: "application/octet-stream",
            }),
          );
        } catch {
          // Skip unreadable BIOS
        }
      }
      return files;
    },

    async loadSram(core: ArcadeCoreId): Promise<Blob | null> {
      try {
        const folderId = await getSavesFolderId(core);
        const children = await listDriveChildren(folderId);
        const sramFile = children.find(
          (c) => c.name.toLowerCase() === "game.srm",
        );
        if (!sramFile) return null;
        const bytes = await downloadDriveFileBytes(sramFile.id);
        return new Blob([bytes as unknown as BlobPart], {
          type: "application/octet-stream",
        });
      } catch {
        return null;
      }
    },

    async saveSram(core: ArcadeCoreId, data: Blob): Promise<void> {
      const folderId = await getSavesFolderId(core);
      const bytes = new Uint8Array(await data.arrayBuffer());
      await upsertFileInFolder(
        folderId,
        "game.srm",
        bytes,
        "application/octet-stream",
      );
    },

    async loadSaveState(
      core: ArcadeCoreId,
      slot: number,
    ): Promise<Blob | null> {
      try {
        const folderId = await getSavesFolderId(core);
        const children = await listDriveChildren(folderId);
        const file = children.find(
          (c) => c.name.toLowerCase() === `slot${slot}.state`,
        );
        if (!file) return null;
        const bytes = await downloadDriveFileBytes(file.id);
        return new Blob([bytes as unknown as BlobPart], {
          type: "application/octet-stream",
        });
      } catch {
        return null;
      }
    },

    async saveSaveState(
      core: ArcadeCoreId,
      slot: number,
      state: Blob,
      thumbnail?: Blob,
    ): Promise<void> {
      const folderId = await getSavesFolderId(core);
      const stateBytes = new Uint8Array(await state.arrayBuffer());
      await upsertFileInFolder(
        folderId,
        `slot${slot}.state`,
        stateBytes,
        "application/octet-stream",
      );
      if (thumbnail) {
        const thumbBytes = new Uint8Array(await thumbnail.arrayBuffer());
        await upsertFileInFolder(
          folderId,
          `slot${slot}.png`,
          thumbBytes,
          "image/png",
        ).catch(() => undefined);
      }
    },

    async listSaveStateSlots(core: ArcadeCoreId): Promise<SaveStateSlotMeta[]> {
      try {
        const folderId = await getSavesFolderId(core);
        const children = await listDriveChildren(folderId);
        const slots: SaveStateSlotMeta[] = [];
        for (const slot of [1, 2, 3]) {
          const stateMeta = children.find(
            (c) => c.name.toLowerCase() === `slot${slot}.state`,
          );
          if (stateMeta) {
            const thumbMeta = children.find(
              (c) => c.name.toLowerCase() === `slot${slot}.png`,
            );
            let thumbnailUrl: string | undefined;
            if (thumbMeta) {
              try {
                const tb = await downloadDriveFileCached(
                  `thumb::${game.id}::${core}::${slot}`,
                  thumbMeta,
                );
                thumbnailUrl = URL.createObjectURL(
                  new Blob([tb as unknown as BlobPart], { type: "image/png" }),
                );
              } catch {
                // ignore thumb failure
              }
            }
            slots.push({
              slot,
              updatedAt: stateMeta.modifiedTime
                ? Date.parse(stateMeta.modifiedTime)
                : undefined,
              size: Number(stateMeta.size) || 0,
              thumbnailUrl,
            });
          }
        }
        return slots;
      } catch {
        return [];
      }
    },

    async saveCoverImage(bytes: Uint8Array): Promise<void> {
      const session = await ensureSession();
      const ref = driveRomRefMap.get(game.id);
      if (ref?.isFolderBased && ref.folderId) {
        const saved = await upsertFileInFolder(
          ref.folderId,
          "cover.png",
          bytes,
          "image/png",
        );
        await putCachedDriveFile({
          key: `cover::${game.id}`,
          fileId: saved.id,
          md5Checksum: saved.md5Checksum,
          modifiedTime: saved.modifiedTime,
          size: bytes.byteLength,
          bytes,
        });
      } else {
        const coversId = await ensureDriveFolderPath(
          session.rootFolderId,
          ["covers"],
          folderCache,
        );
        const saved = await upsertFileInFolder(
          coversId,
          `${game.romShortName}.png`,
          bytes,
          "image/png",
        );
        await putCachedDriveFile({
          key: `cover::${game.id}`,
          fileId: saved.id,
          md5Checksum: saved.md5Checksum,
          modifiedTime: saved.modifiedTime,
          size: bytes.byteLength,
          bytes,
        });
      }
    },
  };
}

export { clearAllDriveCache };
