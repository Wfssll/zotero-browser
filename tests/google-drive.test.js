const assert = require("node:assert/strict");
const { test } = require("node:test");

const api = import("../content/google-drive/api.sys.mjs");
const oauth = import("../content/google-drive/oauth.sys.mjs");
const HASH = "a".repeat(32);
const CHECKSUM = "b".repeat(32);

function archive(id, date) {
  return {
    id, createdTime: date, md5Checksum: CHECKSUM,
    appProperties: { format: "zotero-browser-v1", hash: HASH, mtime: "1795840000000" },
  };
}

test("the Drive API searches only this account's attachment name and follows pagination after a token refresh", async () => {
  const { createDriveAPI } = await api;
  const dates = ["2026-11-28T05:00:00Z", "2026-11-28T06:00:00Z"];
  const requests = [];
  const tokens = [];
  let token = "expired";
  const drive = createDriveAPI({
    getToken: async rejectedToken => {
      tokens.push(rejectedToken);
      if (rejectedToken) token = "fresh";
      return token;
    },
    fetchHTTP: async (url, options) => {
      const query = new URL(url).searchParams;
      requests.push(query);
      assert.equal(query.get("spaces"), "appDataFolder");
      assert.match(query.get("q"), /name = 'zotero-browser-987-ABCD1234.zip'/);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      if (options.headers.Authorization === "Bearer expired") return new Response(null, { status: 401 });
      return query.has("pageToken")
        ? Response.json({ files: [archive("new", dates[1])] })
        : Response.json({ files: [archive("old", dates[0])], nextPageToken: "page-two" });
    },
  });
  assert.equal((await drive.find(987, "ABCD1234")).id, "new");
  assert.deepEqual(tokens, [undefined, "expired", undefined]);
  assert.equal(requests.at(-1).get("pageToken"), "page-two");
  await assert.rejects(drive.find(987, "bad'query"), /valid attachment key/);
});

test("Drive archive metadata is validated and simultaneous archives select one consistently", async () => {
  const { selectArchive } = await api;
  const a = archive("first", "2026-11-28T05:00:00Z");
  const b = archive("second", a.createdTime);
  assert.equal(selectArchive([a, b]).id, "second");
  assert.equal(selectArchive([b, a]).id, "second");
  assert.equal(selectArchive([]), null);
  assert.throws(() => selectArchive([{ ...a, md5Checksum: "" }]), /invalid metadata/);
});

test("uploads create a new application-data archive and never forward a token to a foreign upload URL", async () => {
  const { createDriveAPI } = await api;
  const media = new Blob(["zip data"]);
  const metadata = { hash: HASH, mtime: 1795840000000 };
  let calls = 0;
  let foreign = true;
  const drive = createDriveAPI({
    getToken: async () => "token",
    fetchHTTP: async (url, options) => {
      calls++;
      const target = new URL(url);
      assert.equal(target.hostname, "www.googleapis.com");
      if (options.method === "POST") {
        const data = JSON.parse(options.body);
        assert.deepEqual(data.parents, ["appDataFolder"]);
        assert.equal(data.name, "zotero-browser-987-ABCD1234.zip");
        assert.equal(data.appProperties.hash, HASH);
        const host = foreign ? "example.invalid" : "www.googleapis.com";
        return new Response(null, { headers: { Location: `https://${host}/upload/drive/v3/files?upload_id=abc` } });
      }
      assert.equal(options.method, "PUT");
      assert.equal(options.headers["Content-Range"], "bytes 0-7/8");
      assert.equal(options.body, media);
      return Response.json(archive("uploaded", "2026-11-28T05:00:00Z"));
    },
  });
  await assert.rejects(drive.upload(987, "ABCD1234", media, metadata), /valid upload URL/);
  assert.equal(calls, 1);
  foreign = false;
  assert.equal((await drive.upload(987, "ABCD1234", media, metadata)).id, "uploaded");
  assert.equal(calls, 3);
});

test("OAuth accepts a Desktop app credential file and rejects a web-client file", async () => {
  const { parseDesktopClient } = await oauth;
  const client = { client_id: "app.apps.googleusercontent.com", client_secret: "test-only" };
  assert.deepEqual(parseDesktopClient(JSON.stringify({ installed: client })), {
    clientId: client.client_id, clientSecret: client.client_secret,
  });
  assert.throws(() => parseDesktopClient(JSON.stringify({ web: client })), /Desktop app/);
  assert.throws(() => parseDesktopClient("invalid JSON"), /Desktop app/);
});

