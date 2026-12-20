import type { ArcadeCoreId } from "../config/arcade-db";
import type { SaveStateSlotMeta } from "./types";

const SAVE_DB_NAME = "web-mame-saves";
const SAVE_STORE_NAME = "records";

interface SaveRecord {
  key: string;
  gameId: string;
  core: ArcadeCoreId;
  kind: "sram" | "state" | "thumb" | "cover";
  slot?: number;
  bytes: Uint8Array;
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openSaveDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = window.indexedDB.open(SAVE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SAVE_STORE_NAME)) {
        const store = db.createObjectStore(SAVE_STORE_NAME, { keyPath: "key" });
        store.createIndex("by_game_core", ["gameId", "core"], { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function makeKey(
  gameId: string,
  core: ArcadeCoreId,
  kind: SaveRecord["kind"],
  slot?: number,
): string {
  return slot !== undefined
    ? `${gameId}::${core}::${kind}::${slot}`
    : `${gameId}::${core}::${kind}`;
}

export async function idbPutSave(
  gameId: string,
  core: ArcadeCoreId,
  kind: SaveRecord["kind"],
  bytes: Uint8Array,
  slot?: number,
): Promise<void> {
  const db = await openSaveDb();
  const record: SaveRecord = {
    key: makeKey(gameId, core, kind, slot),
    gameId,
    core,
    kind,
    slot,
    bytes,
    updatedAt: Date.now(),
  };
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SAVE_STORE_NAME, "readwrite");
    tx.objectStore(SAVE_STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbGetSave(
  gameId: string,
  core: ArcadeCoreId,
  kind: SaveRecord["kind"],
  slot?: number,
): Promise<SaveRecord | null> {
  try {
    const db = await openSaveDb();
    return await new Promise<SaveRecord | null>((resolve) => {
      const tx = db.transaction(SAVE_STORE_NAME, "readonly");
      const req = tx
        .objectStore(SAVE_STORE_NAME)
        .get(makeKey(gameId, core, kind, slot));
      req.onsuccess = () => resolve((req.result as SaveRecord) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function idbListStateSlots(
  gameId: string,
  core: ArcadeCoreId,
): Promise<SaveStateSlotMeta[]> {
  try {
    const db = await openSaveDb();
    const records = await new Promise<SaveRecord[]>((resolve) => {
      const tx = db.transaction(SAVE_STORE_NAME, "readonly");
      const idx = tx.objectStore(SAVE_STORE_NAME).index("by_game_core");
      const req = idx.getAll(IDBKeyRange.only([gameId, core]));
      req.onsuccess = () => resolve((req.result as SaveRecord[]) || []);
      req.onerror = () => resolve([]);
    });

    const thumbs = new Map<number, Uint8Array>();
    for (const rec of records) {
      if (rec.kind === "thumb" && typeof rec.slot === "number") {
        thumbs.set(rec.slot, rec.bytes);
      }
    }

    const slots: SaveStateSlotMeta[] = [];
    for (const rec of records) {
      if (rec.kind === "state" && typeof rec.slot === "number") {
        const thumbBytes = thumbs.get(rec.slot);
        const thumbnailUrl = thumbBytes
          ? URL.createObjectURL(
              new Blob([thumbBytes as unknown as BlobPart], {
                type: "image/png",
              }),
            )
          : undefined;
        slots.push({
          slot: rec.slot,
          updatedAt: rec.updatedAt,
          size: rec.bytes.byteLength,
          thumbnailUrl,
        });
      }
    }
    slots.sort((a, b) => a.slot - b.slot);
    return slots;
  } catch {
    return [];
  }
}
