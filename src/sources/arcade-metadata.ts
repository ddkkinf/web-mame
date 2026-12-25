import {
  ARCADE_CORE_MAP,
  ArcadeCoreId,
  getDefaultArcadeSnapUrl,
  lookupKnownArcadeRom,
} from "../config/arcade-db";
import type { ArcadeGameConfig, GameSourceType } from "./types";

export const COVER_CANDIDATES = [
  "cover.png",
  "cover.jpg",
  "cover.jpeg",
  "cover.webp",
  "thumbnail.png",
] as const;

export interface CustomArcadeMeta {
  title?: string;
  originalTitle?: string;
  releaseYear?: number;
  developer?: string;
  genre?: string;
  description?: string;
  core?: ArcadeCoreId;
  requiredBios?: string[];
  vertical?: boolean;
  coverImage?: string;
  badge?: string;
  category?: string;
  parentRom?: string;
  order?: number;
}

export interface OrderedArcadeGameConfig extends ArcadeGameConfig {
  order?: number;
}

export function normalizeCoreId(raw: unknown, fallback: ArcadeCoreId): ArcadeCoreId {
  if (typeof raw === "string" && raw in ARCADE_CORE_MAP) {
    return raw as ArcadeCoreId;
  }
  return fallback;
}

export function isRomArchiveFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return lower.endsWith(".zip");
}

export function extractRomShortName(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  return base.replace(/\.zip$/i, "");
}

export interface BuildArcadeConfigParams {
  id: string;
  romName: string;
  customMeta?: CustomArcadeMeta;
  coverImage?: string;
  gameFile: string;
  sourceType: GameSourceType;
  defaultBadge: string;
  defaultDescription: string;
  localPath?: string;
  totalSize?: number;
}

export function buildArcadeGameConfig(
  params: BuildArcadeConfigParams,
): OrderedArcadeGameConfig {
  const {
    id,
    romName,
    customMeta = {},
    coverImage,
    gameFile,
    sourceType,
    defaultBadge,
    defaultDescription,
    localPath,
    totalSize,
  } = params;

  const romShortName = extractRomShortName(romName);
  const known = lookupKnownArcadeRom(romName);
  const fallbackCore: ArcadeCoreId = known?.defaultCore ?? "fbneo";
  const core = normalizeCoreId(customMeta.core, fallbackCore);

  return {
    id,
    romName,
    romShortName,
    title: customMeta.title || known?.title || romShortName.toUpperCase(),
    originalTitle: customMeta.originalTitle || known?.originalTitle,
    releaseYear: customMeta.releaseYear ?? known?.releaseYear,
    developer: customMeta.developer || known?.developer,
    genre: customMeta.genre || known?.genre || "아케이드",
    description:
      customMeta.description || known?.description || defaultDescription,
    core,
    requiredBios: customMeta.requiredBios ?? known?.requiredBios,
    vertical: customMeta.vertical ?? known?.vertical,
    coverImage:
      customMeta.coverImage || coverImage || getDefaultArcadeSnapUrl(romName),
    badge: customMeta.badge || defaultBadge,
    category: customMeta.category || known?.genre || "아케이드",
    sourceType,
    localPath,
    totalSize,
    gameFile,
    parentRom: customMeta.parentRom,
    order: customMeta.order,
  };
}

export function sortAndCleanOrderedArcadeGames(
  games: OrderedArcadeGameConfig[],
): ArcadeGameConfig[] {
  const sorted = [...games].sort((a, b) => {
    const orderA = a.order ?? Number.MAX_SAFE_INTEGER;
    const orderB = b.order ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    return a.title.localeCompare(b.title, "ko");
  });
  return sorted.map(({ order: _order, ...rest }) => rest);
}
