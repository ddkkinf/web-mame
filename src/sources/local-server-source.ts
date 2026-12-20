import type { ArcadeCoreId } from "../config/arcade-db";
import {
  CustomArcadeMeta,
  OrderedArcadeGameConfig,
  buildArcadeGameConfig,
  sortAndCleanOrderedArcadeGames,
} from "./arcade-metadata";
import type {
  ArcadeCatalogResult,
  ArcadeGameConfig,
  ArcadeRuntimeSource,
  BiosFileInfo,
  LoadProgress,
  SaveStateSlotMeta,
} from "./types";

interface LocalServerRomPayload {
  id: string;
  romName: string;
  romShortName: string;
  meta?: CustomArcadeMeta;
  coverImage?: string;
  gameFile: string;
  localPath: string;
  totalSize: number;
}

interface LocalServerResponse {
  gamesDir: string;
  displayDir: string;
  games: LocalServerRomPayload[];
  biosFiles: BiosFileInfo[];
}

let cachedLocalBiosFiles: BiosFileInfo[] = [];

export async function fetchLocalServerGames(): Promise<ArcadeCatalogResult> {
  const res = await fetch("/api/local-mame", { cache: "no-store" });
  const contentType = res.headers.get("content-type") || "";
  if (!res.ok || !contentType.includes("application/json")) {
    return {
      sourceType: "local-server",
      displayDir: "로컬 폴더 미연결 (GitHub Pages 정적 모드)",
      games: [],
      biosFiles: [],
      isStaticHost: true,
    };
  }

  const data = (await res.json()) as LocalServerResponse;
  cachedLocalBiosFiles = data.biosFiles || [];

  const ordered: OrderedArcadeGameConfig[] = (data.games || []).map((item) =>
    buildArcadeGameConfig({
      id: item.id,
      romName: item.romName,
      customMeta: item.meta,
      coverImage: item.coverImage,
      gameFile: item.gameFile,
      sourceType: "local-server",
      defaultBadge: "로컬 폴더",
      defaultDescription: `${item.localPath} 로컬 아케이드 ROM`,
      localPath: item.localPath,
      totalSize: item.totalSize,
    }),
  );

  return {
    sourceType: "local-server",
    displayDir: data.displayDir || "~/games/mame",
    games: sortAndCleanOrderedArcadeGames(ordered),
    biosFiles: cachedLocalBiosFiles,
    isStaticHost: false,
  };
}

export function createLocalServerRuntimeSource(
  game: ArcadeGameConfig,
): ArcadeRuntimeSource {
  const encodedId = encodeURIComponent(game.id);

  return {
    storageLabel: "로컬 폴더",
    canSaveCoverDirectly: true,

    async loadRomFile(onProgress?: (p: LoadProgress) => void): Promise<File> {
      onProgress?.({
        phase: "downloading-rom",
        message: `${game.romName} 불러오는 중...`,
      });
      const res = await fetch(game.gameFile, { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`ROM 파일을 불러올 수 없습니다 (${res.status})`);
      }
      const blob = await res.blob();
      return new File([blob], game.romName, { type: "application/zip" });
    },

    async loadBiosFiles(
      onProgress?: (p: LoadProgress) => void,
    ): Promise<File[]> {
      if (cachedLocalBiosFiles.length === 0) return [];
      onProgress?.({
        phase: "downloading-bios",
        message: `BIOS 파일 ${cachedLocalBiosFiles.length}개 마운트 중...`,
      });
      const loaded: File[] = [];
      for (const bios of cachedLocalBiosFiles) {
        try {
          const res = await fetch(
            `/api/local-mame/bios/${encodeURIComponent(bios.name)}`,
            { cache: "no-store" },
          );
          if (res.ok) {
            const blob = await res.blob();
            loaded.push(
              new File([blob], bios.name, { type: "application/octet-stream" }),
            );
          }
        } catch {
          // Skip unreadable BIOS
        }
      }
      return loaded;
    },

    async loadSram(core: ArcadeCoreId): Promise<Blob | null> {
      try {
        const res = await fetch(
          `/api/local-mame/${encodedId}/save-file?core=${encodeURIComponent(core)}&name=game.srm`,
          { cache: "no-store" },
        );
        if (!res.ok) return null;
        return await res.blob();
      } catch {
        return null;
      }
    },

    async saveSram(core: ArcadeCoreId, data: Blob): Promise<void> {
      const res = await fetch(
        `/api/local-mame/${encodedId}/save-file?core=${encodeURIComponent(core)}&name=game.srm`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: await data.arrayBuffer(),
        },
      );
      if (!res.ok) {
        throw new Error(`SRAM 저장 실패 (${res.status})`);
      }
    },

    async loadSaveState(
      core: ArcadeCoreId,
      slot: number,
    ): Promise<Blob | null> {
      try {
        const res = await fetch(
          `/api/local-mame/${encodedId}/save-file?core=${encodeURIComponent(core)}&name=slot${slot}.state`,
          { cache: "no-store" },
        );
        if (!res.ok) return null;
        return await res.blob();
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
      const res = await fetch(
        `/api/local-mame/${encodedId}/save-file?core=${encodeURIComponent(core)}&name=slot${slot}.state`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: await state.arrayBuffer(),
        },
      );
      if (!res.ok) {
        throw new Error(`슬롯 ${slot} 상태 저장 실패 (${res.status})`);
      }
      if (thumbnail) {
        await fetch(
          `/api/local-mame/${encodedId}/save-file?core=${encodeURIComponent(core)}&name=slot${slot}.png`,
          {
            method: "PUT",
            headers: { "Content-Type": "image/png" },
            body: await thumbnail.arrayBuffer(),
          },
        ).catch(() => undefined);
      }
    },

    async listSaveStateSlots(core: ArcadeCoreId): Promise<SaveStateSlotMeta[]> {
      try {
        const res = await fetch(
          `/api/local-mame/${encodedId}/saves?core=${encodeURIComponent(core)}`,
          { cache: "no-store" },
        );
        if (!res.ok) return [];
        const data = (await res.json()) as {
          slots?: Array<{
            slot: number;
            updatedAt: number;
            size: number;
            hasThumb: boolean;
          }>;
        };
        return (data.slots || []).map((s) => ({
          slot: s.slot,
          updatedAt: s.updatedAt,
          size: s.size,
          thumbnailUrl: s.hasThumb
            ? `/api/local-mame/${encodedId}/save-file?core=${encodeURIComponent(core)}&name=slot${s.slot}.png&t=${Math.floor(s.updatedAt)}`
            : undefined,
        }));
      } catch {
        return [];
      }
    },

    async saveCoverImage(bytes: Uint8Array): Promise<void> {
      const res = await fetch(`/api/local-mame/${encodedId}/cover`, {
        method: "PUT",
        headers: { "Content-Type": "image/png" },
        body: bytes as unknown as BodyInit,
      });
      if (!res.ok) {
        throw new Error(`커버 저장 실패 (${res.status})`);
      }
    },
  };
}
