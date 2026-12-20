import type { ArcadeCoreId } from "../config/arcade-db";
import { buildArcadeGameConfig } from "./arcade-metadata";
import {
  idbGetSave,
  idbListStateSlots,
  idbPutSave,
} from "./idb-save-storage";
import type {
  ArcadeGameConfig,
  ArcadeRuntimeSource,
  LaunchArcadeSession,
  SaveStateSlotMeta,
} from "./types";

const customRomRegistry = new Map<string, { rom: File; bios: File[] }>();

export function createCustomZipLaunchSession(params: {
  romFile: File;
  biosFiles?: File[];
  title?: string;
  core?: ArcadeCoreId;
}): LaunchArcadeSession {
  const { romFile, biosFiles = [], title, core } = params;
  const id = `custom-${romFile.name.toLowerCase()}`;

  customRomRegistry.set(id, { rom: romFile, bios: biosFiles });

  const game = buildArcadeGameConfig({
    id,
    romName: romFile.name,
    customMeta: {
      ...(title ? { title } : {}),
      ...(core ? { core } : {}),
    },
    gameFile: `custom-zip://${id}`,
    sourceType: "custom-zip",
    defaultBadge: "직접 업로드",
    defaultDescription: `${romFile.name} 직접 실행 ROM`,
    totalSize: romFile.size,
  });

  return {
    game,
    source: createCustomZipRuntimeSource(game),
  };
}

export function createCustomZipRuntimeSource(
  game: ArcadeGameConfig,
): ArcadeRuntimeSource {
  return {
    storageLabel: "브라우저 저장소",
    canSaveCoverDirectly: false,

    async loadRomFile(): Promise<File> {
      const entry = customRomRegistry.get(game.id);
      if (!entry) {
        throw new Error("업로드된 ROM 파일을 찾을 수 없습니다.");
      }
      return entry.rom;
    },

    async loadBiosFiles(): Promise<File[]> {
      const entry = customRomRegistry.get(game.id);
      return entry?.bios ?? [];
    },

    async loadSram(core: ArcadeCoreId): Promise<Blob | null> {
      const rec = await idbGetSave(game.id, core, "sram");
      return rec
        ? new Blob([rec.bytes as unknown as BlobPart], {
            type: "application/octet-stream",
          })
        : null;
    },

    async saveSram(core: ArcadeCoreId, data: Blob): Promise<void> {
      const bytes = new Uint8Array(await data.arrayBuffer());
      await idbPutSave(game.id, core, "sram", bytes);
    },

    async loadSaveState(
      core: ArcadeCoreId,
      slot: number,
    ): Promise<Blob | null> {
      const rec = await idbGetSave(game.id, core, "state", slot);
      return rec
        ? new Blob([rec.bytes as unknown as BlobPart], {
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
      if (thumbnail) {
        const thumbBytes = new Uint8Array(await thumbnail.arrayBuffer());
        await idbPutSave(game.id, core, "thumb", thumbBytes, slot);
      }
    },

    async listSaveStateSlots(core: ArcadeCoreId): Promise<SaveStateSlotMeta[]> {
      return idbListStateSlots(game.id, core);
    },

    async saveCoverImage(): Promise<void> {
      throw new Error("직접 업로드 모드에서는 커버를 파일로 다운로드하세요.");
    },
  };
}