test("dual-cloud inventory isolates the Zotero account and coalesces multiple versions of each attachment", async () => {
  const { createDriveAPI } = await api;
  const files = [
    { ...archive("old", "2026-11-28T05:00:00Z"), name: "zotero-browser-987-ABCD1234.zip" },
    { ...archive("new", "2026-11-28T06:00:00Z"), name: "zotero-browser-987-ABCD1234.zip" },
    { ...archive("other", "2026-11-28T06:00:00Z"), name: "zotero-browser-9870-ABCD1234.zip" },
  ];
  const drive = createDriveAPI({
    getToken: async () => "mock",
    fetchHTTP: async url => {
      assert.match(new URL(url).searchParams.get("q"), /name contains 'zotero-browser-987-'/);
      return Response.json({ files });
    },
  });
  const inventory = await drive.inventory(987);
  assert.deepEqual([...inventory.keys()], ["ABCD1234"]);
  assert.equal(inventory.get("ABCD1234").id, "new");
});

test("a configured WebDAV stays primary, while Drive-only users keep their original route", async () => {
  const { createGoogleDriveSync } = await import("../content/google-drive/sync.sys.mjs");
  const settings = new Map([
    ["extensions.zotero-browser.googleDriveUser", "987"],
    ["sync.storage.enabled", true],
    ["sync.storage.protocol", "webdav"],
    ["sync.storage.url", "pan.cstcloud.cn/DAV/test"],
  ]);
  const events = [];
  class WebDAV {
    mode = "webdav";
    uploadFile() { events.push("webdav upload"); }
    async downloadFile() { events.push("webdav download"); return {}; }
  }
  class Engine {
    async start() { events.push("native engine"); return {}; }
    stop() {}
  }
  const webdav = new WebDAV();
  const item = {
    getFilePath: () => "/attachment",
    getFilePathAsync: async () => "/attachment",
  };
  const local = {
    getModeForLibrary: id => id === 1 ? "webdav" : "zfs",
    getEnabledForLibrary: () => true,
    getClassForLibrary: () => WebDAV,
    resetAllSyncStates: async () => { events.push("reset"); },
  };
  const runner = { getStorageController: () => webdav };
  const Zotero = {
    Users: { getCurrentUserID: () => 987 },
    Libraries: { userLibraryID: 1 },
    Prefs: { get: key => settings.get(key), set: (key, value) => settings.set(key, value) },
    Sync: { Runner: runner, Storage: { Local: local, Engine, Utilities: { getItemFromRequest: () => item } } },
    logError() {},
  };
  let mirrorError;
  const service = createGoogleDriveSync(Zotero, { logins: { findLogins: () => [] } }, () => {
    throw Error("No credentials");
  });
  try {
    assert.equal(service.mode(), "dual");
    assert.equal(runner.getStorageController("webdav"), webdav);
    assert.equal(runner.getStorageController("zfs", { libraryID: 2 }), webdav);
    const dual = runner.getStorageController("webdav", { libraryID: 1 });
    assert.equal(dual.mode, "webdav");
    dual.uploadFile();
    await dual.downloadFile({ isRunning: () => true });
    assert.deepEqual(events, ["webdav upload", "webdav download"]);
    const engine = new Engine();
    engine.libraryID = 1;
    engine.onError = error => { mirrorError = error; };
    await engine.start();
    await engine.start();
    assert.deepEqual(events.slice(2), ["reset", "native engine", "native engine"]);
    assert.match(mirrorError.message, /Google Drive mirror/);
    assert.ok(new (local.getClassForLibrary(1))() instanceof WebDAV);

    settings.set("sync.storage.enabled", false);
    assert.equal(service.mode(), "drive");
    assert.equal(runner.getStorageController("webdav", { libraryID: 1 }).mode, "google-drive");
  } finally {
    service.stop();
  }
  assert.equal(runner.getStorageController("webdav", { libraryID: 1 }), webdav);
});

