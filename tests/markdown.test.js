const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { isMarkdownFile, getMarkdownURL } = require("../content/markdown/file-type.sys.mjs");
const { createDocumentActions } = require("../content/attachment-viewers.sys.mjs");
const { installMarkdownItemIcons } = require("../content/markdown/library-icons.sys.mjs");
const { createMarkdownImageSet, importMarkdownWithImages, relativeMarkdownImage } = require("../content/markdown/image-assets.sys.mjs");

const { createMarkdownRenderer } = vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, "../content/markdown/document-render.js"), "utf8") + "\n({ createMarkdownRenderer })",
  { URL }
);
const render = createMarkdownRenderer(
  require("../content/markdown/vendor/markdown-it/markdown-it.min.js"),
  require("../content/markdown/vendor/tex/cdn.umd.js").tex,
  require("../content/markdown/vendor/katex/katex.min.js")
);

test("recognizes Markdown paths and attachment MIME types", () => {
  assert.ok(isMarkdownFile("笔记.MD", "application/octet-stream"));
  assert.ok(isMarkdownFile("notes", "text/markdown; charset=UTF-8"));
  assert.ok(!isMarkdownFile("notes.md.pdf", "application/pdf"));
  assert.equal(getMarkdownURL("https://example.com/a%20b.markdown?raw=1#研究").search, "?raw=1");
  assert.ok(getMarkdownURL("file:///tmp/Notes%2EMD"));
  assert.equal(getMarkdownURL("https://example.com/?name=notes.md"), null);
  assert.equal(getMarkdownURL("resource://zotero-browser/notes.md"), null);
});

test("the item tree marks Markdown rows and their attachment indicators without replacing PDF or progress icons", () => {
  const markdown = { isFileAttachment: () => true, attachmentFilename: "Codex.MD", attachmentContentType: "text/plain" };
  const mimeOnly = { isFileAttachment: () => true, attachmentFilename: "notes", attachmentContentType: "text/markdown" };
  const pdf = { isFileAttachment: () => true, attachmentFilename: "paper.pdf", attachmentContentType: "application/pdf" };
  const parent = { isRegularItem: () => true, libraryID: 1, getBestAttachmentStateCached: () => ({ key: "MDFILE" }) };
  const refs = [markdown, mimeOnly, pdf, parent];
  class ItemTree {
    _renderCell(_index, _data, column, first) {
      const icon = { style: {}, setAttribute(name, value) { this[name] = value; } };
      return {
        icon,
        querySelector(selector) {
          if (first && selector.endsWith(".cell-icon")) return icon;
          if (column.genericAttachment && selector.includes("attachmentFile")) return icon;
          return null;
        }
      };
    }
    getRow(index) { return { ref: refs[index] }; }
  }
  const original = ItemTree.prototype._renderCell;
  let invalidations = 0;
  const win = { require: () => ItemTree, ZoteroPane: { itemsView: { tree: { invalidate: () => invalidations++ } } } };
  const dispose = installMarkdownItemIcons(win, {
    locale: "zh-CN",
    Items: { getByLibraryAndKey: (libraryID, key) => libraryID === 1 && key === "MDFILE" ? markdown : null }
  });
  const tree = new ItemTree();
  const title = { dataKey: "title" };
  const indicator = { dataKey: "hasAttachment", genericAttachment: true };
  assert.match(tree._renderCell(0, "", title, true).icon.style.background, /attachment-markdown\.svg/);
  assert.equal(tree._renderCell(1, "", title, true).icon["aria-label"], "Markdown 附件");
  assert.equal(tree._renderCell(2, "", title, true).icon.style.background, undefined);
  assert.equal(tree._renderCell(0, "", indicator, false).title, "Markdown 附件");
  assert.equal(tree._renderCell(3, "", indicator, false).title, "Markdown 附件");
  assert.equal(tree._renderCell(3, "", { dataKey: "hasAttachment" }, false).title, undefined);
  dispose();
  assert.equal(ItemTree.prototype._renderCell, original);
  assert.equal(invalidations, 2);
});

