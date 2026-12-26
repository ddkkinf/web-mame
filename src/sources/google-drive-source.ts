/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  ArcadeCoreId,
  getDefaultArcadeSnapUrl,
  isKnownBiosFile,
  lookupKnownArcadeRom,
} from "../config/arcade-db";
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
  findOrCreateDriveFolder,
  listAllAccessibleDriveFiles,
  listDriveChildren,
  trashDriveFile,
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
import {
  ensureMirrorHandleReadable,
  ensureMirrorHandleWritable,
  getActiveDriveMirrorHandle,
  readMirrorFileCaseInsensitive,
  writeMirrorFileCaseInsensitive,
} from "./google-drive/local-mirror";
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
  deduplicatedCount?: number;
}

export interface DriveUploadProgress {
  uploaded: number;
  skipped: number;
  total: number;
  currentFile: string;
}

export interface LocalFileToUpload {
  relPath: string;
  size: number;
  lastModified?: number;
  readBytes: () => Promise<Uint8Array>;
}

interface DriveRomRef {
  file: DriveFileMeta;
  folderId?: string;
  isFolderBased: boolean;
  relPath: string;
  coverRelPath?: string;
}

interface DriveBiosRef {
  file: DriveFileMeta;
  relPath: string;
}

let cachedDriveSession: CachedGoogleDriveSession | null = null;
let activeUploadRunning = false;
const driveRomRefMap = new Map<string, DriveRomRef>();
const driveBiosFileMap = new Map<string, DriveBiosRef>();

function guessMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".zip")) return "application/zip";
  return "application/octet-stream";
}

function isIgnoredSyncEntry(name: string, isDir: boolean, depth: number): boolean {
  if (!name || name === "." || name === "..") return true;
  const lower = name.toLowerCase();
  if (
    lower === ".ds_store" ||
    lower.startsWith("._") ||
    lower === ".git" ||
    lower === ".spotlight-v100" ||
    lower === ".trashes" ||
    lower === ".initial-backup" ||
    lower.includes(".tmp.")
  ) {
    return true;
  }
  if (name.startsWith(".")) {
    // Allow `.saves` at the root of the MAME folder so save states & NVRAM sync cleanly
    return !(isDir && depth === 0 && lower === ".saves");
  }
  return false;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx], idx);
      }
    },
  );
  await Promise.all(runners);
}