test("Digest WebDAV downloads delegate authentication negotiation to Gecko", async () => {
  const { createGoogleDriveSync } = await import("../content/google-drive/sync.sys.mjs");
  const values = new Map([
    ["extensions.zotero-browser.googleDriveUser", "987"],
    ["sync.storage.enabled", true],
    ["sync.storage.protocol", "webdav"],
    ["sync.storage.url", "pan.cstcloud.cn/DAV/test"],
  ]);
  let exists = false;
  let calls = 0;
  const item = {
    key: "ABCD1234", isStoredFileAttachment: () => true,
    getFilePath: () => "/test/a", getFilePathAsync: async () => exists && "/test/a",
    attachmentModificationTime: false,
  };
  const zip = "https://user:placeholder@pan.cstcloud.cn/ABCD1234.zip";
  function uri(spec, query = "") {
    return { spec, query, mutate: () => ({ setQuery: value => ({ finalize: () => uri(spec, value) }) }) };
  }
  class WebDAV {
    _digestParams = {};
    _getStorageFileMetadata() {
      assert.deepEqual(this._getAuthorizationHeaders(), {});
      assert.match(this._getItemPropertyURI(item).query, /^zotero_check=[0-9a-f-]+$/);
      return { mtime: 123, md5: HASH };
    }
    _getItemPropertyURI() { return uri(zip.replace(".zip", ".prop")); }
    _getItemURI() { return uri(zip); }
    _setStorageFileMetadata() {
      const metadata = this._getItemPropertyURI(item);
      assert.equal(metadata.spec, zip.replace(".zip", ".prop"));
      assert.match(metadata.query, /^zotero_write=[0-9a-f-]+$/);
    }
    uploadFile() {
      assert.deepEqual(this._getAuthorizationHeaders(), {});
      const archive = this._getItemURI(item);
      assert.equal(archive.spec, zip);
      assert.match(archive.query, /^zotero_write=[0-9a-f-]+$/);
      assert.equal(this._getItemPropertyURI(item).query, "");
      this._getStorageFileMetadata(item);
      this._setStorageFileMetadata(item);
      return { remoteChanges: true };
    }
    _getAuthorizationHeaders(method, input) {
      assert.equal(method, "GET");
      assert.equal(input, uri);
      return { Authorization: "Digest test" };
    }
    downloadFile() { assert.fail("The Basic-only native GET should not run for Digest"); }
  }
  class Engine { start() {} stop() {} }
  const webdav = new WebDAV();
  const runner = { getStorageController: () => webdav };
  const Local = {
    getModeForLibrary: () => "webdav", getClassForLibrary: () => WebDAV, getEnabledForLibrary: () => true,
    async processDownload({ item: candidate, md5, mtime, compressed }) {
      assert.equal(candidate, item);
      assert.deepEqual({ md5, mtime, compressed }, { md5: HASH, mtime: 123, compressed: true });
      exists = true;
      return { localChanges: true };
    },
  };
  const Zotero = {
    Users: { getCurrentUserID: () => 987 }, Libraries: { userLibraryID: 1 },
    Prefs: { get: key => values.get(key) },
    Sync: { Runner: runner, Storage: { Local, Engine, Utilities: { getItemFromRequest: () => item } } },
    getTempDirectory: () => ({ path: "/test" }),
    HTTP: {
      async request(method, input, opts) {
        calls++;
        assert.equal(method, "GET");
        assert.equal(input.spec, zip);
        assert.match(input.query, /^zotero_check=[0-9a-f-]+$/);
        assert.equal(opts.responseType, "blob");
        assert.equal(opts.headers, undefined);
        opts.requestObserver({ channel: {} });
        return { status: 200, response: new Blob(["archive"]) };
      },
    },
  };
  const before = { IOUtils: globalThis.IOUtils, PathUtils: globalThis.PathUtils };
  globalThis.IOUtils = { remove: async () => {}, write: async () => {} };
  globalThis.PathUtils = { join: (...parts) => parts.join("/") };
  const service = createGoogleDriveSync(Zotero, {}, () => assert.fail("Drive fallback is unnecessary"));
  try {
    const request = { name: "1/ABCD1234", libraryID: 1, isRunning: () => true, setChannel() {}, onProgress() {} };
    const controller = runner.getStorageController("webdav", { libraryID: 1 });
    assert.deepEqual(await controller.downloadFile(request), { localChanges: true });
    assert.deepEqual(await controller.uploadFile(request), { remoteChanges: true });
    assert.equal(calls, 1);
  } finally {
    service.stop();
    Object.assign(globalThis, before);
  }
});
