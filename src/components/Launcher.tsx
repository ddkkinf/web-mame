/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  enterFullscreenAndLock,
  isMobileViewport,
} from "../utils/screen-orientation";
import {
  ARCADE_CORES,
  ARCADE_CORE_MAP,
  ArcadeCoreId,
  isKnownBiosFile,
  lookupKnownArcadeRom,
} from "../config/arcade-db";
import {
  ArcadeGameConfig,
  BiosFileInfo,
  DriveUploadProgress,
  GOOGLE_DRIVE_ROOT_FOLDER_NAME,
  GoogleUserProfile,
  LaunchArcadeSession,
  clearAllDriveCache,
  clearCachedBrowserSession,
  clearCachedGoogleDriveSession,
  clearPersistedDriveMirrorHandle,
  clearPersistedRootDirHandle,
  connectGoogleDriveAccount,
  createCustomZipLaunchSession,
  deduplicateGoogleDriveFiles,
  deleteGoogleDriveGame,
  disconnectGoogleDriveAccount,
  ensureMirrorHandleReadable,
  ensureMirrorHandleWritable,
  fetchLocalServerGames,
  getActiveDriveMirrorHandle,
  getBuiltInGoogleClientId,
  getCachedBrowserSession,
  getCachedGoogleDriveSession,
  getConfiguredGoogleClientId,
  getGoogleAuthSession,
  getGoogleUserProfile,
  getLastSignedInGoogleUser,
  hasFileSystemAccessApi,
  loadGoogleIdentityServices,
  loadPersistedDriveMirrorHandle,
  loadPersistedGoogleDriveCatalog,
  loadPersistedRootDirHandle,
  resolveRuntimeSource,
  savePersistedDriveMirrorHandle,
  scanDirectoryHandleForGames,
  scanFileListForGames,
  scanGoogleDriveGames,
  setActiveDriveMirrorHandle,
  setCustomGoogleClientId,
  trySilentGoogleReconnect,
  uploadDirectoryHandleToGoogleDrive,
  uploadFileListToGoogleDrive,
  uploadFilesToGoogleDrive,
  uploadLocalServerToGoogleDrive,
} from "../sources";

type StorageMode = "local" | "google-drive";

const STORAGE_MODE_KEY = "web-mame-storage-mode";
const CORE_OVERRIDES_KEY = "web-mame-core-overrides";
const DRIVE_CACHE_FRESH_MS = 5 * 60 * 1000; // 5 minutes: skip auto-scan on load when cache is fresh

function loadJsonRecord(key: string): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function saveJsonRecord(key: string, record: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Ignore
  }
}

function resolveInitialStorageMode(): StorageMode {
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(STORAGE_MODE_KEY);
      if (saved === "local" || saved === "google-drive") {
        return saved;
      }
    } catch {
      // Ignore
    }
  }
  return "local";
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface LauncherProps {
  onSelectGame: (session: LaunchArcadeSession) => void;
}

