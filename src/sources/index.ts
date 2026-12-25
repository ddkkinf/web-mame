import { createBrowserDirRuntimeSource } from "./browser-dir-source";
import { createCustomZipRuntimeSource } from "./custom-zip-source";
import { createGoogleDriveRuntimeSource } from "./google-drive-source";
import { createLocalServerRuntimeSource } from "./local-server-source";
import type { ArcadeGameConfig, ArcadeRuntimeSource } from "./types";

export * from "./types";
export * from "./arcade-metadata";
export * from "./local-server-source";
export * from "./browser-dir-source";
export * from "./custom-zip-source";
export * from "./google-drive/auth";
export * from "./google-drive/local-mirror";
export * from "./google-drive-source";

export function resolveRuntimeSource(
  game: ArcadeGameConfig,
): ArcadeRuntimeSource {
  switch (game.sourceType) {
    case "local-server":
      return createLocalServerRuntimeSource(game);
    case "browser-dir":
      return createBrowserDirRuntimeSource(game);
    case "google-drive":
      return createGoogleDriveRuntimeSource(game);
    case "custom-zip":
    default:
      return createCustomZipRuntimeSource(game);
  }
}