test("renders aligned tables and common LaTeX delimiters without changing code or prose", () => {
  const html = render(String.raw`# 宇宙学

| 参数 | 数值 |
| --- | ---: |
| $H_0$ | 67.4 |

取 \(\Omega_m=0.3\)；价格 \$18，原价 $20。

$$
\begin{aligned}
E &= mc^2 \\
a &= \frac{1}{2}
\end{aligned}
$$

\[\int_0^1 x\,dx\]

$$a=b$$

~~~math
\frac{a}{b}
~~~

~~~text
$don't render$ and \(x\)
~~~`);
  assert.match(html, /<h1 id="宇宙学">/);
  assert.match(html, /<th style="text-align:right">数值<\/th>/);
  assert.match(html, /<td style="text-align:right">67\.4<\/td>/);
  assert.equal((html.match(/class="katex"/g) || []).length, 6);
  assert.equal((html.match(/class="math-block"/g) || []).length, 4);
  assert.match(html, /价格 \$18，原价 \$20/);
  assert.match(html, /<pre><code class="language-text">\$don't render\$ and \\\(x\\\)/);
  assert.doesNotMatch(html, /math-error/);
});

test("escapes document HTML, resolves web assets, and leaves malformed math readable", () => {
  const html = render(String.raw`<button>Raw HTML</button>

[local](file:///tmp/note.md) [related](../related.md) ![chart](figure.png)

$\notacommand{x}$

## 研究`, "https://example.com/docs/notes.md");
  assert.match(html, /&lt;button&gt;Raw HTML/);
  assert.doesNotMatch(html, /href="file:/);
  assert.match(html, /href="https:\/\/example.com\/related.md"/);
  assert.match(html, /src="https:\/\/example.com\/docs\/figure.png"/);
  assert.match(html, /referrerpolicy="no-referrer"/);
  assert.match(html, /class="math-error"/);
  assert.match(html, /<h2 id="研究">研究/);
});

test("renders local image placeholders only for accepted Markdown image references", () => {
  const text = '![plot](<figures/第一 张.png#view>) and ![missing](files/other.jpg)\n\n'
    + '![external](https://example.org/plot.png) ![absolute](file:///tmp/image.png)\n\n'
    + '![outside](../private.png) ![reference][plot]\n\n[plot]: ./figs/ref.webp';
  const html = render(text, undefined, relativeMarkdownImage);
  assert.equal((html.match(/data-markdown-image=/g) || []).length, 3);
  assert.match(html, /alt="plot" data-markdown-image="figures\/%E7/);
  assert.match(html, /src="https:\/\/example.org\/plot.png"/);
  assert.doesNotMatch(html, /src="file:|src="\.\./);
  assert.deepEqual(relativeMarkdownImage("./figures/sub/../panel%20A.png?size=4#x"), {
    relativePath: "figures/panel A.png", type: "image/png"
  });
  for (const ref of ["..%2Fhidden.png", "./%2e%2e/hidden.png", "C:%5cimage.png", "//host/share.png", "dir/.hidden.png", "foo.svg"]) {
    assert.equal(relativeMarkdownImage(ref), null, ref);
  }
});

test("reads and bundles referenced images from a selected directory while preserving Markdown bytes and relative paths", async t => {
  const file = fs.promises;
  const root = await file.mkdtemp(path.join(require("node:os").tmpdir(), "zb-markdown-test-"));
  t.after(() => file.rm(root, { recursive: true, force: true }));
  const old = path.join(root, "old"), original = path.join(root, "original");
  const stage = path.join(root, "staging"), storage = path.join(root, "storage");
  const figure = Buffer.from("PNG data");
  await file.mkdir(path.join(original, "figures"), { recursive: true });
  await file.mkdir(old);
  await file.writeFile(path.join(original, "figures", "first figure.png"), figure);
  await file.writeFile(path.join(original, "figures", "unreferenced.png"), "unused");
  await file.symlink(path.join(original, "figures"), path.join(old, "figures"), "dir");
  const markdown = Buffer.from('\uFEFF# Plot\r\n![First](figures/first%20figure.png)\r\n');
  const lookups = [];
  const Zotero = {
    debug() {},
    logError: error => { throw error; },
    File: {
      getValidFileName: name => name,
      pathToFile: directory => ({
        path: directory,
        append(name) { this.path = path.join(this.path, name); },
        isSymlink() { return fs.lstatSync(this.path, { throwIfNoEntry: false })?.isSymbolicLink(); }
      })
    },
    Item: class {
      setField(key, value) { this[key] = value; }
      setCollections(collections) { this.collections = collections; }
      async save() { this.id = 1; }
    },
    DB: { executeTransaction: fn => fn() },
    Attachments: {
      LINK_MODE_IMPORTED_FILE: 0,
      async createTemporaryStorageDirectory() { await file.mkdir(stage); return { path: stage }; },
      getStorageDirectory: () => ({ path: storage })
    }
  };
  Object.assign(globalThis, {
    PathUtils: { join: path.join, parent: path.dirname },
    IOUtils: {
      async stat(location) {
        const state = await file.stat(location);
        return { type: state.isFile() ? "regular" : "other", size: state.size };
      },
      async read(location) { lookups.push(location); return file.readFile(location); },
      async write(location, data, options) {
        await file.writeFile(location, data, options?.mode === "create" ? { flag: "wx" } : undefined);
      },
      makeDirectory: location => file.mkdir(location, { recursive: true }),
      remove: location => file.rm(location, { recursive: true, force: true }),
      move: file.rename
    }
  });
  try {
    const set = createMarkdownImageSet(Zotero);
    const ref = "figures/first%20figure.png";
    assert.deepEqual(await set.load(old, [ref]), []);
    assert.deepEqual(lookups, []);
    const matches = await set.load(original, [ref, "./" + ref]);
    assert.equal(matches.length, 2);
    assert.equal(lookups.length, 1);
    assert.equal(set.assets.size, 1);
    const item = await importMarkdownWithImages(Zotero, {
      title: "source.md", libraryID: 2, collections: [6], contentType: "text/markdown", charset: "utf-8"
    }, markdown, set.assets);
    assert.equal(item.attachmentPath, "storage:source.md");
    assert.deepEqual(item.collections, [6]);
    assert.deepEqual(await file.readFile(path.join(storage, "source.md")), markdown);
    assert.deepEqual(await file.readdir(path.join(storage, "figures")), ["first figure.png"]);
    assert.deepEqual(await file.readFile(path.join(storage, "figures", "first figure.png")), figure);
    await assert.rejects(file.stat(stage), { code: "ENOENT" });
  } finally {
    delete globalThis.PathUtils;
    delete globalThis.IOUtils;
  }
});

function mockReaderWindow(onLoad, onClose = () => {}) {
  const entries = [{ id: "zotero-pane", type: "library" }];
  const manager = {
    selectedID: "zotero-pane",
    getState() {
      return entries.map(entry => ({ type: entry.type, selected: this.selectedID === entry.id }));
    },
    add(options) {
      const id = "tab-" + entries.length;
      entries.push({ ...options, id });
      if (options.select) this.select(id);
      return { id, container: { append: iframe => iframe.load(iframe.src) } };
    },
    select(id) { this.selectedID = id; },
    close(ids) {
      for (const id of [ids].flat()) {
        const index = entries.findIndex(entry => entry.id === id);
        entries.splice(index, 1)[0].onClose();
        if (this.selectedID === id) this.selectedID = "zotero-pane";
        onClose();
      }
    }
  };
  return {
    Zotero_Tabs: manager,
    focus() {},
    document: {
      documentElement: { append() {} },
      createElement: () => ({ remove() {} }),
      createElementNS() {
        return {
          style: {},
          setAttribute() {},
          load(url) { onLoad(url, this.markdownReaderActions); }
        };
      }
    }
  };
}

test("opens Markdown once in the native tab bar, leaves sessions restorable, and preserves PDF opening", async () => {
  const calls = [];
  const pdf = {
    id: 1, libraryID: 1, attachmentFilename: "paper.pdf", attachmentContentType: "application/pdf",
    isRegularItem: () => false, isFileAttachment: () => true, isPDFAttachment: () => true,
    getFilePathAsync: async () => "/tmp/Paper with spaces.pdf"
  };
  const markdown = {
    ...pdf, id: 2, attachmentFilename: "笔记.md", attachmentContentType: "text/plain",
    isPDFAttachment: () => false, getFilePathAsync: async () => "/tmp/笔记.md"
  };
  const parent = {
    isRegularItem: () => true, getAttachments: () => [markdown.id, pdf.id],
    getBestAttachments: async () => [markdown, pdf]
  };
  const win = mockReaderWindow((url, args) => calls.push(["reader", url, args]), () => calls.push(["close"]));
  const originalState = win.Zotero_Tabs.getState;
  const originalOpen = async (item, params) => calls.push(["native", item, params]);
  let menu;
  let launched;
  const notification = new Promise(resolve => { launched = resolve; });
  const Zotero = {
    locale: "zh-CN", isMac: true, getMainWindow: () => win, logError: error => { throw error; },
    FileHandlers: { open: originalOpen },
    Items: { get: () => [markdown, pdf] },
    MenuManager: {
      registerMenu: data => { menu = data.menus[0]; return data.menuID; },
      unregisterMenu: id => calls.push(["unregister", id])
    },
    Utilities: { Internal: { exec: async (...args) => calls.push(["exec", ...args]) } },
    Notifier: { trigger: (...args) => launched(args) }
  };
  globalThis.PathUtils = { filename: path.basename };
  try {
    const actions = createDocumentActions(Zotero, "test", "chrome://test/content/");
    actions.register();
    const options = { location: { pageIndex: 4 } };
    await Zotero.FileHandlers.open(pdf, options);
    assert.deepEqual(calls[0], ["native", pdf, options]);
    assert.equal(await Zotero.FileHandlers.open(markdown), true);
    assert.equal(calls[1][1], "chrome://test/content/markdown/document.html");
    assert.equal(calls[1][2].name, "笔记.md");
    assert.equal(calls[1][2].initialDestination, null);
    const tabID = win.Zotero_Tabs.selectedID;
    assert.notEqual(tabID, "zotero-pane");
    assert.deepEqual(win.Zotero_Tabs.getState(), [{ type: "library", selected: true }]);
    win.Zotero_Tabs.select("zotero-pane");
    assert.equal(await Zotero.FileHandlers.open(markdown), true);
    assert.equal(win.Zotero_Tabs.selectedID, tabID);
    assert.equal(calls.length, 2);

    const menuContext = {
      menuElem: { setAttribute() {} }, setVisible: value => calls.push(["visible", value])
    };
    menu.onShowing(null, { ...menuContext, items: [markdown] });
    menu.onShowing(null, { ...menuContext, items: [parent] });
    assert.deepEqual(calls.slice(2), [["visible", false], ["visible", true]]);
    menu.onCommand({ target: { ownerGlobal: win } }, { items: [parent] });
    assert.deepEqual(await notification, ["open", "file", pdf.id]);
    assert.deepEqual(calls[4], ["exec", "/usr/bin/open", ["-b", "com.apple.Preview", "/tmp/Paper with spaces.pdf"]]);

    actions.unregister();
    assert.equal(Zotero.FileHandlers.open, originalOpen);
    assert.equal(win.Zotero_Tabs.getState, originalState);
    assert.deepEqual(calls.slice(5), [["unregister", "zotero-browser-open-preview"], ["close"]]);
  } finally {
    delete globalThis.PathUtils;
  }
});

test("Markdown preferences round-trip and saving uses the selected writable library instead of the open Zotero location", async () => {
  const content = Buffer.from("\uFEFF# 笔记\r\n\r\n$E=mc^2$\r\n");
  const written = new Map();
  const imported = [];
  const library = { libraryID: 1, libraryType: "user", name: "My Library", editable: true, filesEditable: true };
  const group = { libraryID: 6, libraryType: "group", name: "Research", editable: true, filesEditable: true };
  const readOnly = { ...group, libraryID: 7, filesEditable: false };
  const collection = { id: 2, libraryID: 1, name: "Cosmology" };
  const groupCollection = { id: 10, libraryID: 6, name: "Papers", level: 1 };
  const libraries = [library, group, readOnly];
  let selectedCollection = collection;
  let savedLayout;
  let dialog;
  const win = mockReaderWindow((_url, args) => { dialog = args; });
  win.ZoteroPane = { getSelectedLibraryIDs: () => [1], getSelectedCollections: () => [selectedCollection] };
  const Zotero = {
    locale: "en-US", isMac: false, logError: error => { throw error; },
    FileHandlers: { open() {} },
    File: {
      getValidFileName: name => name,
      pathToFile: () => ({
        path: "/tmp", append(name) { this.path = path.join(this.path, name); },
        createUnique() { this.path += "-1"; }
      })
    },
    Libraries: { userLibraryID: 1, getAll: () => libraries, get: id => libraries.find(entry => entry.libraryID === id) },
    Collections: {
      get: id => [collection, groupCollection].find(entry => entry.id === id),
      getByLibrary(id, recursive) {
        assert.equal(recursive, true);
        return id === 6 ? [groupCollection] : [collection];
      }
    },
    Prefs: {
      get: () => savedLayout,
      set(key, value, global) {
        assert.equal(key, "extensions.zotero-browser.markdownLayout");
        assert.equal(global, true);
        savedLayout = value;
      }
    },
    HTTP: {
      async request(method, url, options) {
        assert.equal(method, "GET");
        assert.equal(url, "https://example.com/notes.md?raw=1");
        assert.equal(options.responseType, "arraybuffer");
        return {
          getResponseHeader: () => "text/markdown",
          response: Uint8Array.from(content).buffer,
          responseURL: "https://example.com/docs/notes.md"
        };
      }
    },
    Attachments: {
      async importFromFile(options) {
        imported.push(options);
        assert.deepEqual(Buffer.from(written.get(options.file)), content);
        return { id: 3 };
      }
    }
  };
  Object.assign(globalThis, {
    PathUtils: { tempDir: "/tmp", join: path.join },
    Ci: { nsIFile: { DIRECTORY_TYPE: 1 } },
    IOUtils: {
      async write(file, bytes) { written.set(file, bytes); },
      async remove(directory, options) {
        assert.equal(directory, "/tmp/zotero-browser-markdown-1");
        assert.equal(options.recursive, true);
        written.clear();
      }
    }
  });
  try {
    const actions = createDocumentActions(Zotero, "test", "chrome://test/content/");
    actions.register();
    assert.equal(actions.openURL(win, "https://example.com/notes.md?raw=1"), true);
    assert.deepEqual(dialog.initialDestination, { libraryID: 1, collectionID: 2 });
    assert.deepEqual(dialog.listLibraries(), [{ id: 1, name: "My Library" }, { id: 6, name: "Research" }]);
    assert.deepEqual(dialog.listCollections(6), [{ id: 10, name: "Papers", level: 1 }]);
    assert.deepEqual(dialog.readLayout(), dialog.defaultLayout);
    dialog.writeLayout({ fontSize: 22, lineHeight: 2, width: 1200, fullWidth: true });
    assert.deepEqual(dialog.readLayout(), { fontSize: 22, lineHeight: 2, width: 1200, fullWidth: true });
    dialog.writeLayout({ fontSize: 60, lineHeight: 0, width: "999", fullWidth: "true" });
    assert.deepEqual(dialog.readLayout(), { fontSize: 30, lineHeight: 1.2, width: 780, fullWidth: false });
    const file = await dialog.load();
    assert.equal(file.text, "# 笔记\r\n\r\n$E=mc^2$\r\n");
    assert.equal(file.baseURL, "https://example.com/docs/notes.md");

    selectedCollection = { id: 4, libraryID: 1, name: "Other" };
    assert.deepEqual(await dialog.saveToLibrary({ libraryID: 6, collectionID: 10 }, file.bytes), { id: 3 });
    assert.deepEqual(imported, [{
      file: "/tmp/zotero-browser-markdown-1/notes.md",
      title: "notes.md", contentType: "text/markdown", charset: "utf-8", libraryID: 6, collections: [10]
    }]);
    await assert.rejects(dialog.saveToLibrary({ libraryID: 6, collectionID: 2 }, file.bytes), /unavailable in this library/);
    await assert.rejects(dialog.saveToLibrary({ libraryID: 7 }, file.bytes), /does not allow/);
    assert.equal(written.size, 0);
    actions.unregister();
  } finally {
    delete globalThis.PathUtils;
    delete globalThis.Ci;
    delete globalThis.IOUtils;
  }
});
