import { createDriveAPI } from "./api.sys.mjs";
import { createOAuth, openLoopbackCallback, parseDesktopClient } from "./oauth.sys.mjs";

const ENABLED_FOR = "extensions.zotero-browser.googleDriveUser";
const ROUTE_PREF = "extensions.zotero-browser.googleDriveRoute";
export const PANE_ID = "zotero-browser-google-drive";
let currentService;
export const getGoogleDriveSync = () => currentService;

export function createGoogleDriveSync(Zotero, Services, fetchHTTP = fetch) {
  const { Local: local, Result, Utilities } = Zotero.Sync.Storage;
  const runner = Zotero.Sync.Runner;
  const oauth = createOAuth({ Services, launchURL: url => Zotero.launchURL(url), openCallback: openLoopbackCallback, fetchHTTP });
  const drive = createDriveAPI({ getToken: oauth.getToken, fetchHTTP });
  const operations = new Map();
  const pending = new Set();
  let switching = false;
  let active = true;
  let mirrorStatus = null;
  const tr = (zh, en) => Zotero.locale?.startsWith("zh") ? zh : en;

  function userId() {
    return String(Zotero.Users.getCurrentUserID() || "");
  }

  function enabled(libraryID = Zotero.Libraries.userLibraryID) {
    return active && libraryID === Zotero.Libraries.userLibraryID &&
      !!userId() && Zotero.Prefs.get(ENABLED_FOR, true) === userId();
  }

  function webdavConfigured() {
    return Zotero.Prefs.get("sync.storage.enabled") &&
      Zotero.Prefs.get("sync.storage.protocol") === "webdav" &&
      Boolean(Zotero.Prefs.get("sync.storage.url")?.trim());
  }

  function mode() {
    if (!enabled()) return webdavConfigured() ? "webdav" : "off";
    return webdavConfigured() ? "dual" : "drive";
  }

  function routeKey() {
    return webdavConfigured()
      ? JSON.stringify([userId(), Zotero.Prefs.get("sync.storage.scheme"), Zotero.Prefs.get("sync.storage.url")])
      : userId() + ":drive";
  }

  function isCSTCloud() {
    return Zotero.Prefs.get("sync.storage.url")?.split("/")[0]?.toLowerCase() === "pan.cstcloud.cn";
  }

  function webdavLabel() {
    return isCSTCloud() ? tr("科技云盘", "CSTCloud") : "WebDAV";
  }

  function withAttachment(request, action) {
    const stop = new AbortController();
    const key = request.name;
    request.setChannel({ isPending: () => !stop.signal.aborted, cancel: () => stop.abort() });
    pending.add(stop);
    const previous = operations.get(key);
    const promise = (async () => {
      if (previous) await previous.catch(() => {});
      stop.signal.throwIfAborted();
      if (!enabled(request.libraryID)) throw new Error("Google Drive sync is no longer enabled for this library.");
      if (switching) throw new Error("The Google Drive sync setting is changing. Try syncing again.");
      const item = Utilities.getItemFromRequest(request);
      if (!item?.isStoredFileAttachment()) throw new Error("Google Drive sync could not find the stored attachment.");
      const account = userId();
      return action(item, account, stop.signal);
    })().finally(() => {
      pending.delete(stop);
      if (operations.get(key) === promise) operations.delete(key);
      request.setChannel(false);
    });
    operations.set(key, promise);
    return promise;
  }

  async function markSynced(item, remote, upload) {
    item.attachmentSyncedModificationTime = remote.mtime;
    item.attachmentSyncedHash = remote.hash;
    item.attachmentSyncState = "in_sync";
    await item.saveTx({ skipAll: true });
    if (upload) await item.updateSynced(false);
    return new Result({ localChanges: true, remoteChanges: upload, syncRequired: upload });
  }

  async function markConflict(item) {
    item.attachmentSyncState = "in_conflict";
    await item.saveTx({ skipAll: true });
    return new Result({ localChanges: true, fileSyncRequired: true });
  }

  async function uploadFile(request, item, account, signal) {
    const hash = await item.attachmentHash;
    const mtime = await item.attachmentModificationTime;
    const remote = await drive.find(account, item.key, signal);
    signal.throwIfAborted();
    if (remote && remote.hash === hash && remote.mtime === mtime) {
      return markSynced(item, remote, true);
    }
    const forced = item.attachmentSyncState === local.SYNC_STATE_FORCE_UPLOAD;
    if (remote && remote.hash !== hash && remote.hash !== item.attachmentSyncedHash && !forced) {
      return markConflict(item);
    }

    const uploaded = await writeArchive(request, item, account, signal, hash, mtime, async () => {
      // Recheck after compression to avoid racing another device's upload.
      const latest = await drive.find(account, item.key, signal);
      if (latest && latest.hash === hash && latest.mtime === mtime) return { archive: latest };
      if (latest && latest.hash !== hash && latest.hash !== remote?.hash) return { conflict: true };
      return {};
    });
    if (uploaded?.conflict) return markConflict(item);
    if (!uploaded) return new Result();
    const verified = await drive.find(account, item.key, signal);
    if (verified?.hash !== hash && verified?.createdAt >= uploaded.archive.createdAt) return markConflict(item);
    return markSynced(item, uploaded.archive, true);
  }

  async function writeArchive(request, item, account, signal, hash, mtime, recheck) {
    const archivePath = PathUtils.join(Zotero.getTempDirectory().path, item.key + ".zip");
    await IOUtils.remove(archivePath, { ignoreAbsent: true });
    try {
      if (!(await Utilities.createUploadFile(request))) return null;
      const archiveHash = await Zotero.Utilities.Internal.md5Async(archivePath);
      if (hash !== await item.attachmentHash || mtime !== await item.attachmentModificationTime) {
        throw new Error(tr("附件在打包时有变动，请重新同步。", "An attachment changed while it was being prepared. Sync again."));
      }
      if (recheck) {
        const decision = await recheck();
        if (decision.archive || decision.conflict) return decision;
      }
      signal.throwIfAborted();
      const file = await File.createFromFileName(archivePath);
      const archive = await drive.upload(account, item.key, file, { hash, mtime }, signal);
      if (archive.archiveHash !== archiveHash || archive.hash !== hash || archive.mtime !== mtime) {
        throw new Error(tr("Google Drive 返回的附件校验值不一致。", "Google Drive returned a different checksum or metadata for the uploaded attachment."));
      }
      request.onProgress(file.size, file.size);
      signal.throwIfAborted();
      return { archive };
    } finally {
      await IOUtils.remove(archivePath, { ignoreAbsent: true });
    }
  }

  async function streamDownload(response, request, path, signal) {
    const reader = response.body.getReader();
    const total = Number(response.headers.get("Content-Length")) || 0;
    let saved = 0;
    try {
      await IOUtils.write(path, new Uint8Array());
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        signal.throwIfAborted();
        await IOUtils.write(path, value, { mode: "append" });
        saved += value.byteLength;
        if (total) request.onProgress(saved, total);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  async function downloadFile(request, item, account, signal, fallback = false) {
    if (!item.getFilePath()) return new Result();
    const remote = await drive.find(account, item.key, signal);
    signal.throwIfAborted();
    const hash = await item.attachmentHash;
    const mtime = await item.attachmentModificationTime;
    if (fallback && (!remote || (item.attachmentSyncedHash && remote.hash !== item.attachmentSyncedHash))) {
      return null;
    }
    if (!remote) {
      if (!hash) {
        if (request.engine) return new Result();
        throw new Error(tr(
          "本机和 Google Drive 都缺少该附件。请从保有原文件的设备同步，或启用已配置的 WebDAV。",
          "This attachment is missing locally and in Google Drive. Sync it from a device with a copy or enable the configured WebDAV storage."
        ));
      }
      if (item.attachmentSyncState !== local.SYNC_STATE_FORCE_DOWNLOAD) {
        item.attachmentSyncState = "to_upload";
        await item.saveTx({ skipAll: true });
        return new Result({ localChanges: true, fileSyncRequired: true });
      }
      throw new Error("This attachment is missing in Google Drive. The local copy was kept.");
    }

    if (hash === remote.hash && mtime === remote.mtime) return markSynced(item, remote, false);
    const forced = item.attachmentSyncState === local.SYNC_STATE_FORCE_DOWNLOAD;
    if (hash && hash !== remote.hash && hash !== item.attachmentSyncedHash && !forced) {
      return markConflict(item);
    }

    const path = PathUtils.join(Zotero.getTempDirectory().path, item.key + ".tmp");
    try {
      await streamDownload(await drive.download(remote.id, signal), request, path, signal);
      if (await Zotero.Utilities.Internal.md5Async(path) !== remote.archiveHash) {
        throw new Error("The Google Drive attachment archive failed its checksum. The local file was kept.");
      }
      signal.throwIfAborted();
      const currentHash = await item.attachmentHash;
      if (currentHash && currentHash !== hash && currentHash !== remote.hash) {
        return markConflict(item);
      }
      const result = await local.processDownload({ item, md5: remote.hash, mtime: remote.mtime, compressed: true });
      if (!fallback || !result.localChanges) return result;
      // WebDAV missed this file. Restore the primary copy on the next native upload.
      item.attachmentSyncState = "to_upload";
      await item.saveTx({ skipAll: true });
      return new Result({ localChanges: true, fileSyncRequired: Boolean(request.engine) });
    } finally {
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  }

  class GoogleDriveController {
    name = "Google Drive";
    mode = "google-drive";

    // An expired authorization is reported by the transfer so on-demand
    // downloads show the same actionable error as a regular sync.
    get verified() { return true; }

    uploadFile(request) {
      return withAttachment(request, (...args) => uploadFile(request, ...args));
    }

    downloadFile(request) {
      return withAttachment(request, (...args) => downloadFile(request, ...args));
    }

    // Drive app storage cannot trash files. Keep archives and the native
    // deletion log so a previously configured WebDAV backend retains it.
    async purgeDeletedStorageFiles() {}
  }

  let digestQueue = Promise.resolve();

  function runDigestTransfer(native, request, transfer) {
    const result = digestQueue.catch(() => {}).then(async () => {
      if (!request.isRunning()) return new Result();
      try {
        return await transfer();
      } catch (error) {
        if (!request.isRunning() ||
            (Number(error.status) !== 401 && !/\bHTTP\s+401\b/i.test(error.message))) throw error;
        // A stale/replayed Digest challenge can fail even with working credentials.
        native.clearCachedCredentials();
        await native.cacheCredentials();
        if (!request.isRunning()) return new Result();
        return transfer();
      }
    });
    digestQueue = result;
    return result;
  }

  function freshCSTCloudURI(uri, write = false) {
    const parameter = write ? "zotero_write" : "zotero_check";
    return uri.mutate().setQuery(parameter + "=" + crypto.randomUUID()).finalize();
  }

  function withFreshPropertyURI(controller, write = false) {
    return Object.create(controller, {
      _getItemPropertyURI: {
        value: item => freshCSTCloudURI(controller._getItemPropertyURI(item), write),
      },
    });
  }

  function negotiateDigest(native, upload = false) {
    const controller = Object.create(native, {
      _getAuthorizationHeaders: { value: () => ({}) },
    });
    if (!isCSTCloud()) return controller;

    // Keep using the stored credentials and the same archive path. CSTCloud
    // can reject an old request URL while accepting the new query URL.
    controller._getStorageFileMetadata = function (item, request) {
      return native._getStorageFileMetadata.call(withFreshPropertyURI(this), item, request);
    };
    if (upload) {
      controller._getItemURI = item => freshCSTCloudURI(native._getItemURI(item), true);
      controller._setStorageFileMetadata = function (item) {
        return native._setStorageFileMetadata.call(withFreshPropertyURI(this, true), item);
      };
    }
    return controller;
  }

  async function downloadDigestAttachment(native, request, item, signal) {
    // Let Gecko negotiate a new Digest challenge instead of replaying a shared nonce
    // across concurrent requests. The response body is a Blob, streamed to disk below.
    const metadata = await negotiateDigest(native)._getStorageFileMetadata(item, request);
    signal.throwIfAborted();
    if (!metadata) return null;
    if (metadata.mtime === await item.attachmentModificationTime && await item.getFilePathAsync()) {
      return markSynced(item, { mtime: metadata.mtime, hash: metadata.md5 || await item.attachmentHash }, false);
    }

    const archiveURI = native._getItemURI(item);
    const uri = isCSTCloud() ? freshCSTCloudURI(archiveURI) : archiveURI;
    const path = PathUtils.join(Zotero.getTempDirectory().path, item.key + ".tmp");
    try {
      const response = await Zotero.HTTP.request("GET", uri, {
        responseType: "blob", successCodes: [200, 404], noCache: true,
        errorDelayIntervals: native.ERROR_DELAY_INTERVALS, errorDelayMax: native.ERROR_DELAY_MAX,
        requestObserver: xhr => request.setChannel(xhr.channel),
      });
      signal.throwIfAborted();
      if (response.status === 404) return null;
      const archive = response.response;
      await streamDownload(new Response(archive, {
        headers: { "Content-Length": String(archive.size) },
      }), request, path, signal);
      signal.throwIfAborted();
      return await local.processDownload({ item, mtime: metadata.mtime, md5: metadata.md5, compressed: true });
    } finally {
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  }

  async function downloadWithFallback(native, request, args, original = native.downloadFile.bind(native)) {
    const item = Utilities.getItemFromRequest(request);
    let result, primaryError;
    try {
      // Zotero 10's streamed WebDAV GET assembles a Basic header from the URI.
      // Digest servers need a fresh header computed for this archive's path.
      if (!native._digestParams && item?.getFilePath()) await native.cacheCredentials?.();
      if (native._digestParams && item?.getFilePath()) {
        result = await runDigestTransfer(native, request, () =>
          withAttachment(request, (current, account, signal) =>
            downloadDigestAttachment(native, request, current, signal)));
      } else {
        result = await original(request, ...args);
      }
    } catch (error) {
      if (!request.isRunning() || request.isFinished() ||
          Zotero.HTTP?.CancelledException && error instanceof Zotero.HTTP.CancelledException) throw error;
      primaryError = error;
    }
    if (!request.isRunning() || !item?.getFilePath() || await item.getFilePathAsync()) {
      if (primaryError) throw primaryError;
      return result || new Result();
    }

    let restored;
    try {
      restored = await withAttachment(request, (...fields) => downloadFile(request, ...fields, true));
    } catch (error) {
      if (!request.engine) throw primaryError || error;
      if (primaryError) throw primaryError;
      Zotero.logError(error);
    }
    if (restored) return restored;
    if (primaryError) throw primaryError;
    if (request.engine) {
      if (!result) {
        item.attachmentSyncState = "in_sync";
        await item.saveTx({ skipAll: true });
      }
      return result || new Result();
    }
    throw new Error(tr(
      "两边云盘暂时都没有可恢复的附件副本。请从保有原文件的设备重新同步。",
      "Neither cloud has a recoverable copy of this attachment. Sync from a device that still has the file."
    ));
  }

  async function mirrorLibrary(engine, signal) {
    const libraryID = engine.libraryID;
    const account = userId();
    const archives = await drive.inventory(account, signal);
    const ids = await Zotero.DB.columnQueryAsync(
      "SELECT itemID FROM itemAttachments JOIN items USING(itemID) " +
      "WHERE libraryID=? AND linkMode IN (?,?,?) AND substr(path, 1, 8)=? " +
      "AND NOT EXISTS (SELECT 1 FROM deletedItems WHERE deletedItems.itemID=items.itemID)",
      [libraryID, Zotero.Attachments.LINK_MODE_IMPORTED_FILE,
        Zotero.Attachments.LINK_MODE_IMPORTED_URL, Zotero.Attachments.LINK_MODE_EMBEDDED_IMAGE, "storage:"]
    );
    const items = await Zotero.Items.getAsync(ids);
    const stats = { running: true, total: ids.length, checked: 0, mirrored: 0, uploaded: 0, missing: 0, failed: 0 };
    mirrorStatus = stats;
    engine.setStatus?.(tr("正在同步 Google Drive 附件副本", "Syncing attachment copies to Google Drive"));
    const queue = items.values();
    let firstError;
    async function worker() {
      for (const item of queue) {
        signal.throwIfAborted();
        if (!enabled(libraryID) || !webdavConfigured() || account !== userId()) return;
        try {
          const remote = archives.get(item.key);
          const hash = item.attachmentSyncedHash;
          const mtime = item.attachmentSyncedModificationTime;
          if (remote && remote.hash === hash && remote.mtime === mtime) {
            stats.mirrored++;
          } else if (!(await item.getFilePathAsync())) {
            if (!remote) stats.missing++;
          } else if (item.attachmentSyncState === local.SYNC_STATE_IN_SYNC && hash) {
            const actualMtime = await item.attachmentModificationTime;
            if (remote && remote.hash === hash && remote.mtime === actualMtime) {
              stats.mirrored++;
              continue;
            }
            if (hash !== await item.attachmentHash) continue;
            const request = { name: item.libraryKey, libraryID, setChannel() {}, onProgress() {} };
            const uploaded = await withAttachment(request, async (current, user, itemSignal) => {
              if (current.attachmentSyncState !== local.SYNC_STATE_IN_SYNC ||
                  hash !== current.attachmentSyncedHash || hash !== await current.attachmentHash) return null;
              return writeArchive(request, current, user, itemSignal, hash, await current.attachmentModificationTime);
            });
            if (uploaded) {
              stats.uploaded++;
              stats.mirrored++;
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          firstError ??= error;
          stats.failed++;
        } finally {
          stats.checked++;
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: 3 }, worker));
      if (firstError) throw firstError;
    } finally {
      stats.running = false;
    }
  }

  const controller = new GoogleDriveController();
  const hooks = [];
  function hook(target, property, replacement) {
    const original = target[property];
    const method = function (...args) { return replacement.call(this, original.bind(this), ...args); };
    target[property] = method;
    hooks.push(() => { if (target[property] === method) target[property] = original; });
  }

  // Zotero's data-sync engine and deletion notifier use the WebDAV mode string
  // for external storage metadata. Explicit WebDAV requests from Preferences
  // still get the real WebDAV controller and credentials.
  hook(local, "getModeForLibrary", (original, id) => {
    if (switching && id === Zotero.Libraries.userLibraryID) {
      throw new Error("The Google Drive sync setting is changing. Try syncing again.");
    }
    return enabled(id) ? "webdav" : original(id);
  });
  hook(local, "getEnabledForLibrary", (original, id) => enabled(id) || original(id));
  const wrappedControllers = new WeakMap();
  function withWebDAV(native) {
    if (!wrappedControllers.has(native)) {
      wrappedControllers.set(native, new Proxy(native, {
        get(target, property) {
          if (property === "downloadFile") {
            return (request, ...args) => downloadWithFallback(target, request, args);
          }
          if (property === "uploadFile") {
            return (request, ...args) => target._digestParams
              ? runDigestTransfer(target, request, () =>
                  target.uploadFile.call(negotiateDigest(target, true), request, ...args))
              : target.uploadFile(request, ...args);
          }
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }));
    }
    return wrappedControllers.get(native);
  }

  hook(local, "getClassForLibrary", (original, id) => {
    if (!enabled(id)) return original(id);
    if (!webdavConfigured()) return GoogleDriveController;
    const WebDAV = original(id);
    return class extends WebDAV {
      downloadFile(request, ...args) {
        return downloadWithFallback(this, request, args, super.downloadFile.bind(this));
      }
    };
  });
  hook(runner, "getStorageController", (original, mode, options) => {
    if (!options?.libraryID || !enabled(options.libraryID)) return original(mode, options);
    return webdavConfigured() ? withWebDAV(original("webdav", options)) : controller;
  });
  const activeMirrors = new WeakMap();
  const { Engine } = Zotero.Sync.Storage;
  hook(Engine.prototype, "start", async function (original) {
    if (!enabled(this.libraryID)) return original();
    const route = routeKey();
    if (Zotero.Prefs.get(ROUTE_PREF, true) !== route) {
      await local.resetAllSyncStates(this.libraryID);
      Zotero.Prefs.set(ROUTE_PREF, route, true);
    }
    const result = await original();
    if (!result || result.fileSyncRequired || !webdavConfigured()) return result;

    const mirror = new AbortController();
    pending.add(mirror);
    activeMirrors.set(this, mirror);
    try {
      await mirrorLibrary(this, mirror.signal);
    } catch (error) {
      if (!mirror.signal.aborted) {
        Zotero.logError(error);
        this.onError(new Error(tr("Google Drive 副本同步遇到问题：", "Google Drive mirror sync encountered a problem: ") + error.message));
      }
    } finally {
      activeMirrors.delete(this);
      pending.delete(mirror);
    }
    return result;
  });
  hook(Engine.prototype, "stop", function (original, ...args) {
    if (activeMirrors.has(this)) {
      for (const stop of pending) stop.abort();
    }
    return original(...args);
  });

  function requireIdle() {
    if (switching || runner.syncInProgress || pending.size) {
      throw new Error("Wait for the current Zotero sync to finish before changing storage settings.");
    }
  }

  async function changeEnabled(value) {
    requireIdle();
    if (value === enabled()) return;
    if (value && (!userId() || !(await Zotero.Sync.Data.Local.getAPIKey()))) {
      throw new Error("Sign in to Zotero and sync once before enabling Google Drive.");
    }
    requireIdle();
    switching = true;
    try {
      if (value) await drive.verify();
      if (runner.syncInProgress) throw new Error("Zotero is syncing. Try again after it finishes.");
      await local.resetAllSyncStates(Zotero.Libraries.userLibraryID);
      if (value) {
        Zotero.Prefs.set(ENABLED_FOR, userId(), true);
        Zotero.Prefs.set(ROUTE_PREF, routeKey(), true);
      } else {
        Zotero.Prefs.clear(ENABLED_FOR, true);
        Zotero.Prefs.clear(ROUTE_PREF, true);
      }
      mirrorStatus = null;
    } finally {
      switching = false;
    }
  }

  const service = {
    account: oauth.account,
    enabled,
    mode, webdavLabel,
    mirrorStatus: () => mirrorStatus && { ...mirrorStatus },
    syncNow() {
      requireIdle();
      return runner.sync({ background: false });
    },
    connect: json => oauth.authorize(parseDesktopClient(json), drive.identify),
    verify: drive.verify,
    changeEnabled,
    async disconnect() {
      await changeEnabled(false);
      await oauth.disconnect();
    },
    stop() {
      active = false;
      oauth.stop();
      for (const stop of pending) stop.abort();
      for (const restore of hooks.reverse()) restore();
      if (currentService === service) currentService = null;
    },
  };
  currentService = service;
  return service;
}