export function Launcher({ onSelectGame }: LauncherProps) {
  const initialLocalSession = getCachedBrowserSession();
  const initialDriveSession = getCachedGoogleDriveSession();
  const initialMode = resolveInitialStorageMode();

  const [storageMode, setStorageMode] = useState<StorageMode>(initialMode);
  const [games, setGames] = useState<ArcadeGameConfig[]>(
    initialMode === "google-drive"
      ? (initialDriveSession?.games ?? [])
      : (initialLocalSession?.games ?? []),
  );
  const [biosFiles, setBiosFiles] = useState<BiosFileInfo[]>(
    initialMode === "google-drive"
      ? (initialDriveSession?.biosFiles ?? [])
      : (initialLocalSession?.biosFiles ?? []),
  );
  const [displayDir, setDisplayDir] = useState<string>(
    initialMode === "google-drive"
      ? (initialDriveSession?.displayDir ??
          `Google Drive/${GOOGLE_DRIVE_ROOT_FOLDER_NAME}`)
      : initialLocalSession
        ? `로컬 폴더: ${initialLocalSession.displayDir}`
        : "~/games/mame",
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    initialMode === "google-drive" ? false : !initialLocalSession,
  );
  const [isBackgroundSyncing, setIsBackgroundSyncing] =
    useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isStaticHost, setIsStaticHost] = useState<boolean>(false);
  const [hasLocalServer, setHasLocalServer] = useState<boolean>(false);

  const [coreOverrides, setCoreOverrides] = useState<Record<string, string>>(
    () => loadJsonRecord(CORE_OVERRIDES_KEY),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedGenre, setSelectedGenre] = useState<string>("all");

  // Local folder handle state
  const [activeRootHandle, setActiveRootHandle] = useState<any | null>(
    initialLocalSession?.rootHandle ?? null,
  );
  const [pendingReconnectHandle, setPendingReconnectHandle] = useState<
    any | null
  >(null);

  // Google Drive local mirror handle state
  const [activeMirrorHandle, setActiveMirrorHandle] = useState<any | null>(
    () => getActiveDriveMirrorHandle(),
  );
  const [pendingMirrorReconnectHandle, setPendingMirrorReconnectHandle] =
    useState<any | null>(null);

  // Google Drive state
  const [googleUser, setGoogleUser] = useState<GoogleUserProfile | null>(
    () => getGoogleUserProfile() ?? initialDriveSession?.user ?? null,
  );
  const [isDriveConnected, setIsDriveConnected] = useState<boolean>(() =>
    Boolean(
      getGoogleAuthSession() ||
        initialDriveSession ||
        getLastSignedInGoogleUser(),
    ),
  );
  const [clientIdInput, setClientIdInput] = useState<string>(() =>
    getConfiguredGoogleClientId(),
  );
  const [driveUploadProgress, setDriveUploadProgress] =
    useState<DriveUploadProgress | null>(null);
  const [isDriveUploading, setIsDriveUploading] = useState<boolean>(false);
  const isDriveUploadingRef = useRef<boolean>(false);

  // Modals & Drag-and-Drop
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [showDriveConfigModal, setShowDriveConfigModal] = useState(false);
  const [customRomFile, setCustomRomFile] = useState<File | null>(null);
  const [customBiosFiles, setCustomBiosFiles] = useState<File[]>([]);
  const [customCore, setCustomCore] = useState<ArcadeCoreId>("fbneo");
  const [customTitle, setCustomTitle] = useState("");
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const dirInputRef = useRef<HTMLInputElement>(null);
  const driveUploadInputRef = useRef<HTMLInputElement>(null);
  const driveFolderUploadInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const biosNameSet = useMemo(
    () => new Set(biosFiles.map((b) => b.name.toLowerCase())),
    [biosFiles],
  );

  const scanHandleAndApply = useCallback(async (handle: any) => {
    setIsLoading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const scanned = await scanDirectoryHandleForGames(handle);
      if (!mountedRef.current) return;
      setActiveRootHandle(handle);
      setPendingReconnectHandle(null);
      setGames(scanned.games);
      setBiosFiles(scanned.biosFiles);
      setDisplayDir(`로컬 폴더: ${scanned.displayDir}`);
      if (scanned.games.length === 0) {
        setLoadError(
          `선택한 '${handle.name}' 폴더 안에서 아케이드 ROM(.zip)을 찾지 못했습니다.`,
        );
      }
    } catch (err: any) {
      if (err?.name === "NotFoundError") {
        await clearPersistedRootDirHandle();
      }
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 폴더를 스캔하는 중 오류가 발생했습니다.",
      );
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  }, []);

  const loadGoogleDriveGames = useCallback(
    async (options?: { background?: boolean }) => {
      const background = Boolean(options?.background);
      if (background) {
        setIsBackgroundSyncing(true);
      } else {
        setIsLoading(true);
        setStatusMessage(null);
      }
      setLoadError(null);
      try {
        const scanned = await scanGoogleDriveGames();
        if (!mountedRef.current) return;
        setGames(scanned.games);
        setBiosFiles(scanned.biosFiles);
        setDisplayDir(scanned.displayDir);
        setGoogleUser(scanned.user);
        setIsDriveConnected(true);
        if (scanned.deduplicatedCount && scanned.deduplicatedCount > 0) {
          setStatusMessage(
            `Google Drive 중복 파일 ${scanned.deduplicatedCount}개를 휴지통으로 자동 정리했습니다.`,
          );
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (!background) {
          setLoadError(
            err instanceof Error
              ? err.message
              : "Google Drive 폴더를 스캔하는 중 오류가 발생했습니다.",
          );
        }
      } finally {
        if (mountedRef.current) {
          if (background) {
            setIsBackgroundSyncing(false);
          } else {
            setIsLoading(false);
          }
        }
      }
    },
    [],
  );

  const loadLocalGames = useCallback(async () => {
    if (activeRootHandle) {
      await scanHandleAndApply(activeRootHandle);
      return;
    }
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await fetchLocalServerGames();
      if (!mountedRef.current) return;
      setGames(data.games);
      setBiosFiles(data.biosFiles);
      setDisplayDir(data.displayDir);
      setIsStaticHost(Boolean(data.isStaticHost));
      setHasLocalServer(!data.isStaticHost);
    } catch (err) {
      if (!mountedRef.current) return;
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 게임 목록을 불러오지 못했습니다.",
      );
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  }, [activeRootHandle, scanHandleAndApply]);

  // Initial load on storageMode change
  useEffect(() => {
    let active = true;

    if (storageMode === "local") {
      if (initialLocalSession) {
        setGames(initialLocalSession.games);
        setBiosFiles(initialLocalSession.biosFiles);
        setDisplayDir(`로컬 폴더: ${initialLocalSession.displayDir}`);
        setIsLoading(false);
        return;
      }

      loadPersistedRootDirHandle().then(async (savedHandle) => {
        if (!active) return;
        if (savedHandle && typeof savedHandle.queryPermission === "function") {
          try {
            const perm = await savedHandle.queryPermission({ mode: "read" });
            if (perm === "granted") {
              await scanHandleAndApply(savedHandle);
              return;
            }
            setPendingReconnectHandle(savedHandle);
          } catch {
            // ignore
          }
        }
        await loadLocalGames();
      });
    } else {
      loadGoogleIdentityServices().catch(() => undefined);

      // Probe whether local dev server (/api/local-mame) is available for 1-click upload
      fetch("/api/local-mame", { cache: "no-store" })
        .then((res) => {
          const ct = res.headers.get("content-type") || "";
          const available = res.ok && ct.includes("application/json");
          if (active) {
            setHasLocalServer(available);
            setIsStaticHost(!available);
          }
        })
        .catch(() => {
          if (active) {
            setHasLocalServer(false);
            setIsStaticHost(true);
          }
        });

      // Restore persisted local mirror handle (or reuse local mode's active folder handle)
      loadPersistedDriveMirrorHandle().then(async (savedMirror) => {
        if (!active) return;
        const candidate = savedMirror ?? activeRootHandle;
        if (!candidate) return;
        const canWrite = await ensureMirrorHandleWritable(candidate, false);
        const canRead =
          canWrite || (await ensureMirrorHandleReadable(candidate, false));
        if (!active) return;
        if (canRead) {
          setActiveDriveMirrorHandle(candidate);
          setActiveMirrorHandle(candidate);
          setPendingMirrorReconnectHandle(null);
        } else {
          setPendingMirrorReconnectHandle(candidate);
        }
      });

      loadPersistedGoogleDriveCatalog().then(async (persisted) => {
        if (!active) return;
        const hasCachedGames = Boolean(persisted && persisted.games.length > 0);
        const isCacheFresh = Boolean(
          hasCachedGames &&
            persisted?.scannedAt &&
            Date.now() - persisted.scannedAt < DRIVE_CACHE_FRESH_MS,
        );

        if (persisted) {
          setGames(persisted.games);
          setBiosFiles(persisted.biosFiles);
          setDisplayDir(persisted.displayDir);
          setGoogleUser(persisted.user);
          setIsLoading(false);
        }

        if (getGoogleAuthSession()) {
          if (!isCacheFresh) {
            await loadGoogleDriveGames({ background: hasCachedGames });
          }
        } else if (getLastSignedInGoogleUser()) {
          const reconnected = await trySilentGoogleReconnect();
          if (active && reconnected) {
            setGoogleUser(reconnected.user);
            setIsDriveConnected(true);
            if (!isCacheFresh) {
              await loadGoogleDriveGames({ background: hasCachedGames });
            }
          }
        }
      });
    }

    return () => {
      active = false;
    };
  }, [
    storageMode,
    initialLocalSession,
    loadLocalGames,
    loadGoogleDriveGames,
    scanHandleAndApply,
  ]);

  const switchStorageMode = (mode: StorageMode) => {
    setStorageMode(mode);
    setLoadError(null);
    setStatusMessage(null);
    try {
      window.localStorage.setItem(STORAGE_MODE_KEY, mode);
    } catch {
      // Ignore
    }
  };

  const handlePickLocalFolder = async () => {
    if (hasFileSystemAccessApi()) {
      try {
        const handle = await (window as any).showDirectoryPicker({
          id: "web-mame-roms",
          mode: "readwrite",
        });
        await scanHandleAndApply(handle);
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        setLoadError(
          err instanceof Error
            ? err.message
            : "폴더를 여는 중 오류가 발생했습니다.",
        );
      }
    } else {
      dirInputRef.current?.click();
    }
  };

  const handleReconnectSavedFolder = async () => {
    if (!pendingReconnectHandle) return;
    try {
      const perm = await pendingReconnectHandle.requestPermission({
        mode: "readwrite",
      });
      if (perm === "granted") {
        await scanHandleAndApply(pendingReconnectHandle);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "폴더 권한 재연결에 실패했습니다.",
      );
    }
  };

  const handleDirectoryInputFallback = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    if (!input.files || input.files.length === 0) return;
    setIsLoading(true);
    setLoadError(null);
    try {
      const scanned = await scanFileListForGames(input.files);
      setActiveRootHandle(null);
      setGames(scanned.games);
      setBiosFiles(scanned.biosFiles);
      setDisplayDir(`로컬 폴더: ${scanned.displayDir}`);
      if (scanned.games.length === 0) {
        setLoadError("선택한 폴더 안에서 아케이드 ROM(.zip)을 찾지 못했습니다.");
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "폴더 스캔 중 오류가 발생했습니다.",
      );
    } finally {
      setIsLoading(false);
      input.value = "";
    }
  };

  const handleResetLocalFolder = async () => {
    clearCachedBrowserSession();
    await clearPersistedRootDirHandle();
    setActiveRootHandle(null);
    setPendingReconnectHandle(null);
    await loadLocalGames();
  };

  // Google Drive actions
  const handleConnectDrive = async () => {
    if (!getConfiguredGoogleClientId()) {
      setShowDriveConfigModal(true);
      return;
    }
    setIsLoading(true);
    setLoadError(null);
    try {
      const auth = await connectGoogleDriveAccount({ prompt: "select_account" });
      setGoogleUser(auth.user);
      setIsDriveConnected(true);
      await loadGoogleDriveGames();
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Google Drive 연결에 실패했습니다.",
      );
      setIsLoading(false);
    }
  };

  const handleDisconnectDrive = async () => {
    await disconnectGoogleDriveAccount();
    setGoogleUser(null);
    setIsDriveConnected(false);
    setGames([]);
    setBiosFiles([]);
    setStatusMessage("Google Drive 연결을 해제했습니다.");
  };

  const ensureGoogleDriveReady = useCallback(async (): Promise<boolean> => {
    if (!getConfiguredGoogleClientId()) {
      setShowDriveConfigModal(true);
      setStatusMessage(
        "먼저 Google OAuth Client ID를 입력해 주세요. (web-dosbox의 Client ID를 그대로 사용할 수 있습니다)",
      );
      return false;
    }
    if (getGoogleAuthSession()) {
      setIsDriveConnected(true);
      return true;
    }
    const silent = await trySilentGoogleReconnect();
    if (silent) {
      setGoogleUser(silent.user);
      setIsDriveConnected(true);
      return true;
    }
    const auth = await connectGoogleDriveAccount({ prompt: "select_account" });
    setGoogleUser(auth.user);
    setIsDriveConnected(true);
    return true;
  }, []);

  const handleDriveUploadFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = "";
    if (files.length === 0 || isDriveUploadingRef.current) return;
    isDriveUploadingRef.current = true;
    setIsDriveUploading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const ready = await ensureGoogleDriveReady();
      if (!ready) return;
      const res = await uploadFilesToGoogleDrive(files, (p) =>
        setDriveUploadProgress(p),
      );
      setDriveUploadProgress(null);
      setStatusMessage(
        `Google Drive 업로드 완료: 신규/갱신 ${res.uploaded}개, 동일 건너뜀 ${res.skipped}개`,
      );
      if (storageMode === "google-drive") {
        await loadGoogleDriveGames();
      }
    } catch (err) {
      setDriveUploadProgress(null);
      setLoadError(
        err instanceof Error ? err.message : "Google Drive 업로드 실패",
      );
    } finally {
      isDriveUploadingRef.current = false;
      setIsDriveUploading(false);
    }
  };

  const handleDriveUploadLocalServer = async () => {
    if (isDriveUploadingRef.current) return;
    isDriveUploadingRef.current = true;
    setIsDriveUploading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const ready = await ensureGoogleDriveReady();
      if (!ready) return;
      const res = await uploadLocalServerToGoogleDrive((p) =>
        setDriveUploadProgress(p),
      );
      setDriveUploadProgress(null);
      setStatusMessage(
        `${res.displayDir} → Google Drive 동기화 완료: 신규/갱신 ${res.uploaded}개, 동일/최신 건너뜀 ${res.skipped}개 (ROM · BIOS · 세이브 포함)`,
      );
      if (storageMode === "google-drive") {
        await loadGoogleDriveGames();
      }
    } catch (err) {
      setDriveUploadProgress(null);
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 서버 → Google Drive 동기화 실패",
      );
    } finally {
      isDriveUploadingRef.current = false;
      setIsDriveUploading(false);
    }
  };

  const handleDriveUploadFolder = async () => {
    if (isDriveUploadingRef.current) return;
    isDriveUploadingRef.current = true;
    setIsDriveUploading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const ready = await ensureGoogleDriveReady();
      if (!ready) return;

      if (hasFileSystemAccessApi()) {
        let dirHandle: any;
        try {
          dirHandle = await (window as any).showDirectoryPicker({
            id: "web-mame-drive-upload",
            mode: "readwrite",
          });
        } catch (err: any) {
          if (err?.name === "AbortError") return;
          throw err;
        }

        const res = await uploadDirectoryHandleToGoogleDrive(dirHandle, (p) =>
          setDriveUploadProgress(p),
        );
        setDriveUploadProgress(null);

        // Automatically attach this local folder as the Google Drive mirror for 2-way save sync
        await savePersistedDriveMirrorHandle(dirHandle);
        setActiveDriveMirrorHandle(dirHandle);
        setActiveMirrorHandle(dirHandle);
        setPendingMirrorReconnectHandle(null);

        setStatusMessage(
          `로컬 폴더(${dirHandle.name}) → Google Drive 동기화 완료: 신규/갱신 ${res.uploaded}개, 동일/최신 건너뜀 ${res.skipped}개 (로컬 미러 자동 연결됨)`,
        );
        if (storageMode === "google-drive") {
          await loadGoogleDriveGames();
        }
      } else {
        driveFolderUploadInputRef.current?.click();
      }
    } catch (err) {
      setDriveUploadProgress(null);
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 폴더 → Google Drive 업로드 실패",
      );
    } finally {
      isDriveUploadingRef.current = false;
      setIsDriveUploading(false);
    }
  };

  const handleDriveFolderInputFallback = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0 || isDriveUploadingRef.current) return;
    isDriveUploadingRef.current = true;
    setIsDriveUploading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const ready = await ensureGoogleDriveReady();
      if (!ready) return;
      const res = await uploadFileListToGoogleDrive(files, (p) =>
        setDriveUploadProgress(p),
      );
      setDriveUploadProgress(null);
      setStatusMessage(
        `로컬 폴더 → Google Drive 동기화 완료: 신규/갱신 ${res.uploaded}개, 동일/최신 건너뜀 ${res.skipped}개`,
      );
      if (storageMode === "google-drive") {
        await loadGoogleDriveGames();
      }
    } catch (err) {
      setDriveUploadProgress(null);
      setLoadError(
        err instanceof Error
          ? err.message
          : "로컬 폴더 → Google Drive 업로드 실패",
      );
    } finally {
      input.value = "";
      isDriveUploadingRef.current = false;
      setIsDriveUploading(false);
    }
  };

  const handlePushCurrentLocalToDrive = async () => {
    if (isDriveUploadingRef.current) return;
    if (activeRootHandle) {
      isDriveUploadingRef.current = true;
      setIsDriveUploading(true);
      setLoadError(null);
      setStatusMessage(null);
      try {
        const ready = await ensureGoogleDriveReady();
        if (!ready) return;
        const readable = await ensureMirrorHandleReadable(
          activeRootHandle,
          true,
        );
        if (!readable) {
          setLoadError("로컬 폴더 읽기 권한이 필요합니다.");
          return;
        }
        const res = await uploadDirectoryHandleToGoogleDrive(
          activeRootHandle,
          (p) => setDriveUploadProgress(p),
        );
        setDriveUploadProgress(null);

        if (!activeMirrorHandle) {
          await savePersistedDriveMirrorHandle(activeRootHandle);
          setActiveDriveMirrorHandle(activeRootHandle);
          setActiveMirrorHandle(activeRootHandle);
          setPendingMirrorReconnectHandle(null);
        }

        setStatusMessage(
          `현재 로컬 폴더(${activeRootHandle.name}) → Google Drive 동기화 완료: 신규/갱신 ${res.uploaded}개, 동일/최신 건너뜀 ${res.skipped}개 (ROM · BIOS · 세이브 포함)`,
        );
      } catch (err) {
        setDriveUploadProgress(null);
        setLoadError(
          err instanceof Error
            ? err.message
            : "로컬 폴더 → Google Drive 동기화 실패",
        );
      } finally {
        isDriveUploadingRef.current = false;
        setIsDriveUploading(false);
      }
      return;
    }

    if (hasLocalServer) {
      await handleDriveUploadLocalServer();
      return;
    }

    await handleDriveUploadFolder();
  };

  const handleDeduplicateDrive = async () => {
    if (isDriveUploadingRef.current) return;
    isDriveUploadingRef.current = true;
    setIsDriveUploading(true);
    setLoadError(null);
    setStatusMessage(null);
    try {
      const ready = await ensureGoogleDriveReady();
      if (!ready) return;
      const res = await deduplicateGoogleDriveFiles();
      await loadGoogleDriveGames();
      setStatusMessage(
        res.trashedCount > 0
          ? `Google Drive 중복 파일 ${res.trashedCount}개를 휴지통으로 정리했습니다.`
          : "Google Drive에 중복 파일이 없습니다.",
      );
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Google Drive 중복 정리 실패",
      );
    } finally {
      isDriveUploadingRef.current = false;
      setIsDriveUploading(false);
    }
  };

  const handleConnectMirrorFolder = async () => {
    if (!hasFileSystemAccessApi()) return;
    setLoadError(null);
    try {
      const handle = await (window as any).showDirectoryPicker({
        id: "web-mame-drive-mirror",
        mode: "readwrite",
      });
      await savePersistedDriveMirrorHandle(handle);
      setActiveDriveMirrorHandle(handle);
      setActiveMirrorHandle(handle);
      setPendingMirrorReconnectHandle(null);
      setStatusMessage(
        `로컬 미러 폴더(${handle.name}) 연결 완료: ROM은 로컬에서 빠르게 읽고, 세이브(.saves)는 Drive와 양방향 동기화됩니다.`,
      );
      if (isDriveConnected) {
        await loadGoogleDriveGames();
      }
    } catch (err: any) {
      if (err?.name === "AbortError") return;
      setLoadError(
        err instanceof Error ? err.message : "로컬 미러 폴더 연결 실패",
      );
    }
  };

  const handleReconnectMirrorFolder = async () => {
    if (!pendingMirrorReconnectHandle) return;
    setLoadError(null);
    try {
      const ok =
        (await ensureMirrorHandleWritable(pendingMirrorReconnectHandle, true)) ||
        (await ensureMirrorHandleReadable(pendingMirrorReconnectHandle, true));
      if (ok) {
        setActiveDriveMirrorHandle(pendingMirrorReconnectHandle);
        setActiveMirrorHandle(pendingMirrorReconnectHandle);
        setPendingMirrorReconnectHandle(null);
        setStatusMessage(
          `로컬 미러 폴더(${pendingMirrorReconnectHandle.name})를 다시 연결했습니다.`,
        );
        if (isDriveConnected) {
          await loadGoogleDriveGames();
        }
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "로컬 미러 폴더 재연결 실패",
      );
    }
  };

  const handleDisconnectMirrorFolder = async () => {
    await clearPersistedDriveMirrorHandle();
    setActiveDriveMirrorHandle(null);
    setActiveMirrorHandle(null);
    setPendingMirrorReconnectHandle(null);
    setStatusMessage("로컬 미러 폴더 연결을 해제했습니다.");
  };

  const handleCoreOverrideChange = (gameId: string, core: ArcadeCoreId) => {
    const next = { ...coreOverrides, [gameId]: core };
    setCoreOverrides(next);
    saveJsonRecord(CORE_OVERRIDES_KEY, next);
  };

  const handleDeleteDriveGame = async (game: ArcadeGameConfig) => {
    const ok = window.confirm(
      `'${game.title}' (${game.romName}) 파일을 Google Drive 휴지통으로 이동할까요?`,
    );
    if (!ok) return;
    setLoadError(null);
    setStatusMessage(null);
    try {
      const ready = await ensureGoogleDriveReady();
      if (!ready) return;
      await deleteGoogleDriveGame(game.id);
      setGames((prev) => prev.filter((g) => g.id !== game.id));
      setStatusMessage(
        `'${game.title}' (${game.romName})을(를) Google Drive 휴지통으로 삭제했습니다.`,
      );
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Google Drive 게임 삭제 실패",
      );
    }
  };

  const handleLaunchGame = (game: ArcadeGameConfig) => {
    const override = coreOverrides[game.id];
    const effectiveCore: ArcadeCoreId =
      override && override in ARCADE_CORE_MAP
        ? (override as ArcadeCoreId)
        : game.core;
    const effectiveGame: ArcadeGameConfig = { ...game, core: effectiveCore };
    const isVertical = Boolean(
      effectiveGame.vertical ??
        lookupKnownArcadeRom(effectiveGame.romName)?.vertical,
    );
    if (isMobileViewport()) {
      void enterFullscreenAndLock(isVertical ? "portrait" : "landscape");
    }
    onSelectGame({
      game: effectiveGame,
      source: resolveRuntimeSource(effectiveGame),
    });
  };

  // Drag & Drop instant ROM launch
  const handleDroppedFiles = (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter(
      (f) =>
        f.name.toLowerCase().endsWith(".zip") ||
        f.name.toLowerCase() === "hiscore.dat",
    );
    if (files.length === 0) return;

    const bios: File[] = [];
    const roms: File[] = [];
    for (const f of files) {
      if (isKnownBiosFile(f.name)) bios.push(f);
      else if (f.name.toLowerCase().endsWith(".zip")) roms.push(f);
    }

    if (roms.length === 0) {
      setCustomBiosFiles(bios);
      setShowCustomModal(true);
      return;
    }

    const primaryRom = roms[0];
    const known = lookupKnownArcadeRom(primaryRom.name);
    const defaultCore = known?.defaultCore ?? "fbneo";
    setCustomRomFile(primaryRom);
    setCustomBiosFiles(bios);
    setCustomCore(defaultCore);
    setCustomTitle(known?.title ?? "");
    setShowCustomModal(true);
  };

  const handleCustomLaunchSubmit = (e: Event) => {
    e.preventDefault();
    if (!customRomFile) return;
    const session = createCustomZipLaunchSession({
      romFile: customRomFile,
      biosFiles: customBiosFiles,
      title: customTitle.trim() || undefined,
      core: customCore,
    });
    setShowCustomModal(false);
    if (isMobileViewport()) {
      const isVertical = Boolean(
        session.game.vertical ??
          lookupKnownArcadeRom(session.game.romName)?.vertical,
      );
      void enterFullscreenAndLock(isVertical ? "portrait" : "landscape");
    }
    onSelectGame(session);
  };

  // Genres & Filtered games
  const genres = useMemo(() => {
    const set = new Set<string>();
    for (const g of games) {
      if (g.genre) set.add(g.genre);
    }
    return ["all", ...Array.from(set).sort((a, b) => a.localeCompare(b, "ko"))];
  }, [games]);

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return games.filter((g) => {
      if (selectedGenre !== "all" && g.genre !== selectedGenre) return false;
      if (!q) return true;
      return (
        g.title.toLowerCase().includes(q) ||
        (g.originalTitle?.toLowerCase().includes(q) ?? false) ||
        g.romShortName.toLowerCase().includes(q) ||
        (g.developer?.toLowerCase().includes(q) ?? false) ||
        (g.genre?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [games, searchQuery, selectedGenre]);

  return (
    <div
      class="launcher-container relative"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingOver(false);
        if (e.dataTransfer?.files?.length) {
          handleDroppedFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Hidden File Inputs */}
      <input
        ref={dirInputRef}
        type="file"
        // @ts-expect-error webkitdirectory is non-standard
        webkitdirectory=""
        multiple
        class="hidden"
        onChange={handleDirectoryInputFallback}
      />
      <input
        ref={driveUploadInputRef}
        type="file"
        accept=".zip,.png,.jpg,.jpeg,.webp,.json,.dat"
        multiple
        class="hidden"
        onChange={handleDriveUploadFiles}
      />
      <input
        ref={driveFolderUploadInputRef}
        type="file"
        // @ts-expect-error webkitdirectory is non-standard
        webkitdirectory=""
        multiple
        class="hidden"
        onChange={handleDriveFolderInputFallback}
      />

      {/* Global Drag Overlay */}
      {isDraggingOver && (
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/85 backdrop-blur-sm border-4 border-dashed border-rose-500 pointer-events-none">
          <div class="text-center">
            <div class="text-4xl mb-2">🕹️</div>
            <div class="text-xl font-bold text-rose-300">
              여기에 아케이드 ROM (.zip) 파일을 놓으세요
            </div>
            <div class="text-xs text-gray-400 mt-1">
              neogeo.zip 등 BIOS 파일도 함께 드래그할 수 있습니다
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <header class="launcher-header">
        <div class="flex items-center gap-3">
          <span class="launcher-logo-icon">MAME</span>
          <div>
            <div class="flex items-center gap-2">
              <h1 class="text-lg md:text-xl font-extrabold tracking-tight text-gray-100">
                Web MAME Player
              </h1>
              <span class="px-1.5 py-0.5 rounded bg-gray-800 text-[10px] font-mono text-gray-400">
                v{typeof APP_VERSION !== "undefined" ? APP_VERSION : "1.0.0"}
              </span>
            </div>
            <p class="text-xs text-gray-400">
              브라우저 WebAssembly 오락실 아케이드 런처 (FBNeo · MAME 2003-Plus)
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          {/* Storage Mode Switcher */}
          <div class="inline-flex rounded-lg border border-gray-800 bg-gray-900 p-0.5">
            <button
              type="button"
              class={`px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                storageMode === "local"
                  ? "bg-rose-500 text-white shadow"
                  : "text-gray-400 hover:text-gray-200"
              }`}
              onClick={() => switchStorageMode("local")}
            >
              💻 로컬 폴더
            </button>
            <button
              type="button"
              class={`px-3 py-1 rounded-md text-xs font-semibold transition-all ${
                storageMode === "google-drive"
                  ? "bg-rose-500 text-white shadow"
                  : "text-gray-400 hover:text-gray-200"
              }`}
              onClick={() => switchStorageMode("google-drive")}
            >
              ☁️ Google Drive
            </button>
          </div>

          <button
            type="button"
            class="launcher-btn-secondary border-rose-500/40 text-rose-200 hover:bg-rose-500/15"
            onClick={() => setShowCustomModal(true)}
          >
            <span>🕹️</span>
            <span>ROM 직접 실행</span>
          </button>

          <button
            type="button"
            class="launcher-btn-secondary"
            onClick={() => setShowGuideModal(true)}
          >
            <span>📖</span>
            <span>사용 가이드</span>
          </button>
        </div>
      </header>

      {/* Storage Status & Controls Bar */}
      <section class="mt-4 rounded-xl border border-gray-800/90 bg-gray-900/50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2.5 min-w-0">
          <span class="text-xs font-mono text-gray-300 truncate max-w-[360px]">
            📁 {displayDir}
          </span>
          <span class="px-2 py-0.5 rounded-full bg-gray-800 text-[11px] font-mono text-gray-300">
            게임 {games.length}개
          </span>
          {isBackgroundSyncing && (
            <span class="px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/30 text-[11px] text-sky-300 animate-pulse">
              ↻ 백그라운드 동기화 중...
            </span>
          )}
          {biosFiles.length > 0 ? (
            <span
              class="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-mono text-emerald-300"
              title={biosFiles.map((b) => b.name).join(", ")}
            >
              BIOS {biosFiles.length}개:{" "}
              {biosFiles
                .slice(0, 3)
                .map((b) => b.name)
                .join(", ")}
              {biosFiles.length > 3 ? ` 외 ${biosFiles.length - 3}` : ""}
            </span>
          ) : (
            <span class="px-2 py-0.5 rounded-full bg-gray-800/80 text-[11px] text-gray-500">
              BIOS 미감지 (네오지오 게임 시 neogeo.zip 필요)
            </span>
          )}
        </div>

        <div class="flex flex-wrap items-center gap-2">
          {storageMode === "local" ? (
            <>
              {pendingReconnectHandle && !activeRootHandle && (
                <button
                  type="button"
                  class="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-950 text-xs font-bold"
                  onClick={handleReconnectSavedFolder}
                >
                  🔄 이전 폴더({pendingReconnectHandle.name}) 다시 연결
                </button>
              )}
              <button
                type="button"
                class="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold shadow"
                onClick={handlePickLocalFolder}
              >
                📂 로컬 ROM 폴더 선택
              </button>
              {(games.length > 0 || hasLocalServer || activeRootHandle) && (
                <button
                  type="button"
                  disabled={isDriveUploading || Boolean(driveUploadProgress)}
                  class="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-white text-xs font-bold shadow"
                  title="현재 로컬 폴더의 ROM, BIOS, 커버, 세이브(.saves)를 Google Drive/Web-MAME에 그대로 동기화합니다."
                  onClick={handlePushCurrentLocalToDrive}
                >
                  {isDriveUploading ? "⏳ 동기화 중..." : "☁️ Drive로 동기화"}
                </button>
              )}
              {activeRootHandle && !isStaticHost && (
                <button
                  type="button"
                  class="launcher-btn-secondary"
                  onClick={handleResetLocalFolder}
                >
                  기본 경로(~/games/mame)
                </button>
              )}
              <button
                type="button"
                class="launcher-btn-secondary"
                onClick={() => loadLocalGames()}
              >
                ↻ 새로고침
              </button>
            </>
          ) : (
            <>
              {googleUser && (
                <span class="text-xs text-gray-300 font-mono">
                  {googleUser.email}
                </span>
              )}
              {!isDriveConnected ? (
                <button
                  type="button"
                  class="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold shadow"
                  onClick={handleConnectDrive}
                >
                  ☁️ Google 로그인
                </button>
              ) : (
                <>
                  {hasLocalServer && (
                    <button
                      type="button"
                      disabled={isDriveUploading || Boolean(driveUploadProgress)}
                      class="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-white text-xs font-bold shadow"
                      title="로컬 개발 서버의 ~/games/mame 전체(ROM · BIOS · 커버 · .saves)를 폴더 선택 없이 바로 Google Drive로 올립니다."
                      onClick={handleDriveUploadLocalServer}
                    >
                      {isDriveUploading
                        ? "⏳ 동기화 중..."
                        : "⬆️ ~/games/mame 동기화"}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isDriveUploading || Boolean(driveUploadProgress)}
                    class="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white text-xs font-bold"
                    title="내 컴퓨터의 MAME 폴더 전체(ROM · BIOS · 커버 · .saves)를 통째로 Google Drive에 올립니다."
                    onClick={handleDriveUploadFolder}
                  >
                    {isDriveUploading ? "⏳ 업로드 중..." : "📁 로컬 폴더 올리기"}
                  </button>
                  <button
                    type="button"
                    disabled={isDriveUploading || Boolean(driveUploadProgress)}
                    class="launcher-btn-secondary disabled:opacity-50"
                    onClick={() => driveUploadInputRef.current?.click()}
                  >
                    ⬆ 파일 추가
                  </button>
                  <button
                    type="button"
                    disabled={isDriveUploading || Boolean(driveUploadProgress)}
                    class="launcher-btn-secondary disabled:opacity-50"
                    title="Google Drive/Web-MAME 안의 중복 파일을 찾아 최신 1개만 남기고 나머지를 휴지통으로 정리합니다."
                    onClick={handleDeduplicateDrive}
                  >
                    🧹 중복 정리
                  </button>
                  {hasFileSystemAccessApi() &&
                    (activeMirrorHandle ? (
                      <button
                        type="button"
                        class="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25 text-xs font-medium"
                        title="로컬 미러 연결됨: ROM은 로컬에서 읽고 세이브(.saves)는 Drive와 양방향 동기화됩니다. 클릭하면 해제합니다."
                        onClick={handleDisconnectMirrorFolder}
                      >
                        🔗 미러: {activeMirrorHandle.name} ✕
                      </button>
                    ) : pendingMirrorReconnectHandle ? (
                      <button
                        type="button"
                        class="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-950 text-xs font-bold"
                        onClick={handleReconnectMirrorFolder}
                      >
                        🔄 미러({pendingMirrorReconnectHandle.name}) 재연결
                      </button>
                    ) : (
                      <button
                        type="button"
                        class="launcher-btn-secondary"
                        title="로컬 MAME 폴더를 미러로 연결하면 ROM을 로컬에서 빠르게 읽고 세이브를 Drive와 양방향 동기화합니다."
                        onClick={handleConnectMirrorFolder}
                      >
                        🔗 로컬 미러 연결
                      </button>
                    ))}
                  <button
                    type="button"
                    disabled={isBackgroundSyncing || isLoading}
                    class="launcher-btn-secondary disabled:opacity-50"
                    onClick={() =>
                      loadGoogleDriveGames({ background: games.length > 0 })
                    }
                  >
                    {isBackgroundSyncing ? "↻ 동기화 중..." : "↻ 새로고침"}
                  </button>
                  <button
                    type="button"
                    class="launcher-btn-secondary"
                    onClick={async () => {
                      await clearAllDriveCache();
                      clearCachedGoogleDriveSession();
                      setStatusMessage("Google Drive 로컬 캐시를 비웠습니다.");
                    }}
                  >
                    캐시 비우기
                  </button>
                  <button
                    type="button"
                    class="launcher-btn-secondary text-rose-300"
                    onClick={handleDisconnectDrive}
                  >
                    로그아웃
                  </button>
                </>
              )}
              <button
                type="button"
                class="launcher-btn-secondary"
                onClick={() => setShowDriveConfigModal(true)}
              >
                ⚙️ Client ID
              </button>
            </>
          )}
        </div>
      </section>

      {/* Progress / Status / Error Banners */}
      {driveUploadProgress && (
        <div class="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200 space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="truncate">
              ☁️ 동기화 중: {driveUploadProgress.currentFile || "준비 중..."}
            </span>
            <span class="font-mono shrink-0">
              {driveUploadProgress.uploaded + driveUploadProgress.skipped} /{" "}
              {driveUploadProgress.total} (갱신 {driveUploadProgress.uploaded} ·
              유지 {driveUploadProgress.skipped})
            </span>
          </div>
          {driveUploadProgress.total > 0 && (
            <div class="w-full h-1.5 rounded-full bg-sky-950 overflow-hidden">
              <div
                class="h-full bg-sky-400 transition-all duration-150"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round(
                      ((driveUploadProgress.uploaded +
                        driveUploadProgress.skipped) /
                        driveUploadProgress.total) *
                        100,
                    ),
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}
      {statusMessage && (
        <div class="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200">
          {statusMessage}
        </div>
      )}
      {loadError && (
        <div class="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {loadError}
        </div>
      )}

      {/* Search & Genre Filters */}
      {games.length > 0 && (
        <div class="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div class="relative flex-1 min-w-[220px] max-w-md">
            <input
              type="text"
              value={searchQuery}
              onInput={(e) =>
                setSearchQuery((e.currentTarget as HTMLInputElement).value)
              }
              placeholder="게임 제목, 원제, ROM 이름(예: mslug, sf2) 검색..."
              class="w-full rounded-lg border border-gray-800 bg-gray-900/80 px-3.5 py-2 text-xs text-gray-100 placeholder-gray-500 focus:border-rose-500 focus:outline-none"
            />
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            {genres.map((genre) => (
              <button
                key={genre}
                type="button"
                class={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors ${
                  selectedGenre === genre
                    ? "bg-rose-500 text-white"
                    : "bg-gray-900 border border-gray-800 text-gray-400 hover:text-gray-200"
                }`}
                onClick={() => setSelectedGenre(genre)}
              >
                {genre === "all" ? `전체 (${games.length})` : genre}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main class="launcher-main">
        {isLoading ? (
          <div class="flex flex-col items-center justify-center py-24 text-gray-400">
            <div class="w-10 h-10 rounded-full border-4 border-rose-500/30 border-t-rose-500 animate-spin mb-3" />
            <div class="text-sm">아케이드 ROM 라이브러리 스캔 중...</div>
          </div>
        ) : filteredGames.length === 0 ? (
          <div class="rounded-2xl border border-dashed border-gray-800 bg-gray-900/30 p-10 text-center max-w-2xl mx-auto">
            <div class="text-4xl mb-3">🕹️</div>
            <h2 class="text-base font-bold text-gray-100 mb-2">
              {games.length === 0
                ? "아직 불러온 아케이드 ROM이 없습니다"
                : "검색 조건에 맞는 게임이 없습니다"}
            </h2>
            <p class="text-xs text-gray-400 leading-relaxed mb-5">
              {storageMode === "local" ? (
                <>
                  <code class="text-rose-300">~/games/mame</code> 폴더에 아케이드{" "}
                  <code class="text-amber-300">.zip</code> ROM 파일(필요 시{" "}
                  <code class="text-emerald-300">neogeo.zip</code> 등 BIOS 포함)을 넣거나,{" "}
                  <strong>로컬 ROM 폴더 선택</strong> 또는 화면에{" "}
                  <strong>.zip 파일을 드래그 앤 드롭</strong>해서 바로 플레이할 수 있습니다.
                </>
              ) : (
                <>
                  Google 로그인 후 본인 드라이브의{" "}
                  <code class="text-rose-300">{GOOGLE_DRIVE_ROOT_FOLDER_NAME}</code>{" "}
                  폴더에 아케이드 ROM(.zip)과 BIOS를 업로드하면 어느 기기에서나 이어서 플레이할 수 있습니다.
                </>
              )}
            </p>
            <div class="flex flex-wrap items-center justify-center gap-2.5">
              {storageMode === "local" ? (
                <button
                  type="button"
                  class="px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold"
                  onClick={handlePickLocalFolder}
                >
                  📂 로컬 ROM 폴더 선택하기
                </button>
              ) : !isDriveConnected ? (
                <button
                  type="button"
                  class="px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold"
                  onClick={handleConnectDrive}
                >
                  ☁️ Google Drive 연결하기
                </button>
              ) : (
                <>
                  {hasLocalServer && (
                    <button
                      type="button"
                      disabled={Boolean(driveUploadProgress)}
                      class="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-white text-xs font-bold"
                      onClick={handleDriveUploadLocalServer}
                    >
                      ⬆️ ~/games/mame 통째로 올리기
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(driveUploadProgress)}
                    class="px-4 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 disabled:opacity-50 text-white text-xs font-bold"
                    onClick={handleDriveUploadFolder}
                  >
                    📁 로컬 폴더 통째로 올리기
                  </button>
                </>
              )}
              <button
                type="button"
                class="launcher-btn-secondary"
                onClick={() => setShowCustomModal(true)}
              >
                🕹️ 단일 ROM (.zip) 바로 실행
              </button>
            </div>
          </div>
        ) : (
          <div class="game-grid">
            {filteredGames.map((game) => {
              const overrideCore = coreOverrides[game.id];
              const selectedCore: ArcadeCoreId =
                overrideCore && overrideCore in ARCADE_CORE_MAP
                  ? (overrideCore as ArcadeCoreId)
                  : game.core;
              const missingBios = (game.requiredBios || []).filter(
                (b) => !biosNameSet.has(b.toLowerCase()),
              );

              return (
                <article key={game.id} class="game-card group">
                  <div
                    class="game-card__media cursor-pointer"
                    onClick={() => handleLaunchGame(game)}
                  >
                    {game.coverImage ? (
                      <img
                        src={game.coverImage}
                        alt={game.title}
                        class="game-card__img"
                        loading="lazy"
                      />
                    ) : (
                      <div class="game-card__placeholder">
                        <span class="text-2xl mb-1 opacity-75">
                          {game.vertical ? "🚀" : "🕹️"}
                        </span>
                        <span class="px-2.5 py-0.5 rounded bg-gray-800/90 border border-gray-700 font-mono text-xs text-rose-300 font-bold">
                          {game.romShortName}
                        </span>
                      </div>
                    )}

                    {/* Top badges */}
                    <div class="absolute top-2 left-2 flex items-center gap-1.5">
                      <span class="px-2 py-0.5 rounded bg-black/75 backdrop-blur text-[10px] font-mono text-amber-300 border border-amber-500/30">
                        {ARCADE_CORE_MAP[selectedCore].shortLabel}
                      </span>
                      {game.vertical && (
                        <span class="px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-sky-300 border border-sky-500/30">
                          세로화면
                        </span>
                      )}
                    </div>

                    <div class="game-card__overlay">
                      <button type="button" class="game-card__play-btn">
                        <span>▶</span>
                        <span>플레이</span>
                      </button>
                    </div>
                  </div>

                  <div class="game-card__body">
                    <div class="flex items-start justify-between gap-2">
                      <h3
                        class="game-card__title cursor-pointer"
                        onClick={() => handleLaunchGame(game)}
                      >
                        {game.title}
                      </h3>
                      {game.releaseYear && (
                        <span class="game-card__year">{game.releaseYear}</span>
                      )}
                    </div>

                    <div class="game-card__subtitle mt-0.5">
                      {game.originalTitle
                        ? `${game.originalTitle} · ${game.romName}`
                        : game.romName}
                    </div>

                    <div class="flex flex-wrap items-center gap-1.5 mt-2">
                      {game.genre && (
                        <span class="game-tag bg-rose-500/15 text-rose-300 border border-rose-500/20">
                          {game.genre}
                        </span>
                      )}
                      {game.developer && (
                        <span class="game-tag bg-gray-800 text-gray-300">
                          {game.developer}
                        </span>
                      )}
                      {game.totalSize && (
                        <span class="game-tag bg-gray-800/60 text-gray-400 font-mono">
                          {formatSize(game.totalSize)}
                        </span>
                      )}
                    </div>

                    {missingBios.length > 0 && (
                      <div class="mt-2 rounded bg-amber-500/10 border border-amber-500/30 px-2 py-1 text-[11px] text-amber-300">
                        ⚠️ 필요 BIOS 누락: {missingBios.join(", ")}
                      </div>
                    )}

                    <p class="game-card__desc">{game.description}</p>

                    <div class="mt-3 pt-3 border-t border-gray-800/80 flex items-center justify-between gap-2">
                      <select
                        aria-label="코어 선택"
                        value={selectedCore}
                        onChange={(e) =>
                          handleCoreOverrideChange(
                            game.id,
                            (e.currentTarget as HTMLSelectElement)
                              .value as ArcadeCoreId,
                          )
                        }
                        class="rounded bg-gray-950 border border-gray-800 px-2 py-1 text-[11px] text-gray-300 font-mono focus:border-rose-500 focus:outline-none"
                      >
                        {ARCADE_CORES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.shortLabel}
                          </option>
                        ))}
                      </select>

                      <div class="flex items-center gap-2">
                        {game.sourceType === "google-drive" && (
                          <button
                            type="button"
                            class="px-1.5 py-1 rounded text-[11px] text-gray-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                            title="Google Drive에서 이 ROM 삭제 (휴지통 이동)"
                            onClick={() => handleDeleteDriveGame(game)}
                          >
                            🗑️
                          </button>
                        )}
                        <button
                          type="button"
                          class="text-xs font-bold text-rose-400 hover:text-rose-300"
                          onClick={() => handleLaunchGame(game)}
                        >
                          실행하기 →
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* Direct ROM Launch Modal */}
      {showCustomModal && (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShowCustomModal(false)}
        >
          <form
            class="w-full max-w-md rounded-2xl border border-gray-800 bg-gray-900 p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCustomLaunchSubmit}
          >
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold text-gray-100">
                🕹️ 아케이드 ROM (.zip) 직접 실행
              </h3>
              <button
                type="button"
                class="text-gray-400 hover:text-white"
                onClick={() => setShowCustomModal(false)}
              >
                ✕
              </button>
            </div>

            <div>
              <label class="block text-xs font-semibold text-gray-300 mb-1.5">
                ROM 파일 (.zip) *
              </label>
              <input
                type="file"
                accept=".zip"
                onChange={(e) => {
                  const file = (e.currentTarget as HTMLInputElement).files?.[0];
                  if (!file) return;
                  setCustomRomFile(file);
                  const known = lookupKnownArcadeRom(file.name);
                  if (known) {
                    setCustomTitle(known.title);
                    if (known.defaultCore) setCustomCore(known.defaultCore);
                  }
                }}
                class="w-full text-xs text-gray-300 file:mr-3 file:rounded-lg file:border-0 file:bg-rose-500 file:px-3 file:py-1.5 file:text-xs file:font-bold file:text-white hover:file:bg-rose-400"
              />
              {customRomFile && (
                <div class="text-[11px] font-mono text-emerald-300 mt-1">
                  선택됨: {customRomFile.name} ({formatSize(customRomFile.size)})
                </div>
              )}
            </div>

            <div>
              <label class="block text-xs font-semibold text-gray-300 mb-1.5">
                BIOS 파일 (선택 · 예: neogeo.zip, pgm.zip)
              </label>
              <input
                type="file"
                accept=".zip,.dat"
                multiple
                onChange={(e) => {
                  const list = (e.currentTarget as HTMLInputElement).files;
                  setCustomBiosFiles(list ? Array.from(list) : []);
                }}
                class="w-full text-xs text-gray-300 file:mr-3 file:rounded-lg file:border-0 file:bg-gray-800 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-gray-200 hover:file:bg-gray-700"
              />
              {customBiosFiles.length > 0 && (
                <div class="text-[11px] font-mono text-sky-300 mt-1">
                  BIOS: {customBiosFiles.map((f) => f.name).join(", ")}
                </div>
              )}
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-gray-300 mb-1">
                  에뮬레이터 코어
                </label>
                <select
                  value={customCore}
                  onChange={(e) =>
                    setCustomCore(
                      (e.currentTarget as HTMLSelectElement)
                        .value as ArcadeCoreId,
                    )
                  }
                  class="w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-xs text-gray-100"
                >
                  {ARCADE_CORES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.shortLabel}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label class="block text-xs font-semibold text-gray-300 mb-1">
                  표시 제목 (선택)
                </label>
                <input
                  type="text"
                  value={customTitle}
                  onInput={(e) =>
                    setCustomTitle((e.currentTarget as HTMLInputElement).value)
                  }
                  placeholder="자동 감지"
                  class="w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-xs text-gray-100"
                />
              </div>
            </div>

            <div class="flex justify-end gap-2 pt-2">
              <button
                type="button"
                class="launcher-btn-secondary"
                onClick={() => setShowCustomModal(false)}
              >
                취소
              </button>
              <button
                type="submit"
                disabled={!customRomFile}
                class={`px-4 py-1.5 rounded-lg text-xs font-bold ${
                  customRomFile
                    ? "bg-rose-500 hover:bg-rose-400 text-white"
                    : "bg-gray-800 text-gray-500 cursor-not-allowed"
                }`}
              >
                ▶ 실행하기
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Guide Modal */}
      {showGuideModal && (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShowGuideModal(false)}
        >
          <div
            class="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl border border-gray-800 bg-gray-900 p-6 shadow-2xl space-y-4 text-xs text-gray-300 leading-relaxed"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold text-gray-100">
                📖 Web MAME 사용 가이드
              </h3>
              <button
                type="button"
                class="text-gray-400 hover:text-white"
                onClick={() => setShowGuideModal(false)}
              >
                ✕
              </button>
            </div>

            <div class="space-y-1.5">
              <h4 class="font-bold text-rose-400">1. ROM 폴더 구성 방법</h4>
              <p>
                <code class="text-amber-300">~/games/mame</code> (또는 브라우저에서 선택한 폴더 / Google Drive의{" "}
                <code class="text-amber-300">Web-MAME</code>) 안에 아케이드{" "}
                <strong>.zip ROM 파일</strong>을 압축을 풀지 말고 그대로 넣으세요.
              </p>
              <pre class="rounded-lg bg-gray-950 border border-gray-800 p-3 font-mono text-[11px] text-gray-300 overflow-x-auto">{`~/games/mame/
├── neogeo.zip        # BIOS (루트 또는 bios/ 폴더에 자동 인식)
├── mslug.zip         # 메탈슬러그 (자동 한글 제목 & FBNeo 매칭)
├── sf2ce.zip         # 스트리트 파이터 II' CE
├── bublbobl.zip      # 버블보블
└── covers/           # (선택) 게임 중 ≡ → 커버 저장 시 자동 생성
    └── mslug.png`}</pre>
            </div>

            <div class="space-y-1.5">
              <h4 class="font-bold text-rose-400">2. 코어 선택 팁 (FBNeo vs MAME 2003+)</h4>
              <ul class="list-disc pl-4 space-y-1">
                <li>
                  <strong>FBNeo</strong>: 캡콤(CPS1/2/3), 네오지오(메탈슬러그·KOF), 사이쿄(스트라이커즈 1945), 케이브 탄막 슈팅 등 90년대 오락실 게임에 가장 빠르고 정확합니다.
                </li>
                <li>
                  <strong>MAME 2003-Plus</strong>: 갤러그, 팩맨, 버블보블 등 80년대 고전 게임과 MAME 0.78 롬셋에 최적화되어 있습니다.
                </li>
                <li>
                  실행이 안 되면 카드 하단 드롭다운이나 게임 내 <code class="kbd">≡</code> 메뉴에서 코어를 바로 바꿀 수 있습니다.
                </li>
              </ul>
            </div>

            <div class="space-y-1.5">
              <h4 class="font-bold text-rose-400">3. 기본 조작키 (게임 중 ⌨️ 버튼으로 자유 변경)</h4>
              <p>
                기본 오락실 배치 — 이동: <kbd class="kbd">WASD</kbd> 또는 <kbd class="kbd">↑↓←→</kbd> · 버튼 1(공격)/2(점프):{" "}
                <kbd class="kbd">J</kbd> / <kbd class="kbd">K</kbd> (3~6: <kbd class="kbd">L U I O</kbd>) · 코인:{" "}
                <kbd class="kbd">5</kbd> / <kbd class="kbd">Tab</kbd> · 시작: <kbd class="kbd">1</kbd> / <kbd class="kbd">Enter</kbd> · 빠른 저장/로드:{" "}
                <kbd class="kbd">F5</kbd> / <kbd class="kbd">F8</kbd>
              </p>
              <p class="text-gray-400">
                ※ 게임 화면 좌측 <kbd class="kbd">⌨️</kbd> 버튼에서 <strong>WASD+JKL</strong> / <strong>방향키+ZXC</strong> / <strong>MAME 클래식</strong> 프리셋 전환 및 개별 키 커스텀이 가능합니다.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Google Drive Client ID Modal */}
      {showDriveConfigModal && (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setShowDriveConfigModal(false)}
        >
          <div
            class="w-full max-w-md rounded-2xl border border-gray-800 bg-gray-900 p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="flex items-center justify-between">
              <h3 class="text-base font-bold text-gray-100">
                ⚙️ Google OAuth Client ID 설정
              </h3>
              <button
                type="button"
                class="text-gray-400 hover:text-white"
                onClick={() => setShowDriveConfigModal(false)}
              >
                ✕
              </button>
            </div>
            <p class="text-xs text-gray-400 leading-relaxed">
              <code>web-dosbox</code>에서 사용 중인 Google OAuth 웹 클라이언트 ID를 그대로 재사용할 수 있습니다. (승인된 JavaScript 원본에 현재 도메인{" "}
              <code class="text-amber-300">{window.location.origin}</code> 등록 필요)
            </p>
            <input
              type="text"
              value={clientIdInput}
              onInput={(e) =>
                setClientIdInput((e.currentTarget as HTMLInputElement).value)
              }
              placeholder="xxxx.apps.googleusercontent.com"
              class="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs font-mono text-gray-100"
            />
            {getBuiltInGoogleClientId() && (
              <div class="text-[11px] text-emerald-400">
                환경 변수(VITE_GOOGLE_CLIENT_ID)가 이미 내장되어 있습니다.
              </div>
            )}
            <div class="flex justify-end gap-2">
              <button
                type="button"
                class="launcher-btn-secondary"
                onClick={() => setShowDriveConfigModal(false)}
              >
                닫기
              </button>
              <button
                type="button"
                class="px-4 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold"
                onClick={() => {
                  setCustomGoogleClientId(clientIdInput);
                  setShowDriveConfigModal(false);
                  setStatusMessage("Google OAuth Client ID를 저장했습니다.");
                }}
              >
                저장
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