function isCacheFresh(
  cached: { fileId: string; md5Checksum?: string; modifiedTime?: string } | null,
  remote: DriveFileMeta,
): boolean {
  if (!cached || cached.fileId !== remote.id) return false;
  if (remote.md5Checksum && cached.md5Checksum) {
    return cached.md5Checksum.toLowerCase() === remote.md5Checksum.toLowerCase();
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
  romRefs?: Array<[string, DriveRomRef]>;
  biosRefs?: Array<[string, DriveBiosRef]>;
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
      romRefs: Array.from(driveRomRefMap.entries()),
      biosRefs: Array.from(driveBiosFileMap.entries()),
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

    if (Array.isArray(parsed.romRefs) && parsed.romRefs.length > 0) {
      driveRomRefMap.clear();
      for (const [id, ref] of parsed.romRefs) {
        if (id && ref?.file?.id) {
          driveRomRefMap.set(id, ref);
        }
      }
    }
    if (Array.isArray(parsed.biosRefs) && parsed.biosRefs.length > 0) {
      driveBiosFileMap.clear();
      for (const [key, ref] of parsed.biosRefs) {
        if (key && ref?.file?.id) {
          driveBiosFileMap.set(key, ref);
        }
      }
    }

    const hydratedGames = await Promise.all(
      parsed.games.map(async (item) => {
        let coverImage: string | undefined;
        try {
          const cachedCover = await getCachedDriveFile(`cover::${item.id}`);
          if (cachedCover) {
            coverImage = URL.createObjectURL(
              new Blob([cachedCover.bytes as unknown as BlobPart], {
                type: "image/png",
              }),
            );
          }
        } catch {
          // Ignore individual cover cache errors
        }
        const known = lookupKnownArcadeRom(item.romName);
        return {
          ...item,
          core: known?.defaultCore ?? item.core,
          vertical: known?.vertical ?? item.vertical,
          coverImage: coverImage || getDefaultArcadeSnapUrl(item.romName),
        };
      }),
    );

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
  persistDriveCatalog(null);
}

export async function deleteGoogleDriveGame(gameId: string): Promise<void> {
  const ref = driveRomRefMap.get(gameId);
  if (!ref) {
    throw new Error("삭제할 Google Drive 파일 정보를 찾지 못했습니다. 새로고침 후 다시 시도해 주세요.");
  }
  await trashDriveFile(ref.file.id);
  driveRomRefMap.delete(gameId);

  if (cachedDriveSession) {
    cachedDriveSession = {
      ...cachedDriveSession,
      games: cachedDriveSession.games.filter((g) => g.id !== gameId),
    };
    persistDriveCatalog(cachedDriveSession);
  }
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

function pickPrimaryRootFolder(
  allFiles: DriveFileMeta[],
): DriveFileMeta | null {
  const candidates = allFiles.filter(
    (f) =>
      f.mimeType === DRIVE_FOLDER_MIME &&
      f.name === GOOGLE_DRIVE_ROOT_FOLDER_NAME &&
      (!f.parents || f.parents.length > 0),
  );
  if (candidates.length <= 1) return candidates[0] ?? null;

  // Pick the Web-MAME folder with the most direct children (tie-break: oldest)
  const childCounts = new Map<string, number>();
  for (const f of allFiles) {
    for (const pid of f.parents || []) {
      childCounts.set(pid, (childCounts.get(pid) || 0) + 1);
    }
  }
  candidates.sort((a, b) => {
    const diff = (childCounts.get(b.id) || 0) - (childCounts.get(a.id) || 0);
    if (diff !== 0) return diff;
    const aMs = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
    const bMs = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
    return aMs - bMs;
  });
  return candidates[0];
}

/**
 * Finds and moves duplicate files (same folder + same lowercase filename) inside
 * `Google Drive/Web-MAME/` to Trash, keeping the newest copy of each file.
 */
export async function deduplicateGoogleDriveFiles(
  existingAllFiles?: DriveFileMeta[],
): Promise<{ trashedCount: number; trashedNames: string[] }> {
  const allFiles = existingAllFiles ?? (await listAllAccessibleDriveFiles());
  const rootFolder = pickPrimaryRootFolder(allFiles);
  if (!rootFolder) {
    return { trashedCount: 0, trashedNames: [] };
  }

  const childrenByParentId = new Map<string, DriveFileMeta[]>();
  for (const f of allFiles) {
    for (const pid of f.parents || []) {
      let arr = childrenByParentId.get(pid);
      if (!arr) {
        arr = [];
        childrenByParentId.set(pid, arr);
      }
      arr.push(f);
    }
  }

  const toTrash: DriveFileMeta[] = [];

  // Trash empty duplicate Web-MAME root folders if concurrent runs created them
  const duplicateRoots = allFiles.filter(
    (f) =>
      f.id !== rootFolder.id &&
      f.mimeType === DRIVE_FOLDER_MIME &&
      f.name === GOOGLE_DRIVE_ROOT_FOLDER_NAME &&
      (childrenByParentId.get(f.id)?.length ?? 0) === 0,
  );
  toTrash.push(...duplicateRoots);

  const visitedFolders = new Set<string>();
  const walkFolder = (folderId: string) => {
    if (visitedFolders.has(folderId)) return;
    visitedFolders.add(folderId);

    const children = childrenByParentId.get(folderId) || [];
    const filesByLowerName = new Map<string, DriveFileMeta[]>();

    for (const child of children) {
      if (child.mimeType === DRIVE_FOLDER_MIME) {
        walkFolder(child.id);
      } else {
        const key = child.name.toLowerCase();
        let group = filesByLowerName.get(key);
        if (!group) {
          group = [];
          filesByLowerName.set(key, group);
        }
        group.push(child);
      }
    }

    for (const group of filesByLowerName.values()) {
      if (group.length <= 1) continue;
      // Keep the newest copy (tie-break: largest size)
      group.sort((a, b) => {
        const bMs = b.modifiedTime ? Date.parse(b.modifiedTime) : 0;
        const aMs = a.modifiedTime ? Date.parse(a.modifiedTime) : 0;
        if (bMs !== aMs) return bMs - aMs;
        return (Number(b.size) || 0) - (Number(a.size) || 0);
      });
      for (let i = 1; i < group.length; i++) {
        toTrash.push(group[i]);
      }
    }
  };

  walkFolder(rootFolder.id);

  if (toTrash.length === 0) {
    return { trashedCount: 0, trashedNames: [] };
  }

  const trashedIds = new Set<string>();
  const trashedNames: string[] = [];

  await runWithConcurrency(toTrash, 4, async (dup) => {
    try {
      await trashDriveFile(dup.id);
      trashedIds.add(dup.id);
      trashedNames.push(dup.name);
    } catch {
      // Ignore individual trash errors
    }
  });

  if (existingAllFiles && trashedIds.size > 0) {
    for (let i = existingAllFiles.length - 1; i >= 0; i--) {
      if (trashedIds.has(existingAllFiles[i].id)) {
        existingAllFiles.splice(i, 1);
      }
    }
  }

  return { trashedCount: trashedIds.size, trashedNames };
}

export async function scanGoogleDriveGames(): Promise<CachedGoogleDriveSession> {
  const allFiles = await listAllAccessibleDriveFiles();

  let rootFolder = pickPrimaryRootFolder(allFiles);

  if (!rootFolder) {
    rootFolder = await createDriveFolder(GOOGLE_DRIVE_ROOT_FOLDER_NAME, "root");
  }

  // Automatically move any duplicate files in Web-MAME/ to Trash
  const dedup = await deduplicateGoogleDriveFiles(allFiles);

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

  const mirrorRoot = getActiveDriveMirrorHandle();
  const canReadMirror = mirrorRoot
    ? await ensureMirrorHandleReadable(mirrorRoot, false)
    : false;

  const rootChildren = childrenByParentId.get(rootFolder.id) || [];
  const coversFolder = rootChildren.find(
    (c) =>
      c.mimeType === DRIVE_FOLDER_MIME && c.name.toLowerCase() === "covers",
  );
  const biosFolder = rootChildren.find(
    (c) => c.mimeType === DRIVE_FOLDER_MIME && c.name.toLowerCase() === "bios",
  );

  const coverByStem = new Map<string, { meta: DriveFileMeta; relPath: string }>();
  const registerCoversIn = (files: DriveFileMeta[], prefix: string) => {
    for (const f of files) {
      if (f.mimeType === DRIVE_FOLDER_MIME) continue;
      const lower = f.name.toLowerCase();
      if (/\.(png|jpe?g|webp)$/.test(lower)) {
        coverByStem.set(lower.replace(/\.(png|jpe?g|webp)$/, ""), {
          meta: f,
          relPath: prefix ? `${prefix}/${f.name}` : f.name,
        });
      }
    }
  };
  registerCoversIn(rootChildren, "");
  if (coversFolder) {
    registerCoversIn(
      childrenByParentId.get(coversFolder.id) || [],
      coversFolder.name,
    );
  }

  if (biosFolder) {
    for (const f of childrenByParentId.get(biosFolder.id) || []) {
      if (f.mimeType !== DRIVE_FOLDER_MIME && !f.name.startsWith(".")) {
        driveBiosFileMap.set(f.name.toLowerCase(), {
          file: f,
          relPath: `${biosFolder.name}/${f.name}`,
        });
      }
    }
  }

  const jsonInRoot = new Map<string, DriveFileMeta>();
  for (const f of rootChildren) {
    if (f.mimeType !== DRIVE_FOLDER_MIME && f.name.toLowerCase().endsWith(".json")) {
      jsonInRoot.set(f.name.toLowerCase(), f);
    }
  }

  const loadCoverUrl = async (
    gameId: string,
    coverEntry?: { meta: DriveFileMeta; relPath: string },
  ): Promise<string | undefined> => {
    if (!coverEntry) return undefined;
    try {
      if (canReadMirror && mirrorRoot) {
        const local = await readMirrorFileCaseInsensitive(
          mirrorRoot,
          coverEntry.relPath,
        );
        if (
          local &&
          (!coverEntry.meta.md5Checksum ||
            md5Hex(local.bytes) === coverEntry.meta.md5Checksum.toLowerCase())
        ) {
          return URL.createObjectURL(
            new Blob([local.bytes as unknown as BlobPart], {
              type: guessMimeType(coverEntry.meta.name),
            }),
          );
        }
      }
      const bytes = await downloadDriveFileCached(
        `cover::${gameId}`,
        coverEntry.meta,
      );
      return URL.createObjectURL(
        new Blob([bytes as unknown as BlobPart], {
          type: guessMimeType(coverEntry.meta.name),
        }),
      );
    } catch {
      return undefined;
    }
  };

  const loadJsonMeta = async (
    cacheKey: string,
    jsonMeta?: DriveFileMeta,
    relPath?: string,
  ): Promise<CustomArcadeMeta> => {
    if (!jsonMeta) return {};
    try {
      if (canReadMirror && mirrorRoot && relPath) {
        const local = await readMirrorFileCaseInsensitive(mirrorRoot, relPath);
        if (
          local &&
          (!jsonMeta.md5Checksum ||
            md5Hex(local.bytes) === jsonMeta.md5Checksum.toLowerCase())
        ) {
          return JSON.parse(new TextDecoder("utf-8").decode(local.bytes));
        }
      }
      const bytes = await downloadDriveFileCached(cacheKey, jsonMeta);
      return JSON.parse(new TextDecoder("utf-8").decode(bytes));
    } catch {
      return {};
    }
  };

  interface PendingHydrateTask {
    run: () => Promise<OrderedArcadeGameConfig>;
  }
  const tasks: PendingHydrateTask[] = [];

  for (const child of rootChildren) {
    if (child.name.startsWith(".")) continue;

    if (child.mimeType !== DRIVE_FOLDER_MIME) {
      if (isKnownBiosFile(child.name)) {
        driveBiosFileMap.set(child.name.toLowerCase(), {
          file: child,
          relPath: child.name,
        });
        continue;
      }
      if (isRomArchiveFile(child.name)) {
        const shortName = extractRomShortName(child.name);
        const id = `gdrive:${shortName}`;
        const jsonMeta = jsonInRoot.get(`${shortName.toLowerCase()}.json`);
        const coverEntry = coverByStem.get(shortName.toLowerCase());
        driveRomRefMap.set(id, {
          file: child,
          folderId: rootFolder.id,
          isFolderBased: false,
          relPath: child.name,
          coverRelPath: coverEntry?.relPath,
        });
        tasks.push({
          run: async () => {
            const [customMeta, coverImage] = await Promise.all([
              loadJsonMeta(`meta::${id}`, jsonMeta, jsonMeta?.name),
              loadCoverUrl(id, coverEntry),
            ]);
            return buildArcadeGameConfig({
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
            });
          },
        });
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
          driveBiosFileMap.set(sc.name.toLowerCase(), {
            file: sc,
            relPath: `${child.name}/${sc.name}`,
          });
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
        const localCoverInSub = subChildren.find((f) =>
          /^(cover|thumbnail)\.(png|jpe?g|webp)$/i.test(f.name),
        );
        const coverEntry = localCoverInSub
          ? { meta: localCoverInSub, relPath: `${child.name}/${localCoverInSub.name}` }
          : coverByStem.get(shortName.toLowerCase());

        driveRomRefMap.set(id, {
          file: romFile,
          folderId: child.id,
          isFolderBased: true,
          relPath: `${child.name}/${romFile.name}`,
          coverRelPath: coverEntry?.relPath,
        });
        tasks.push({
          run: async () => {
            const [customMeta, coverImage] = await Promise.all([
              loadJsonMeta(
                `meta::${id}`,
                jsonFile,
                jsonFile ? `${child.name}/${jsonFile.name}` : undefined,
              ),
              loadCoverUrl(id, coverEntry),
            ]);
            return buildArcadeGameConfig({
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
            });
          },
        });
      } else if (subZips.length > 1) {
        for (const romFile of subZips) {
          const shortName = extractRomShortName(romFile.name);
          const id = `gdrive:${child.name}/${shortName}`;
          const jsonFile = subChildren.find(
            (f) => f.name.toLowerCase() === `${shortName.toLowerCase()}.json`,
          );
          const subCoverFile = subChildren.find(
            (f) =>
              f.mimeType !== DRIVE_FOLDER_MIME &&
              new RegExp(
                `^${shortName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(png|jpe?g|webp)$`,
                "i",
              ).test(f.name),
          );
          const coverEntry = subCoverFile
            ? { meta: subCoverFile, relPath: `${child.name}/${subCoverFile.name}` }
            : coverByStem.get(shortName.toLowerCase());

          driveRomRefMap.set(id, {
            file: romFile,
            folderId: child.id,
            isFolderBased: false,
            relPath: `${child.name}/${romFile.name}`,
            coverRelPath: coverEntry?.relPath,
          });
          tasks.push({
            run: async () => {
              const [subMeta, coverImage] = await Promise.all([
                loadJsonMeta(
                  `meta::${id}`,
                  jsonFile,
                  jsonFile ? `${child.name}/${jsonFile.name}` : undefined,
                ),
                loadCoverUrl(id, coverEntry),
              ]);
              return buildArcadeGameConfig({
                id,
                romName: romFile.name,
                customMeta: { category: child.name, ...subMeta },
                coverImage,
                gameFile: `gdrive://${romFile.id}`,
                sourceType: "google-drive",
                defaultBadge: "Google Drive",
                defaultDescription: `Google Drive (${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name}/${romFile.name})`,
                localPath: `Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${child.name}/${romFile.name}`,
                totalSize: Number(romFile.size) || undefined,
              });
            },
          });
        }
      }
    }
  }

  const ordered: OrderedArcadeGameConfig[] = [];
  await runWithConcurrency(tasks, 6, async (t) => {
    const cfg = await t.run();
    ordered.push(cfg);
  });

  const games = sortAndCleanOrderedArcadeGames(ordered);
  const biosFiles: BiosFileInfo[] = Array.from(driveBiosFileMap.values()).map(
    (b) => ({
      name: b.file.name,
      size: Number(b.file.size) || undefined,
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
    deduplicatedCount: dedup.trashedCount,
  };

  cachedDriveSession = session;
  persistDriveCatalog(session);
  return session;
}

async function collectDirHandleFilesForUpload(
  dirHandle: any,
  prefix = "",
  depth = 0,
): Promise<LocalFileToUpload[]> {
  const results: LocalFileToUpload[] = [];
  for await (const [name, entry] of dirHandle.entries()) {
    const isDir = entry.kind === "directory";
    if (isIgnoredSyncEntry(name, isDir, depth)) continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (isDir) {
      const nested = await collectDirHandleFilesForUpload(
        entry,
        relPath,
        depth + 1,
      );
      results.push(...nested);
    } else if (entry.kind === "file") {
      const file: File = await entry.getFile();
      results.push({
        relPath,
        size: file.size,
        lastModified: file.lastModified,
        readBytes: async () => new Uint8Array(await file.arrayBuffer()),
      });
    }
  }
  return results;
}

interface RemoteTreeIndexed {
  filesByLowerRelPath: Map<string, DriveFileMeta>;
  foldersByLowerRelPath: Map<string, string>;
  folderCacheExact: Map<string, string>;
}

function buildRemoteTreeFromBulkList(
  targetRootId: string,
  allFiles: DriveFileMeta[],
): RemoteTreeIndexed {
  const childrenByParentId = new Map<string, DriveFileMeta[]>();
  for (const f of allFiles) {
    for (const pid of f.parents || []) {
      let arr = childrenByParentId.get(pid);
      if (!arr) {
        arr = [];
        childrenByParentId.set(pid, arr);
      }
      arr.push(f);
    }
  }

  const filesByLowerRelPath = new Map<string, DriveFileMeta>();
  const foldersByLowerRelPath = new Map<string, string>();
  const folderCacheExact = new Map<string, string>();

  const walk = (parentId: string, prefix: string) => {
    const children = childrenByParentId.get(parentId) || [];
    for (const child of children) {
      const rel = prefix ? `${prefix}/${child.name}` : child.name;
      if (child.mimeType === DRIVE_FOLDER_MIME) {
        foldersByLowerRelPath.set(rel.toLowerCase(), child.id);
        folderCacheExact.set(rel, child.id);
        walk(child.id, rel);
      } else {
        filesByLowerRelPath.set(rel.toLowerCase(), child);
      }
    }
  };

  walk(targetRootId, "");
  return { filesByLowerRelPath, foldersByLowerRelPath, folderCacheExact };
}

function isSingleGameSubfolderSelection(
  pickedFolderName: string,
  entries: LocalFileToUpload[],
): boolean {
  const lowerFolder = pickedFolderName.toLowerCase();
  if (
    lowerFolder === "mame" ||
    lowerFolder === "roms" ||
    lowerFolder === GOOGLE_DRIVE_ROOT_FOLDER_NAME.toLowerCase()
  ) {
    return false;
  }
  if (entries.some((e) => e.relPath.includes("/"))) {
    return false;
  }
  const nonBiosZips = entries.filter(
    (e) => isRomArchiveFile(e.relPath) && !isKnownBiosFile(e.relPath),
  );
  if (nonBiosZips.length !== 1) {
    return false;
  }
  const romStem = extractRomShortName(nonBiosZips[0].relPath).toLowerCase();
  const hasGameMarker = entries.some((e) => {
    const l = e.relPath.toLowerCase();
    return l === "game.json" || /^(cover|thumbnail)\.(png|jpe?g|webp)$/.test(l);
  });
  return hasGameMarker || lowerFolder === romStem;
}

export async function uploadEntriesToGoogleDrive(
  pickedFolderName: string,
  entries: LocalFileToUpload[],
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  if (activeUploadRunning) {
    throw new Error(
      "이미 Google Drive 동기화가 진행 중입니다. 완료될 때까지 잠시 기다려 주세요.",
    );
  }

  // Deduplicate incoming entries by case-insensitive relative path
  const uniqueByPath = new Map<string, LocalFileToUpload>();
  for (const entry of entries) {
    uniqueByPath.set(entry.relPath.toLowerCase(), entry);
  }
  const uniqueEntries = Array.from(uniqueByPath.values());

  if (uniqueEntries.length === 0) {
    throw new Error("업로드할 파일이 선택한 폴더 안에 없습니다.");
  }

  activeUploadRunning = true;
  try {
    onProgress?.({
      uploaded: 0,
      skipped: 0,
      total: uniqueEntries.length,
      currentFile: "Google Drive 기존 파일 비교 중...",
    });

    const allFiles = await listAllAccessibleDriveFiles();
    let rootFolder = pickPrimaryRootFolder(allFiles);

    if (!rootFolder) {
      rootFolder = await createDriveFolder(
        GOOGLE_DRIVE_ROOT_FOLDER_NAME,
        "root",
      );
      allFiles.push(rootFolder);
    }

    // Clean any pre-existing duplicates before comparing & uploading
    await deduplicateGoogleDriveFiles(allFiles);

    let targetFolder: DriveFileMeta = rootFolder;
    if (isSingleGameSubfolderSelection(pickedFolderName, uniqueEntries)) {
      const existingSub =
        allFiles.find(
          (f) =>
            f.mimeType === DRIVE_FOLDER_MIME &&
            f.parents?.includes(rootFolder!.id) &&
            f.name.toLowerCase() === pickedFolderName.toLowerCase(),
        ) ?? null;
      if (existingSub) {
        targetFolder = existingSub;
      } else {
        targetFolder = await findOrCreateDriveFolder(
          pickedFolderName,
          rootFolder.id,
        );
        allFiles.push(targetFolder);
      }
    }

    const { filesByLowerRelPath, folderCacheExact } =
      buildRemoteTreeFromBulkList(targetFolder.id, allFiles);

    // Pre-create all unique directory paths sequentially (shallowest first)
    // so parallel file uploads never create duplicate folders in Google Drive.
    const uniqueDirPaths = new Set<string>();
    for (const entry of uniqueEntries) {
      const parts = entry.relPath.split("/").filter(Boolean);
      parts.pop();
      if (parts.length > 0) {
        uniqueDirPaths.add(parts.join("/"));
      }
    }
    const sortedDirPaths = Array.from(uniqueDirPaths).sort(
      (a, b) => a.split("/").length - b.split("/").length,
    );
    for (const dirPath of sortedDirPaths) {
      await ensureDriveFolderPath(
        targetFolder.id,
        dirPath.split("/"),
        folderCacheExact,
      );
    }

    let uploaded = 0;
    let skipped = 0;
    const total = uniqueEntries.length;

    await runWithConcurrency(uniqueEntries, 4, async (entry) => {
      const lowerKey = entry.relPath.toLowerCase();
      const existing = filesByLowerRelPath.get(lowerKey);
      const bytes = await entry.readBytes();

      if (
        existing &&
        Number(existing.size) === bytes.byteLength &&
        (!existing.md5Checksum ||
          md5Hex(bytes) === existing.md5Checksum.toLowerCase())
      ) {
        skipped += 1;
        onProgress?.({
          uploaded,
          skipped,
          total,
          currentFile: `${entry.relPath} (동일 파일 건너뜀)`,
        });
        return;
      }

      // Protect newer cloud saves if uploading a whole folder whose local `.saves/` is older than Drive
      const isSaveFile = lowerKey.startsWith(".saves/");
      if (
        isSaveFile &&
        existing?.modifiedTime &&
        entry.lastModified &&
        Date.parse(existing.modifiedTime) > entry.lastModified + 5_000
      ) {
        skipped += 1;
        onProgress?.({
          uploaded,
          skipped,
          total,
          currentFile: `${entry.relPath} (Drive 최신 세이브 유지)`,
        });
        return;
      }

      const mime = guessMimeType(entry.relPath);
      if (existing) {
        const updated = await updateDriveFileBytes(existing.id, bytes, mime);
        filesByLowerRelPath.set(lowerKey, updated);
      } else {
        const parts = entry.relPath.split("/").filter(Boolean);
        const fileName = parts.pop()!;
        const parentId =
          parts.length > 0
            ? await ensureDriveFolderPath(
                targetFolder.id,
                parts,
                folderCacheExact,
              )
            : targetFolder.id;
        const created = await uploadNewDriveFile(
          parentId,
          fileName,
          bytes,
          mime,
        );
        filesByLowerRelPath.set(lowerKey, created);
      }

      uploaded += 1;
      onProgress?.({
        uploaded,
        skipped,
        total,
        currentFile: existing ? `${entry.relPath} (갱신됨)` : entry.relPath,
      });
    });

    onProgress?.({ uploaded, skipped, total, currentFile: "" });
    return { uploaded, skipped, total };
  } finally {
    activeUploadRunning = false;
  }
}

/**
 * Uploads an entire local MAME directory (picked via showDirectoryPicker, including
 * ROMs, BIOS, `covers/`, subfolders, and `.saves/`) into `Google Drive/Web-MAME/`.
 */
export async function uploadDirectoryHandleToGoogleDrive(
  dirHandle: any,
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  const files = await collectDirHandleFilesForUpload(dirHandle);
  return uploadEntriesToGoogleDrive(dirHandle.name, files, onProgress);
}

/**
 * Uploads a local MAME directory picked via `<input webkitdirectory>` fallback.
 */
export async function uploadFileListToGoogleDrive(
  fileList: FileList,
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  const rawFiles = Array.from(fileList);
  if (rawFiles.length === 0) {
    return { uploaded: 0, skipped: 0, total: 0 };
  }
  const firstRel = (rawFiles[0] as any).webkitRelativePath || rawFiles[0].name;
  const rootName = firstRel.split("/")[0] || "mame";

  const entries: LocalFileToUpload[] = [];
  for (const file of rawFiles) {
    const fullRel: string = (file as any).webkitRelativePath || file.name;
    const parts = fullRel.split("/").filter(Boolean);
    const subParts = parts.length > 1 ? parts.slice(1) : parts;
    let ignored = false;
    for (let i = 0; i < subParts.length; i++) {
      const isDir = i < subParts.length - 1;
      if (isIgnoredSyncEntry(subParts[i], isDir, i)) {
        ignored = true;
        break;
      }
    }
    if (ignored) continue;
    const relPath = subParts.join("/");
    if (!relPath) continue;
    entries.push({
      relPath,
      size: file.size,
      lastModified: file.lastModified,
      readBytes: async () => new Uint8Array(await file.arrayBuffer()),
    });
  }

  return uploadEntriesToGoogleDrive(rootName, entries, onProgress);
}

/**
 * When running locally (`npm run dev`), syncs `~/games/mame` (including `.saves/` and `covers/`)
 * directly from the local dev server to `Google Drive/Web-MAME/` without opening a folder picker.
 */
export async function uploadLocalServerToGoogleDrive(
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{
  uploaded: number;
  skipped: number;
  total: number;
  displayDir: string;
}> {
  const treeRes = await fetch("/api/local-mame/sync-tree", {
    cache: "no-store",
  });
  const ct = treeRes.headers.get("content-type") || "";
  if (!treeRes.ok || !ct.includes("application/json")) {
    throw new Error("로컬 개발 서버(/api/local-mame)에 연결되어 있지 않습니다.");
  }
  const treeData = (await treeRes.json()) as {
    displayDir: string;
    folderName: string;
    files: Array<{ relPath: string; size: number; mtimeMs: number }>;
  };

  const entries: LocalFileToUpload[] = (treeData.files || []).map((item) => ({
    relPath: item.relPath,
    size: item.size,
    lastModified: item.mtimeMs,
    readBytes: async () => {
      const rawRes = await fetch(
        `/api/local-mame/sync-raw?path=${encodeURIComponent(item.relPath)}`,
        { cache: "no-store" },
      );
      if (!rawRes.ok) {
        throw new Error(`로컬 파일 읽기 실패: ${item.relPath}`);
      }
      return new Uint8Array(await rawRes.arrayBuffer());
    },
  }));

  const res = await uploadEntriesToGoogleDrive(
    treeData.folderName || "mame",
    entries,
    onProgress,
  );
  return { ...res, displayDir: treeData.displayDir };
}

/**
 * Uploads individual flat files (`.zip` ROMs/BIOS, covers, etc.) into `Google Drive/Web-MAME/`.
 */
export async function uploadFilesToGoogleDrive(
  files: File[],
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  const entries: LocalFileToUpload[] = files.map((file) => ({
    relPath: file.name,
    size: file.size,
    lastModified: file.lastModified,
    readBytes: async () => new Uint8Array(await file.arrayBuffer()),
  }));
  return uploadEntriesToGoogleDrive("mame", entries, onProgress);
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

  async function getMirrorAccess(): Promise<{
    root: any | null;
    canRead: boolean;
    canWrite: boolean;
  }> {
    const root = getActiveDriveMirrorHandle();
    if (!root) return { root: null, canRead: false, canWrite: false };
    const canWrite = await ensureMirrorHandleWritable(root, false);
    const canRead =
      canWrite || (await ensureMirrorHandleReadable(root, false));
    return { root, canRead, canWrite };
  }

  async function getSavesFolderId(core: ArcadeCoreId): Promise<string> {
    const session = await ensureSession();
    return ensureDriveFolderPath(
      session.rootFolderId,
      [".saves", game.romShortName, core],
      folderCache,
    );
  }

  function getSaveMirrorRelPath(core: ArcadeCoreId, fileName: string): string {
    return `.saves/${game.romShortName}/${core}/${fileName}`;
  }

  const memoryStateCache = new Map<string, Uint8Array>();

  const stateCacheKey = (core: ArcadeCoreId, slot: number) =>
    `state::${game.id}::${core}::${slot}`;
  const memoryStateKey = (core: ArcadeCoreId, slot: number) =>
    `${core}:${slot}`;

  async function warmStateSlotInBackground(
    core: ArcadeCoreId,
    slot: number,
    remoteMeta: DriveFileMeta,
  ): Promise<void> {
    const memKey = memoryStateKey(core, slot);
    if (memoryStateCache.has(memKey)) return;
    const idbKey = stateCacheKey(core, slot);
    try {
      const cached = await getCachedDriveFile(idbKey);
      if (
        cached &&
        cached.bytes.byteLength > 0 &&
        ((remoteMeta.md5Checksum &&
          cached.md5Checksum === remoteMeta.md5Checksum) ||
          (remoteMeta.modifiedTime &&
            cached.modifiedTime === remoteMeta.modifiedTime))
      ) {
        memoryStateCache.set(memKey, cached.bytes);
        return;
      }
      const remoteBytes = await downloadDriveFileBytes(remoteMeta.id);
      memoryStateCache.set(memKey, remoteBytes);
      await putCachedDriveFile({
        key: idbKey,
        fileId: remoteMeta.id,
        md5Checksum: remoteMeta.md5Checksum,
        modifiedTime: remoteMeta.modifiedTime,
        size: remoteBytes.byteLength,
        bytes: remoteBytes,
      }).catch(() => undefined);
    } catch {
      // Background warm-up is best-effort
    }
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

  /**
   * Two-way sync helper for `.saves/<rom>/<core>/<fileName>`:
   * Compares Google Drive and the local mirror folder (if connected), returns the latest bytes,
   * and keeps the lagging side updated automatically.
   */
  async function loadAndSyncSaveBytes(
    core: ArcadeCoreId,
    fileName: string,
    companionFileName?: string,
  ): Promise<Uint8Array | null> {
    const mirror = await getMirrorAccess();
    const saveRelPath = getSaveMirrorRelPath(core, fileName);

    const [folderId, localFile] = await Promise.all([
      getSavesFolderId(core).catch(() => null),
      mirror.canRead && mirror.root
        ? readMirrorFileCaseInsensitive(mirror.root, saveRelPath)
        : Promise.resolve(null),
    ]);

    const remoteChildren = folderId
      ? await listDriveChildren(folderId).catch(() => [] as DriveFileMeta[])
      : [];
    const remoteMeta = remoteChildren.find(
      (c) => c.name.toLowerCase() === fileName.toLowerCase(),
    );

    // Case 1: Both local mirror and Google Drive have this save file
    if (localFile && remoteMeta) {
      const localMd5 = md5Hex(localFile.bytes);
      if (
        remoteMeta.md5Checksum &&
        localMd5 === remoteMeta.md5Checksum.toLowerCase()
      ) {
        return localFile.bytes;
      }

      const remoteMs = remoteMeta.modifiedTime
        ? Date.parse(remoteMeta.modifiedTime)
        : 0;
      if (localFile.lastModified > remoteMs + 2_000 && folderId) {
        // Local mirror is newer (e.g. played locally via npm run dev) -> push up to Google Drive
        updateDriveFileBytes(
          remoteMeta.id,
          localFile.bytes,
          guessMimeType(fileName),
        ).catch(() => undefined);

        if (companionFileName && mirror.root) {
          const companionRel = getSaveMirrorRelPath(core, companionFileName);
          readMirrorFileCaseInsensitive(mirror.root, companionRel)
            .then((comp) => {
              if (!comp) return;
              const existingComp = remoteChildren.find(
                (c) => c.name.toLowerCase() === companionFileName.toLowerCase(),
              );
              const mime = guessMimeType(companionFileName);
              return existingComp
                ? updateDriveFileBytes(existingComp.id, comp.bytes, mime)
                : uploadNewDriveFile(
                    folderId,
                    companionFileName,
                    comp.bytes,
                    mime,
                  );
            })
            .catch(() => undefined);
        }
        return localFile.bytes;
      }

      // Google Drive is newer -> pull down and update local mirror
      const remoteBytes = await downloadDriveFileBytes(remoteMeta.id);
      if (mirror.canWrite && mirror.root) {
        await writeMirrorFileCaseInsensitive(
          mirror.root,
          saveRelPath,
          remoteBytes,
        ).catch(() => undefined);
      }
      return remoteBytes;
    }

    // Case 2: Only local mirror has this save -> use it and upload to Google Drive
    if (localFile && !remoteMeta) {
      if (folderId) {
        uploadNewDriveFile(
          folderId,
          fileName,
          localFile.bytes,
          guessMimeType(fileName),
        ).catch(() => undefined);
        if (companionFileName && mirror.root) {
          const companionRel = getSaveMirrorRelPath(core, companionFileName);
          readMirrorFileCaseInsensitive(mirror.root, companionRel)
            .then((comp) => {
              if (!comp) return;
              return uploadNewDriveFile(
                folderId,
                companionFileName,
                comp.bytes,
                guessMimeType(companionFileName),
              );
            })
            .catch(() => undefined);
        }
      }
      return localFile.bytes;
    }

    // Case 3: Only Google Drive has this save -> download and mirror locally
    if (!localFile && remoteMeta) {
      const remoteBytes = await downloadDriveFileBytes(remoteMeta.id);
      if (mirror.canWrite && mirror.root) {
        await writeMirrorFileCaseInsensitive(
          mirror.root,
          saveRelPath,
          remoteBytes,
        ).catch(() => undefined);
      }
      return remoteBytes;
    }

    return null;
  }

  return {
    storageLabel: getActiveDriveMirrorHandle()
      ? "Google Drive + 로컬 미러"
      : "Google Drive",
    canSaveCoverDirectly: true,

    async loadRomFile(onProgress?: (p: LoadProgress) => void): Promise<File> {
      await ensureSession();
      const ref = driveRomRefMap.get(game.id);
      if (!ref) {
        throw new Error("Google Drive에서 ROM 파일을 찾지 못했습니다.");
      }

      const mirror = await getMirrorAccess();
      if (mirror.canRead && mirror.root) {
        const local =
          (await readMirrorFileCaseInsensitive(mirror.root, ref.relPath)) ??
          (ref.relPath !== game.romName
            ? await readMirrorFileCaseInsensitive(mirror.root, game.romName)
            : null);
        if (
          local &&
          (!ref.file.md5Checksum ||
            md5Hex(local.bytes) === ref.file.md5Checksum.toLowerCase())
        ) {
          onProgress?.({
            phase: "downloading-rom",
            message: `로컬 캐시 폴더에서 ${game.romName} 읽는 중...`,
          });
          return new File([local.bytes as unknown as BlobPart], game.romName, {
            type: "application/zip",
          });
        }
      }

      onProgress?.({
        phase: "downloading-rom",
        message: `Google Drive에서 ${game.romName} 내려받는 중...`,
      });
      const bytes = await downloadDriveFileCached(`rom::${game.id}`, ref.file);

      if (mirror.canWrite && mirror.root) {
        writeMirrorFileCaseInsensitive(mirror.root, ref.relPath, bytes).catch(
          () => undefined,
        );
      }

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
        message: `BIOS ${driveBiosFileMap.size}개 준비 중...`,
      });

      const mirror = await getMirrorAccess();
      const files: File[] = [];

      for (const biosRef of driveBiosFileMap.values()) {
        try {
          let bytes: Uint8Array | null = null;
          if (mirror.canRead && mirror.root) {
            const candidates = Array.from(
              new Set([
                biosRef.relPath,
                biosRef.file.name,
                `bios/${biosRef.file.name}`,
              ]),
            );
            for (const candidate of candidates) {
              const local = await readMirrorFileCaseInsensitive(
                mirror.root,
                candidate,
              );
              if (
                local &&
                (!biosRef.file.md5Checksum ||
                  md5Hex(local.bytes) === biosRef.file.md5Checksum.toLowerCase())
              ) {
                bytes = local.bytes;
                break;
              }
            }
          }

          if (!bytes) {
            bytes = await downloadDriveFileCached(
              `bios::${biosRef.file.name.toLowerCase()}`,
              biosRef.file,
            );
            if (mirror.canWrite && mirror.root) {
              writeMirrorFileCaseInsensitive(
                mirror.root,
                biosRef.relPath,
                bytes,
              ).catch(() => undefined);
            }
          }

          files.push(
            new File([bytes as unknown as BlobPart], biosRef.file.name, {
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
        const bytes = await loadAndSyncSaveBytes(core, "game.srm");
        if (!bytes) return null;
        return new Blob([bytes as unknown as BlobPart], {
          type: "application/octet-stream",
        });
      } catch {
        return null;
      }
    },

    async saveSram(core: ArcadeCoreId, data: Blob): Promise<void> {
      const bytes = new Uint8Array(await data.arrayBuffer());
      const mirror = await getMirrorAccess();
      if (mirror.canWrite && mirror.root) {
        await writeMirrorFileCaseInsensitive(
          mirror.root,
          getSaveMirrorRelPath(core, "game.srm"),
          bytes,
        ).catch(() => undefined);
      }
      const folderId = await getSavesFolderId(core);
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
      const memKey = memoryStateKey(core, slot);
      const memBytes = memoryStateCache.get(memKey);
      if (memBytes && memBytes.byteLength > 0) {
        return new Blob([memBytes as unknown as BlobPart], {
          type: "application/octet-stream",
        });
      }

      try {
        const bytes = await loadAndSyncSaveBytes(
          core,
          `slot${slot}.state`,
          `slot${slot}.png`,
        );
        if (!bytes) return null;
        memoryStateCache.set(memKey, bytes);
        return new Blob([bytes as unknown as BlobPart], {
          type: "application/octet-stream",
        });
      } catch {
        const cached = await getCachedDriveFile(stateCacheKey(core, slot)).catch(
          () => null,
        );
        if (cached && cached.bytes.byteLength > 0) {
          memoryStateCache.set(memKey, cached.bytes);
          return new Blob([cached.bytes as unknown as BlobPart], {
            type: "application/octet-stream",
          });
        }
        return null;
      }
    },

    async saveSaveState(
      core: ArcadeCoreId,
      slot: number,
      state: Blob,
      thumbnail?: Blob,
    ): Promise<void> {
      const stateBytes = new Uint8Array(await state.arrayBuffer());
      const thumbBytes = thumbnail
        ? new Uint8Array(await thumbnail.arrayBuffer())
        : undefined;

      // Update in-memory cache immediately so subsequent loads are instant
      memoryStateCache.set(memoryStateKey(core, slot), stateBytes);

      const mirror = await getMirrorAccess();
      if (mirror.canWrite && mirror.root) {
        await writeMirrorFileCaseInsensitive(
          mirror.root,
          getSaveMirrorRelPath(core, `slot${slot}.state`),
          stateBytes,
        ).catch(() => undefined);
        if (thumbBytes) {
          await writeMirrorFileCaseInsensitive(
            mirror.root,
            getSaveMirrorRelPath(core, `slot${slot}.png`),
            thumbBytes,
          ).catch(() => undefined);
        }
      }

      const folderId = await getSavesFolderId(core);
      const savedState = await upsertFileInFolder(
        folderId,
        `slot${slot}.state`,
        stateBytes,
        "application/octet-stream",
      );
      await putCachedDriveFile({
        key: stateCacheKey(core, slot),
        fileId: savedState.id,
        md5Checksum: savedState.md5Checksum,
        modifiedTime: savedState.modifiedTime,
        size: stateBytes.byteLength,
        bytes: stateBytes,
      }).catch(() => undefined);
      if (thumbBytes) {
        const savedThumb = await upsertFileInFolder(
          folderId,
          `slot${slot}.png`,
          thumbBytes,
          "image/png",
        ).catch(() => null);
        if (savedThumb) {
          await putCachedDriveFile({
            key: `thumb::${game.id}::${core}::${slot}`,
            fileId: savedThumb.id,
            md5Checksum: savedThumb.md5Checksum,
            modifiedTime: savedThumb.modifiedTime,
            size: thumbBytes.byteLength,
            bytes: thumbBytes,
          }).catch(() => undefined);
        }
      }
    },

    async listSaveStateSlots(core: ArcadeCoreId): Promise<SaveStateSlotMeta[]> {
      try {
        const mirror = await getMirrorAccess();
        const folderId = await getSavesFolderId(core).catch(() => null);
        const children = folderId
          ? await listDriveChildren(folderId).catch(() => [] as DriveFileMeta[])
          : [];

        const slots: SaveStateSlotMeta[] = [];
        for (const slot of [1, 2, 3]) {
          const stateMeta = children.find(
            (c) => c.name.toLowerCase() === `slot${slot}.state`,
          );
          if (slot === 1 && stateMeta) {
            void warmStateSlotInBackground(core, 1, stateMeta);
          }
          const thumbMeta = children.find(
            (c) => c.name.toLowerCase() === `slot${slot}.png`,
          );

          const localState =
            mirror.canRead && mirror.root
              ? await readMirrorFileCaseInsensitive(
                  mirror.root,
                  getSaveMirrorRelPath(core, `slot${slot}.state`),
                )
              : null;
          const localThumb =
            localState && mirror.canRead && mirror.root
              ? await readMirrorFileCaseInsensitive(
                  mirror.root,
                  getSaveMirrorRelPath(core, `slot${slot}.png`),
                )
              : null;

          if (!stateMeta && !localState) continue;

          const remoteUpdatedAt = stateMeta?.modifiedTime
            ? Date.parse(stateMeta.modifiedTime)
            : 0;
          const localUpdatedAt = localState?.lastModified ?? 0;
          const preferLocal =
            Boolean(localState) &&
            (!stateMeta || localUpdatedAt >= remoteUpdatedAt);

          let thumbnailUrl: string | undefined;
          if (preferLocal && localThumb) {
            thumbnailUrl = URL.createObjectURL(
              new Blob([localThumb.bytes as unknown as BlobPart], {
                type: "image/png",
              }),
            );
          } else if (thumbMeta) {
            try {
              const tb = await downloadDriveFileCached(
                `thumb::${game.id}::${core}::${slot}`,
                thumbMeta,
              );
              thumbnailUrl = URL.createObjectURL(
                new Blob([tb as unknown as BlobPart], { type: "image/png" }),
              );
            } catch {
              if (localThumb) {
                thumbnailUrl = URL.createObjectURL(
                  new Blob([localThumb.bytes as unknown as BlobPart], {
                    type: "image/png",
                  }),
                );
              }
            }
          } else if (localThumb) {
            thumbnailUrl = URL.createObjectURL(
              new Blob([localThumb.bytes as unknown as BlobPart], {
                type: "image/png",
              }),
            );
          }

          slots.push({
            slot,
            updatedAt: preferLocal
              ? localUpdatedAt || undefined
              : remoteUpdatedAt || localUpdatedAt || undefined,
            size: preferLocal
              ? localState!.size
              : Number(stateMeta?.size) || localState?.size || 0,
            thumbnailUrl,
          });
        }
        return slots;
      } catch {
        return [];
      }
    },

    async saveCoverImage(bytes: Uint8Array): Promise<void> {
      const session = await ensureSession();
      const ref = driveRomRefMap.get(game.id);
      const mirror = await getMirrorAccess();

      if (ref?.isFolderBased && ref.folderId) {
        const folderRel = ref.relPath.split("/").slice(0, -1).join("/");
        if (mirror.canWrite && mirror.root && folderRel) {
          await writeMirrorFileCaseInsensitive(
            mirror.root,
            `${folderRel}/cover.png`,
            bytes,
          ).catch(() => undefined);
        }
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
        if (mirror.canWrite && mirror.root) {
          await writeMirrorFileCaseInsensitive(
            mirror.root,
            `covers/${game.romShortName}.png`,
            bytes,
          ).catch(() => undefined);
        }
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
