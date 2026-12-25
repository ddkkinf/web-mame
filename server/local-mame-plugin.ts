import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const KNOWN_BIOS_FILES = new Set<string>([
  "neogeo.zip",
  "qsound.zip",
  "qsound_hle.zip",
  "pgm.zip",
  "skns.zip",
  "decocass.zip",
  "isgsm.zip",
  "midssio.zip",
  "namcoc69.zip",
  "namcoc70.zip",
  "namcoc75.zip",
  "namco50.zip",
  "namco51.zip",
  "namco52.zip",
  "namco53.zip",
  "namco54.zip",
  "nmk004.zip",
  "ym2608.zip",
  "bubsys.zip",
  "cchip.zip",
  "coleco.zip",
  "cpzn1.zip",
  "cpzn2.zip",
  "crysbios.zip",
  "galgbios.zip",
  "hng64.zip",
  "konamigx.zip",
  "megaplay.zip",
  "megatech.zip",
  "nss.zip",
  "playch10.zip",
  "psarc95.zip",
  "snes.zip",
  "stvbios.zip",
  "sys246.zip",
  "taitofx1.zip",
  "taitogn.zip",
  "tps.zip",
  "vsbios.zip",
  "zn1.zip",
  "zn2.zip",
  "hiscore.dat",
]);

const COVER_EXTS: Array<{ ext: string; mime: string }> = [
  { ext: ".png", mime: "image/png" },
  { ext: ".jpg", mime: "image/jpeg" },
  { ext: ".jpeg", mime: "image/jpeg" },
  { ext: ".webp", mime: "image/webp" },
];

const RESERVED_DIRS = new Set(["bios", "covers", "saves", "states", "artwork"]);

interface ScannedRomItem {
  id: string;
  romName: string;
  romShortName: string;
  romAbsPath: string;
  folderAbsPath?: string;
  isFolderBased: boolean;
  meta: Record<string, unknown>;
  cover?: { absPath: string; mime: string; mtimeMs: number };
  totalSize: number;
  localPath: string;
}

interface ScannedBiosItem {
  name: string;
  absPath: string;
  size: number;
}

function formatDisplayPath(absPath: string): string {
  const home = os.homedir();
  if (absPath === home) return "~";
  if (absPath.startsWith(home + path.sep)) {
    return "~/" + absPath.slice(home.length + 1);
  }
  return absPath;
}

function readJsonIfExists(filePath: string): Record<string, unknown> {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, unknown>;
      }
    }
  } catch {
    // Ignore malformed metadata JSON
  }
  return {};
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
}

function findCoverInFolder(
  folderPath: string,
): { absPath: string; mime: string; mtimeMs: number } | undefined {
  for (const base of ["cover", "thumbnail"]) {
    for (const { ext, mime } of COVER_EXTS) {
      const candidate = path.join(folderPath, `${base}${ext}`);
      if (fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          return { absPath: candidate, mime, mtimeMs: stat.mtimeMs };
        }
      }
    }
  }
  return undefined;
}

function findCoverForRomShortName(
  gamesDir: string,
  shortName: string,
): { absPath: string; mime: string; mtimeMs: number } | undefined {
  const searchDirs = [path.join(gamesDir, "covers"), gamesDir];
  for (const dir of searchDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const { ext, mime } of COVER_EXTS) {
      const candidate = path.join(dir, `${shortName}${ext}`);
      if (fs.existsSync(candidate)) {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          return { absPath: candidate, mime, mtimeMs: stat.mtimeMs };
        }
      }
    }
  }
  return undefined;
}

function sanitizeSafeSegment(val: string): string | null {
  if (!val || val.includes("/") || val.includes("\\") || val === "." || val === ".." || val.startsWith(".")) {
    return null;
  }
  return val;
}

