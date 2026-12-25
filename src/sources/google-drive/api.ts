import { clearAccessToken, ensureValidAccessToken } from "./auth";

export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";

export interface DriveFileMeta {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  modifiedTime?: string;
  parents?: string[];
}

function escapeQueryValue(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function driveFetch(
  url: string,
  init: RequestInit = {},
  retryOnUnauthorized = true,
): Promise<Response> {
  const token = await ensureValidAccessToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401 && retryOnUnauthorized) {
    clearAccessToken();
    return driveFetch(url, init, false);
  }
  return res;
}

async function parseErrorMessage(
  res: Response,
  fallback: string,
): Promise<string> {
  try {
    const data = (await res.json()) as {
      error?: { message?: string };
    };
    if (data?.error?.message) {
      return `${fallback}: ${data.error.message}`;
    }
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function listAllAccessibleDriveFiles(): Promise<DriveFileMeta[]> {
  const files: DriveFileMeta[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      q: "trashed = false",
      pageSize: "1000",
      fields:
        "nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,parents)",
    });
    if (pageToken) {
      params.set("pageToken", pageToken);
    }

    const res = await driveFetch(
      `${DRIVE_API_BASE}/files?${params.toString()}`,
    );
    if (!res.ok) {
      throw new Error(
        await parseErrorMessage(res, "Google Drive 파일 목록 조회 실패"),
      );
    }

    const data = (await res.json()) as {
      files?: DriveFileMeta[];
      nextPageToken?: string;
    };
    if (data.files) {
      files.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return files;
}

export async function listDriveChildren(
  folderId: string,
): Promise<DriveFileMeta[]> {
  const files: DriveFileMeta[] = [];
  let pageToken: string | undefined;

  do {
    const q = `'${escapeQueryValue(folderId)}' in parents and trashed = false`;
    const params = new URLSearchParams({
      q,
      pageSize: "1000",
      fields:
        "nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime,parents)",
      orderBy: "folder,name",
    });
    if (pageToken) {
      params.set("pageToken", pageToken);
    }

    const res = await driveFetch(
      `${DRIVE_API_BASE}/files?${params.toString()}`,
    );
    if (!res.ok) {
      throw new Error(
        await parseErrorMessage(res, "Google Drive 폴더 목록 조회 실패"),
      );
    }

    const data = (await res.json()) as {
      files?: DriveFileMeta[];
      nextPageToken?: string;
    };
    if (data.files) {
      files.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return files;
}

export async function findDriveFolderByName(
  name: string,
  parentId = "root",
): Promise<DriveFileMeta | null> {
  const q = [
    `name = '${escapeQueryValue(name)}'`,
    `mimeType = '${DRIVE_FOLDER_MIME}'`,
    `'${escapeQueryValue(parentId)}' in parents`,
    "trashed = false",
  ].join(" and ");

  const params = new URLSearchParams({
    q,
    pageSize: "10",
    fields: "files(id,name,mimeType,modifiedTime,parents)",
  });

  const res = await driveFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, "Google Drive 폴더 검색 실패"),
    );
  }
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  return data.files?.[0] ?? null;
}

export async function createDriveFolder(
  name: string,
  parentId = "root",
): Promise<DriveFileMeta> {
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files?fields=id,name,mimeType,modifiedTime,parents`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({
        name,
        mimeType: DRIVE_FOLDER_MIME,
        parents: [parentId],
      }),
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, `Google Drive 폴더(${name}) 생성 실패`),
    );
  }
  return (await res.json()) as DriveFileMeta;
}

export async function findOrCreateDriveFolder(
  name: string,
  parentId = "root",
): Promise<DriveFileMeta> {
  const existing = await findDriveFolderByName(name, parentId);
  if (existing) return existing;
  return createDriveFolder(name, parentId);
}

export async function ensureDriveFolderPath(
  rootFolderId: string,
  parts: string[],
  folderCache?: Map<string, string>,
): Promise<string> {
  let currentId = rootFolderId;
  let currentPath = "";

  for (const part of parts) {
    currentPath = currentPath ? `${currentPath}/${part}` : part;
    const cachedId = folderCache?.get(currentPath);
    if (cachedId) {
      currentId = cachedId;
      continue;
    }
    const folder = await findOrCreateDriveFolder(part, currentId);
    currentId = folder.id;
    folderCache?.set(currentPath, currentId);
  }

  return currentId;
}

export async function downloadDriveFileBytes(
  fileId: string,
): Promise<Uint8Array> {
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, "Google Drive 파일 다운로드 실패"),
    );
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function uploadNewDriveFile(
  parentId: string,
  fileName: string,
  bytes: Uint8Array,
  mimeType = "application/octet-stream",
): Promise<DriveFileMeta> {
  const boundary = `web_mame_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const metadata = JSON.stringify({
    name: fileName,
    parents: [parentId],
  });

  const encoder = new TextEncoder();
  const preamble = encoder.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
  );
  const epilogue = encoder.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(
    preamble.byteLength + bytes.byteLength + epilogue.byteLength,
  );
  body.set(preamble, 0);
  body.set(bytes, preamble.byteLength);
  body.set(epilogue, preamble.byteLength + bytes.byteLength);

  const res = await driveFetch(
    `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,md5Checksum,modifiedTime,parents`,
    {
      method: "POST",
      headers: {
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body: body as unknown as BodyInit,
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, `Google Drive 파일(${fileName}) 업로드 실패`),
    );
  }
  return (await res.json()) as DriveFileMeta;
}

export async function updateDriveFileBytes(
  fileId: string,
  bytes: Uint8Array,
  mimeType = "application/octet-stream",
): Promise<DriveFileMeta> {
  const res = await driveFetch(
    `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,mimeType,size,md5Checksum,modifiedTime,parents`,
    {
      method: "PATCH",
      headers: { "Content-Type": mimeType },
      body: bytes as unknown as BodyInit,
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, "Google Drive 파일 업데이트 실패"),
    );
  }
  return (await res.json()) as DriveFileMeta;
}

export async function trashDriveFile(fileId: string): Promise<void> {
  const res = await driveFetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ trashed: true }),
    },
  );
  if (!res.ok && res.status !== 404) {
    throw new Error(
      await parseErrorMessage(res, "Google Drive 파일 삭제(휴지통 이동) 실패"),
    );
  }
}
