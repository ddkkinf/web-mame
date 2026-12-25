/* eslint-disable @typescript-eslint/no-explicit-any */

const HANDLE_DB_NAME = "web-mame-local-handles";
const HANDLE_STORE_NAME = "handles";
const MIRROR_HANDLE_KEY = "gdrive-local-mirror-dir";

let activeMirrorRootHandle: any | null = null;

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        req.result.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function getActiveDriveMirrorHandle(): any | null {
  return activeMirrorRootHandle;
}

export function setActiveDriveMirrorHandle(handle: any | null): void {
  activeMirrorRootHandle = handle;
}

export async function savePersistedDriveMirrorHandle(
  handle: any,
): Promise<void> {
  activeMirrorRootHandle = handle;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).put(handle, MIRROR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IDB errors
  }
}

export async function loadPersistedDriveMirrorHandle(): Promise<any | null> {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
      const req = tx.objectStore(HANDLE_STORE_NAME).get(MIRROR_HANDLE_KEY);
      req.onsuccess = () => {
        const handle = req.result ?? null;
        if (handle && !activeMirrorRootHandle) {
          activeMirrorRootHandle = handle;
        }
        resolve(handle);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearPersistedDriveMirrorHandle(): Promise<void> {
  activeMirrorRootHandle = null;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).delete(MIRROR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

export async function ensureMirrorHandleReadable(
  handle: any,
  interactive = false,
): Promise<boolean> {
  if (!handle) return false;
  try {
    const q = await handle.queryPermission?.({ mode: "read" });
    if (q === "granted") return true;
    if (!interactive || q === "denied") return false;
    if (typeof handle.requestPermission === "function") {
      const req = await handle.requestPermission({ mode: "read" });
      return req === "granted";
    }
  } catch {
    return false;
  }
  return false;
}

export async function ensureMirrorHandleWritable(
  handle: any,
  interactive = false,
): Promise<boolean> {
  if (!handle) return false;
  try {
    const q = await handle.queryPermission?.({ mode: "readwrite" });
    if (q === "granted") return true;
    if (!interactive || q === "denied") return false;
    if (typeof handle.requestPermission === "function") {
      const req = await handle.requestPermission({ mode: "readwrite" });
      return req === "granted";
    }
  } catch {
    return false;
  }
  return false;
}

async function findCaseInsensitiveEntryName(
  dirHandle: any,
  targetName: string,
): Promise<string> {
  const lower = targetName.toLowerCase();
  try {
    for await (const [name] of dirHandle.entries()) {
      if (name.toLowerCase() === lower) {
        return name;
      }
    }
  } catch {
    // Ignore enumeration errors
  }
  return targetName;
}

export async function getMirrorSubDirCaseInsensitive(
  rootHandle: any,
  parts: string[],
  create: boolean,
): Promise<any | null> {
  let current = rootHandle;
  for (const part of parts) {
    if (!part) continue;
    const actualName = await findCaseInsensitiveEntryName(current, part);
    try {
      current = await current.getDirectoryHandle(actualName, { create });
    } catch {
      return null;
    }
  }
  return current;
}

export interface MirrorFileReadResult {
  actualRelPath: string;
  bytes: Uint8Array;
  size: number;
  lastModified: number;
  file: File;
}

export async function readMirrorFileCaseInsensitive(
  rootHandle: any,
  relPath: string,
): Promise<MirrorFileReadResult | null> {
  const parts = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;

  const parentDir =
    parts.length > 0
      ? await getMirrorSubDirCaseInsensitive(rootHandle, parts, false)
      : rootHandle;
  if (!parentDir) return null;

  const actualName = await findCaseInsensitiveEntryName(parentDir, fileName);
  try {
    const fileHandle = await parentDir.getFileHandle(actualName, {
      create: false,
    });
    const file: File = await fileHandle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    return {
      actualRelPath: [...parts, actualName].join("/"),
      bytes,
      size: file.size,
      lastModified: file.lastModified,
      file,
    };
  } catch {
    return null;
  }
}

export async function getMirrorFileMetaCaseInsensitive(
  rootHandle: any,
  relPath: string,
): Promise<{ actualRelPath: string; file: File } | null> {
  const parts = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;

  const parentDir =
    parts.length > 0
      ? await getMirrorSubDirCaseInsensitive(rootHandle, parts, false)
      : rootHandle;
  if (!parentDir) return null;

  const actualName = await findCaseInsensitiveEntryName(parentDir, fileName);
  try {
    const fileHandle = await parentDir.getFileHandle(actualName, {
      create: false,
    });
    const file: File = await fileHandle.getFile();
    return {
      actualRelPath: [...parts, actualName].join("/"),
      file,
    };
  } catch {
    return null;
  }
}

export async function writeMirrorFileCaseInsensitive(
  rootHandle: any,
  relPath: string,
  bytes: Uint8Array,
): Promise<{ relPath: string }> {
  const parts = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) {
    throw new Error("유효하지 않은 파일 경로입니다.");
  }

  const targetDir =
    parts.length > 0
      ? await getMirrorSubDirCaseInsensitive(rootHandle, parts, true)
      : rootHandle;
  if (!targetDir) {
    throw new Error(`로컬 폴더 경로를 생성할 수 없습니다: ${parts.join("/")}`);
  }
  const actualName = await findCaseInsensitiveEntryName(targetDir, fileName);

  const fileHandle = await targetDir.getFileHandle(actualName, {
    create: true,
  });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();

  return { relPath: [...parts, actualName].join("/") };
}