export function localMamePlugin(customGamesDir?: string): Plugin {
  const gamesDir = path.resolve(
    customGamesDir ||
      process.env.GAMES_DIR ||
      path.join(os.homedir(), "games", "mame"),
  );

  const ensureGamesDir = () => {
    if (!fs.existsSync(gamesDir)) {
      fs.mkdirSync(gamesDir, { recursive: true });
    }
  };

  function scanLibrary(): {
    roms: Map<string, ScannedRomItem>;
    bios: Map<string, ScannedBiosItem>;
  } {
    ensureGamesDir();
    const roms = new Map<string, ScannedRomItem>();
    const bios = new Map<string, ScannedBiosItem>();

    const registerBios = (name: string, absPath: string) => {
      const key = name.toLowerCase();
      if (!bios.has(key)) {
        const stat = fs.statSync(absPath);
        bios.set(key, { name, absPath, size: stat.size });
      }
    };

    // 1. Scan optional dedicated bios/ directory
    const biosDir = path.join(gamesDir, "bios");
    if (fs.existsSync(biosDir) && fs.statSync(biosDir).isDirectory()) {
      for (const entry of fs.readdirSync(biosDir, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || !entry.isFile()) continue;
        if (
          entry.name.toLowerCase().endsWith(".zip") ||
          entry.name.toLowerCase() === "hiscore.dat"
        ) {
          registerBios(entry.name, path.join(biosDir, entry.name));
        }
      }
    }

    // 2. Scan root directory entries
    const entries = fs.readdirSync(gamesDir, { withFileTypes: true });
    for (const dirent of entries) {
      if (dirent.name.startsWith(".")) continue;
      const fullPath = path.join(gamesDir, dirent.name);

      if (dirent.isFile()) {
        const lower = dirent.name.toLowerCase();
        if (KNOWN_BIOS_FILES.has(lower)) {
          registerBios(dirent.name, fullPath);
          continue;
        }
        if (lower.endsWith(".zip")) {
          const shortName = dirent.name.slice(0, -4);
          const stat = fs.statSync(fullPath);
          const meta = readJsonIfExists(
            path.join(gamesDir, `${shortName}.json`),
          );
          const cover = findCoverForRomShortName(gamesDir, shortName);
          roms.set(shortName, {
            id: shortName,
            romName: dirent.name,
            romShortName: shortName,
            romAbsPath: fullPath,
            isFolderBased: false,
            meta,
            cover,
            totalSize: stat.size,
            localPath: formatDisplayPath(fullPath),
          });
        }
      } else if (dirent.isDirectory()) {
        if (RESERVED_DIRS.has(dirent.name.toLowerCase())) continue;

        const subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
        const zipFiles: fs.Dirent[] = [];
        for (const sub of subEntries) {
          if (sub.name.startsWith(".") || !sub.isFile()) continue;
          const subLower = sub.name.toLowerCase();
          if (KNOWN_BIOS_FILES.has(subLower)) {
            registerBios(sub.name, path.join(fullPath, sub.name));
          } else if (subLower.endsWith(".zip")) {
            zipFiles.push(sub);
          }
        }

        if (zipFiles.length === 1) {
          // Single-game subfolder (like web-dosbox: ~/games/mame/mslug/mslug.zip)
          const romFile = zipFiles[0];
          const romAbsPath = path.join(fullPath, romFile.name);
          const shortName = romFile.name.slice(0, -4);
          const stat = fs.statSync(romAbsPath);
          const meta = readJsonIfExists(path.join(fullPath, "game.json"));
          const cover =
            findCoverInFolder(fullPath) ||
            findCoverForRomShortName(gamesDir, shortName);
          const id = dirent.name;
          roms.set(id, {
            id,
            romName: romFile.name,
            romShortName: shortName,
            romAbsPath,
            folderAbsPath: fullPath,
            isFolderBased: true,
            meta,
            cover,
            totalSize: stat.size,
            localPath: formatDisplayPath(fullPath),
          });
        } else if (zipFiles.length > 1) {
          // Category subfolder containing multiple ROM zips (e.g. ~/games/mame/neogeo/*.zip)
          for (const romFile of zipFiles) {
            const romAbsPath = path.join(fullPath, romFile.name);
            const shortName = romFile.name.slice(0, -4);
            const stat = fs.statSync(romAbsPath);
            const meta = readJsonIfExists(
              path.join(fullPath, `${shortName}.json`),
            );
            const cover =
              findCoverForRomShortName(fullPath, shortName) ||
              findCoverForRomShortName(gamesDir, shortName);
            const id = `${dirent.name}/${shortName}`;
            roms.set(id, {
              id,
              romName: romFile.name,
              romShortName: shortName,
              romAbsPath,
              folderAbsPath: fullPath,
              isFolderBased: false,
              meta: { category: dirent.name, ...meta },
              cover,
              totalSize: stat.size,
              localPath: formatDisplayPath(romAbsPath),
            });
          }
        }
      }
    }

    return { roms, bios };
  }

  function getSavesDir(rom: ScannedRomItem, core: string): string {
    const safeCore = sanitizeSafeSegment(core) || "fbneo";
    const safeRom = sanitizeSafeSegment(rom.romShortName) || "rom";
    return path.join(gamesDir, ".saves", safeRom, safeCore);
  }

  function isIgnoredEntryName(name: string, isDir: boolean): boolean {
    if (!name || name === "." || name === "..") return true;
    const lower = name.toLowerCase();
    if (lower === ".ds_store" || lower.startsWith("._") || lower.includes(".tmp.")) {
      return true;
    }
    if (name.startsWith(".")) {
      return !(isDir && lower === ".saves");
    }
    return false;
  }

  function collectSyncFilesRecursive(
    dirAbsPath: string,
    relPrefix = "",
  ): Array<{ relPath: string; size: number; mtimeMs: number }> {
    const out: Array<{ relPath: string; size: number; mtimeMs: number }> = [];
    if (!fs.existsSync(dirAbsPath)) return out;
    const entries = fs.readdirSync(dirAbsPath, { withFileTypes: true });
    for (const entry of entries) {
      if (isIgnoredEntryName(entry.name, entry.isDirectory())) continue;
      const fullPath = path.join(dirAbsPath, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        out.push(...collectSyncFilesRecursive(fullPath, relPath));
      } else if (entry.isFile()) {
        const stat = fs.statSync(fullPath);
        out.push({ relPath, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
    return out;
  }

  function resolveSafeSyncRelPath(relPath: string): string | null {
    const cleaned = relPath.replace(/^\/+/, "");
    if (!cleaned) return null;
    const parts = cleaned.split("/");
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || part === "." || part === ".." || part.includes("\\")) {
        return null;
      }
      if (part.startsWith(".") && !(i === 0 && part.toLowerCase() === ".saves")) {
        return null;
      }
    }
    const abs = path.resolve(gamesDir, ...parts);
    if (abs !== gamesDir && !abs.startsWith(gamesDir + path.sep)) {
      return null;
    }
    return abs;
  }

  async function handleMiddleware(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) {
    if (!req.url || !req.url.startsWith("/api/local-mame")) {
      next();
      return;
    }

    try {
      const parsedUrl = new URL(req.url, "http://localhost");
      const subPath = parsedUrl.pathname.slice("/api/local-mame".length);

      // GET /api/local-mame
      if ((subPath === "" || subPath === "/") && req.method === "GET") {
        const { roms, bios } = scanLibrary();
        const games = Array.from(roms.values()).map((item) => {
          const encodedId = encodeURIComponent(item.id);
          return {
            id: item.id,
            romName: item.romName,
            romShortName: item.romShortName,
            meta: item.meta,
            coverImage: item.cover
              ? `/api/local-mame/${encodedId}/cover?t=${Math.floor(item.cover.mtimeMs)}`
              : undefined,
            gameFile: `/api/local-mame/${encodedId}/rom.zip`,
            localPath: item.localPath,
            totalSize: item.totalSize,
          };
        });
        const biosFiles = Array.from(bios.values()).map((b) => ({
          name: b.name,
          size: b.size,
        }));
        sendJson(res, 200, {
          gamesDir,
          displayDir: formatDisplayPath(gamesDir),
          games,
          biosFiles,
        });
        return;
      }

      // GET /api/local-mame/sync-tree
      if (subPath === "/sync-tree" && req.method === "GET") {
        ensureGamesDir();
        const files = collectSyncFilesRecursive(gamesDir);
        sendJson(res, 200, {
          displayDir: formatDisplayPath(gamesDir),
          folderName: path.basename(gamesDir),
          files,
        });
        return;
      }

      // GET /api/local-mame/sync-raw?path=...
      if (subPath === "/sync-raw" && req.method === "GET") {
        const rel = parsedUrl.searchParams.get("path") || "";
        const abs = resolveSafeSyncRelPath(rel);
        if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          sendJson(res, 404, { error: "File not found" });
          return;
        }
        const stat = fs.statSync(abs);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", stat.size);
        res.setHeader("Cache-Control", "no-store");
        fs.createReadStream(abs).pipe(res);
        return;
      }

      // GET /api/local-mame/bios/:name
      const biosMatch = subPath.match(/^\/bios\/([^/]+)$/);
      if (biosMatch && req.method === "GET") {
        const requested = decodeURIComponent(biosMatch[1]).toLowerCase();
        const { bios } = scanLibrary();
        const entry = bios.get(requested);
        if (!entry || !fs.existsSync(entry.absPath)) {
          sendJson(res, 404, { error: "BIOS not found" });
          return;
        }
        const stat = fs.statSync(entry.absPath);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("Content-Length", stat.size);
        res.setHeader("Cache-Control", "no-store");
        fs.createReadStream(entry.absPath).pipe(res);
        return;
      }

      // Match /api/local-mame/:id/:action
      const match = subPath.match(/^\/([^/]+)\/(.+)$/);
      if (!match) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }

      const entryId = decodeURIComponent(match[1]);
      const action = match[2];
      const { roms } = scanLibrary();
      const rom = roms.get(entryId);
      if (!rom) {
        sendJson(res, 404, { error: "ROM not found" });
        return;
      }

      // GET /api/local-mame/:id/rom.zip
      if (action === "rom.zip" && req.method === "GET") {
        const stat = fs.statSync(rom.romAbsPath);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Length", stat.size);
        res.setHeader("Cache-Control", "no-store");
        fs.createReadStream(rom.romAbsPath).pipe(res);
        return;
      }

      // GET /api/local-mame/:id/cover
      if (action === "cover" && req.method === "GET") {
        if (!rom.cover || !fs.existsSync(rom.cover.absPath)) {
          sendJson(res, 404, { error: "Cover not found" });
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Type", rom.cover.mime);
        res.setHeader("Cache-Control", "public, max-age=3600");
        fs.createReadStream(rom.cover.absPath).pipe(res);
        return;
      }

      // PUT /api/local-mame/:id/cover
      if (action === "cover" && req.method === "PUT") {
        const body = await readRequestBody(req);
        let destPath: string;
        if (rom.isFolderBased && rom.folderAbsPath) {
          destPath = path.join(rom.folderAbsPath, "cover.png");
        } else {
          const coversDir = path.join(gamesDir, "covers");
          fs.mkdirSync(coversDir, { recursive: true });
          destPath = path.join(coversDir, `${rom.romShortName}.png`);
        }
        const tmpFile = `${destPath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpFile, body);
        fs.renameSync(tmpFile, destPath);
        sendJson(res, 200, {
          ok: true,
          savedPath: formatDisplayPath(destPath),
        });
        return;
      }

      // GET /api/local-mame/:id/saves?core=fbneo
      if (action === "saves" && req.method === "GET") {
        const core = parsedUrl.searchParams.get("core") || "fbneo";
        const savesDir = getSavesDir(rom, core);
        const slots: Array<{
          slot: number;
          updatedAt: number;
          size: number;
          hasThumb: boolean;
        }> = [];
        if (fs.existsSync(savesDir)) {
          for (const slot of [1, 2, 3]) {
            const statePath = path.join(savesDir, `slot${slot}.state`);
            if (fs.existsSync(statePath)) {
              const stat = fs.statSync(statePath);
              const thumbPath = path.join(savesDir, `slot${slot}.png`);
              slots.push({
                slot,
                updatedAt: stat.mtimeMs,
                size: stat.size,
                hasThumb: fs.existsSync(thumbPath),
              });
            }
          }
        }
        sendJson(res, 200, { slots });
        return;
      }

      // GET /api/local-mame/:id/save-file?core=fbneo&name=slot1.state
      if (action === "save-file" && req.method === "GET") {
        const core = parsedUrl.searchParams.get("core") || "fbneo";
        const fileName = sanitizeSafeSegment(
          parsedUrl.searchParams.get("name") || "",
        );
        if (!fileName) {
          sendJson(res, 400, { error: "Invalid save file name" });
          return;
        }
        const savesDir = getSavesDir(rom, core);
        const filePath = path.join(savesDir, fileName);
        if (!fs.existsSync(filePath)) {
          sendJson(res, 404, { error: "Save file not found" });
          return;
        }
        const stat = fs.statSync(filePath);
        res.statusCode = 200;
        res.setHeader(
          "Content-Type",
          fileName.endsWith(".png") ? "image/png" : "application/octet-stream",
        );
        res.setHeader("Content-Length", stat.size);
        res.setHeader("Cache-Control", "no-store");
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      // PUT /api/local-mame/:id/save-file?core=fbneo&name=slot1.state
      if (action === "save-file" && req.method === "PUT") {
        const core = parsedUrl.searchParams.get("core") || "fbneo";
        const fileName = sanitizeSafeSegment(
          parsedUrl.searchParams.get("name") || "",
        );
        if (!fileName) {
          sendJson(res, 400, { error: "Invalid save file name" });
          return;
        }
        const body = await readRequestBody(req);
        const savesDir = getSavesDir(rom, core);
        fs.mkdirSync(savesDir, { recursive: true });
        const filePath = path.join(savesDir, fileName);
        const tmpFile = `${filePath}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpFile, body);
        fs.renameSync(tmpFile, filePath);
        sendJson(res, 200, { ok: true, bytes: body.byteLength });
        return;
      }

      sendJson(res, 404, { error: "Unknown endpoint" });
    } catch (err) {
      console.error("[local-mame-plugin]", err);
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : "Internal server error",
      });
    }
  }

  return {
    name: "vite-plugin-local-mame",
    configureServer(server) {
      ensureGamesDir();
      server.middlewares.use(handleMiddleware);
    },
    configurePreviewServer(server) {
      ensureGamesDir();
      server.middlewares.use(handleMiddleware);
    },
  };
}
