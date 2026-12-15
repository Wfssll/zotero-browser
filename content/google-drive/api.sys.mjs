const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FILE_FIELDS = "id,name,createdTime,md5Checksum,appProperties";
const ZIP_TYPE = "application/zip";
const MD5 = /^[a-f0-9]{32}$/;
const FORMAT = "zotero-browser-v1";

export function archiveName(userId, key) {
  if (!/^\d+$/.test(String(userId)) || !/^[A-Z0-9]{8}$/.test(key)) {
    throw new Error("Google Drive sync requires a Zotero account and a valid attachment key.");
  }
  return `zotero-browser-${userId}-${key}.zip`;
}

export function selectArchive(files) {
  if (!files.length) return null;
  // All uploads create a new Drive object. An interrupted or concurrent transfer
  // cannot overwrite a prior copy. Drive timestamps avoid client clock skew.
  const file = files.toSorted((a, b) =>
    Date.parse(b.createdTime) - Date.parse(a.createdTime) ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))[0];
  const { format, mtime, hash } = file.appProperties ?? {};
  const timestamp = Number(mtime);
  const createdAt = Date.parse(file.createdTime);
  if (!/^[\w-]+$/.test(file.id ?? "") || !Number.isFinite(createdAt) ||
      format !== FORMAT || !MD5.test(hash ?? "") || !MD5.test(file.md5Checksum ?? "") ||
      !Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Error("The Google Drive attachment archive has invalid metadata.");
  }
  return { id: file.id, hash, mtime: timestamp, archiveHash: file.md5Checksum, createdAt };
}

export function createDriveAPI({ getToken, fetchHTTP = fetch }) {
  async function send(url, options, token) {
    return fetchHTTP(url, {
      ...options,
      headers: { ...options.headers, Authorization: `Bearer ${token}` },
      credentials: "omit", redirect: "error",
    });
  }

  async function request(url, options = {}) {
    const token = await getToken();
    let response = await send(url, options, token);
    if (response.status === 401) {
      await response.body?.cancel();
      response = await send(url, options, await getToken(token));
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Google Drive request failed (HTTP ${response.status}).`);
    }
    return response;
  }

  function listURL(query, pageToken) {
    const params = new URLSearchParams({
      spaces: "appDataFolder",
      q: `trashed = false and ${query}`,
      fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
      pageSize: "1000",
    });
    if (pageToken) params.set("pageToken", pageToken);
    return `${DRIVE}/files?${params}`;
  }

  async function list(query, signal) {
    const files = [];
    let pageToken;
    do {
      const page = await (await request(listURL(query, pageToken), { signal })).json();
      if (page.incompleteSearch) throw new Error("Google Drive returned an incomplete attachment search. Try syncing again.");
      for (const file of page.files ?? []) files.push(file);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  }

  async function find(userId, key, signal) {
    return selectArchive(await list(`name = '${archiveName(userId, key)}'`, signal));
  }

  async function inventory(userId, signal) {
    const prefix = archiveName(userId, "00000000").slice(0, -12);
    const byKey = new Map();
    for (const file of await list(`name contains '${prefix}'`, signal)) {
      if (!file.name?.startsWith(prefix)) continue;
      const suffix = file.name.slice(prefix.length);
      if (!/^[A-Z0-9]{8}\.zip$/.test(suffix)) continue;
      const key = suffix.slice(0, 8);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(file);
    }
    return new Map(Array.from(byKey, ([key, files]) => [key, selectArchive(files)]));
  }

  async function upload(userId, key, file, { hash, mtime }, signal) {
    if (!MD5.test(hash ?? "") || !Number.isSafeInteger(mtime) || mtime <= 0 || !file.size) {
      throw new Error("The local attachment could not be prepared for Google Drive.");
    }
    const response = await request(`${UPLOAD}?uploadType=resumable&fields=${encodeURIComponent(FILE_FIELDS)}`, {
      method: "POST", signal,
      headers: {
        "Content-Type": "application/json",
        "X-Upload-Content-Type": ZIP_TYPE,
        "X-Upload-Content-Length": String(file.size),
      },
      body: JSON.stringify({
        name: archiveName(userId, key), parents: ["appDataFolder"], mimeType: ZIP_TYPE,
        appProperties: { format: FORMAT, hash, mtime: String(mtime) },
      }),
    });
    const location = new URL(response.headers.get("Location") ?? "");
    if (!["https://www.googleapis.com", "https://content.googleapis.com"].includes(location.origin) ||
        location.pathname !== "/upload/drive/v3/files" || location.username || location.password ||
        !location.searchParams.get("upload_id")) {
      throw new Error("Google Drive did not return a valid upload URL.");
    }
    const result = await request(location.href, {
      method: "PUT", signal,
      headers: { "Content-Type": ZIP_TYPE, "Content-Range": `bytes 0-${file.size - 1}/${file.size}` },
      body: file,
    });
    return selectArchive([await result.json()]);
  }

  return {
    find, inventory, upload,
    async identify(token, signal) {
      const response = await send(`${DRIVE}/about?fields=user(permissionId,emailAddress)`, { signal }, token);
      if (!response.ok) throw new Error(`Google Drive account verification failed (HTTP ${response.status}).`);
      const { user } = await response.json();
      if (!user?.permissionId) throw new Error("Google Drive did not identify the authorized account.");
      return user;
    },
    async verify() {
      const response = await request(`${DRIVE}/files?spaces=appDataFolder&pageSize=1&fields=files(id)`);
      await response.body?.cancel();
    },
    async download(id, signal) {
      if (!/^[\w-]+$/.test(id)) throw new Error("Google Drive did not return a valid file ID.");
      return request(`${DRIVE}/files/${id}?alt=media`, { signal });
    },
  };
}
