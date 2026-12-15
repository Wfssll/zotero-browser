import { getMarkdownURL, isMarkdownFile } from "./markdown/file-type.sys.mjs";
import { createMarkdownImageSet, importMarkdownWithImages, relativeMarkdownImage } from "./markdown/image-assets.sys.mjs";
import { defaultReadingLayout, normalizeReadingLayout } from "./markdown/reading-layout.sys.mjs";
import { createMarkdownTabs } from "./markdown/reader-tabs.sys.mjs";

const markdownFilter = "*.md; *.markdown; *.mdown; *.mkd; *.mkdn";
const maxMarkdownBytes = 5 * 1024 * 1024;
const readingLayoutPref = "extensions.zotero-browser.markdownLayout";

export function createDocumentActions(Zotero, pluginID, chromeRoot) {
  const readers = createMarkdownTabs();
  const chinese = Zotero.locale.startsWith("zh");
  const tr = (zh, en) => chinese ? zh : en;
  let menuID;
  let enabled = false;
  let originalOpen;
  let openAttachment;

  function alert(win, title, error) {
    Zotero.logError(error);
    Services.prompt.alert(win, title, error.message || String(error));
  }

  async function pickMarkdown(win, defaultName) {
    const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
    const picker = new FilePicker();
    picker.init(win, defaultName ? tr("另存 Markdown", "Save Markdown as") : tr("打开 Markdown", "Open Markdown"),
      defaultName ? picker.modeSave : picker.modeOpen);
    picker.appendFilter("Markdown", markdownFilter);
    picker.appendFilters(picker.filterAll);
    if (defaultName) {
      picker.defaultString = defaultName;
      picker.defaultExtension = "md";
    }
    const result = await picker.show();
    if (result === picker.returnOK || (defaultName && result === picker.returnReplace)) {
      return picker.file;
    }
    return null;
  }

  async function loadMarkdown(source) {
    let bytes, baseURL;
    if (source.path) {
      bytes = await IOUtils.read(source.path, { maxBytes: maxMarkdownBytes + 1 });
    } else {
      const response = await Zotero.HTTP.request("GET", source.url, {
        responseType: "arraybuffer",
        timeout: 15000
      });
      const contentType = response.getResponseHeader("Content-Type") || "";
      if (/^(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
        throw new Error(tr("此地址返回的是网页。请使用 Markdown 原始文件的链接。", "This address returned a web page. Use a link to the raw Markdown file."));
      }
      bytes = new Uint8Array(response.response);
      baseURL = response.responseURL || source.url;
    }
    if (bytes.length > maxMarkdownBytes) {
      throw new Error(tr("请选择不超过 5 MB 的 Markdown 文件。", "Choose a Markdown file of up to 5 MB."));
    }
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (_) {
      throw new Error(tr("无法读取此文件。请选择 UTF-8 编码的 Markdown 文件。", "This file could not be read. Choose a UTF-8 Markdown file."));
    }
    return { bytes, text, baseURL };
  }

  function getSaveTarget(win) {
    const pane = win.ZoteroPane || Zotero.getActiveZoteroPane();
    const libraryIDs = pane?.getSelectedLibraryIDs?.() || [pane?.getSelectedLibraryID?.()].filter(Boolean);
    const libraryID = libraryIDs.length === 1 ? libraryIDs[0] : Zotero.Libraries.userLibraryID;
    const collections = libraryIDs.length === 1
      ? pane.getSelectedCollections?.() || [pane.getSelectedCollection?.()].filter(Boolean)
      : [];
    const collection = collections.length === 1 && collections[0].libraryID === libraryID ? collections[0] : null;
    return { libraryID, collectionID: collection?.id };
  }

  function canSaveIn(library) {
    return library?.editable && library.filesEditable &&
      ["user", "group"].includes(library.libraryType);
  }

  function listLibraries() {
    return Zotero.Libraries.getAll().filter(canSaveIn).map(library => ({
      id: library.libraryID,
      name: library.name
    }));
  }

  function listCollections(libraryID) {
    return Zotero.Collections.getByLibrary(libraryID, true).map(collection => ({
      id: collection.id,
      name: collection.name,
      level: collection.level
    }));
  }

  function readLayout() {
    try {
      return normalizeReadingLayout(JSON.parse(Zotero.Prefs.get(readingLayoutPref, true)));
    } catch (_) {
      return defaultReadingLayout;
    }
  }

  async function saveToLibrary(target, name, bytes, images) {
    const library = Zotero.Libraries.get(target.libraryID);
    if (!canSaveIn(library)) {
      throw new Error(tr("所选资料库不允许添加文件。", "The selected library does not allow adding files."));
    }
    const collection = target.collectionID ? Zotero.Collections.get(target.collectionID) : null;
    if (target.collectionID && (!collection || collection.deleted || collection.libraryID !== target.libraryID)) {
      throw new Error(tr("所选分类已不存在或不在此文献库中。请重新选择。", "The selected collection is unavailable in this library. Choose another location."));
    }
    const options = {
      title: name,
      contentType: "text/markdown",
      charset: "utf-8",
      libraryID: target.libraryID,
      collections: target.collectionID ? [target.collectionID] : undefined
    };
    if (images.size) return importMarkdownWithImages(Zotero, options, bytes, images);

    const directory = Zotero.File.pathToFile(PathUtils.tempDir);
    directory.append("zotero-browser-markdown");
    directory.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o700);
    const path = PathUtils.join(directory.path, Zotero.File.getValidFileName(name));
    try {
      await IOUtils.write(path, bytes);
      return await Zotero.Attachments.importFromFile({ file: path, ...options });
    } finally {
      await IOUtils.remove(directory.path, { recursive: true }).catch(error => Zotero.logError(error));
    }
  }

  async function pickImageFolder(win, root) {
    const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
    const picker = new FilePicker();
    picker.init(win, tr("选择包含配图的文档目录", "Choose the Markdown document folder"), picker.modeGetFolder);
    picker.displayDirectory = root;
    return await picker.show() === picker.returnOK ? picker.file : null;
  }

  function openViewer(win, source) {
    if (!win?.Zotero_Tabs) win = Zotero.getMainWindow();
    if (!win?.Zotero_Tabs) throw new Error(tr("请先打开 Zotero 主窗口。", "Open the Zotero main window first."));
    let initialDestination = source.attachment ? null : getSaveTarget(win);
    const images = createMarkdownImageSet(Zotero);
    const filename = source.path ? PathUtils.filename(source.path)
      : Zotero.File.getValidFileName(decodeURIComponent(new URL(source.url).pathname.split("/").pop()));
    const name = source.attachment && !isMarkdownFile(filename) ? filename + ".md" : filename;
    const key = source.attachmentID ? "attachment:" + source.attachmentID : source.path || source.url;
    return readers.open(win, key, name, chromeRoot + "markdown/document.html", {
      chinese,
      name,
      initialDestination,
      listLibraries,
      listCollections,
      defaultLayout: defaultReadingLayout,
      readLayout,
      writeLayout: values => Zotero.Prefs.set(readingLayoutPref, JSON.stringify(normalizeReadingLayout(values)), true),
      load: () => loadMarkdown(source),
      isLocalImage: source.path ? reference => Boolean(relativeMarkdownImage(reference)) : null,
      loadImages: references => images.load(PathUtils.parent(source.path), references),
      locateImages: async references => {
        const directory = await pickImageFolder(win, PathUtils.parent(source.path));
        if (!directory) return null;
        const matches = await images.load(directory, references);
        if (matches.length && !initialDestination) initialDestination = getSaveTarget(win);
        return { matches, initialDestination };
      },
      saveCopy: async bytes => {
        const path = await pickMarkdown(win, name);
        if (!path) return false;
        await IOUtils.write(path, bytes, { tmpPath: path + ".zotero-browser-" + Services.uuid.generateUUID().toString().slice(1, -1) });
        return true;
      },
      saveToLibrary: (target, bytes) => saveToLibrary(target, name, bytes, images.assets),
      openLink: url => Zotero.launchURL(url),
      logError: error => Zotero.logError(error)
    });
  }

  async function openLocal(win) {
    try {
      const path = await pickMarkdown(win);
      if (!path || !enabled) return;
      if (!isMarkdownFile(PathUtils.filename(path))) {
        throw new Error(tr("请选择 .md 或 .markdown 文件。", "Choose a .md or .markdown file."));
      }
      openViewer(win, { path });
    } catch (error) {
      alert(win, tr("打开 Markdown", "Open Markdown"), error);
    }
  }

  function openURL(win, value) {
    const url = getMarkdownURL(value);
    if (!url || !enabled) return false;
    try {
      const source = url.protocol === "file:"
        ? { path: Services.io.newURI(url.href).QueryInterface(Ci.nsIFileURL).file.path }
        : { url: url.href };
      openViewer(win, source);
    } catch (error) {
      alert(win, tr("打开 Markdown", "Open Markdown"), error);
    }
    return true;
  }

  function hasPDF(item) {
    if (!item) return false;
    if (item.isRegularItem()) {
      return Zotero.Items.get(item.getAttachments()).some(attachment => attachment.isPDFAttachment());
    }
    return item.isFileAttachment() && item.isPDFAttachment();
  }

  async function openInPreview(win, item) {
    try {
      const candidates = item.isRegularItem() ? await item.getBestAttachments() : [item];
      const pdfs = candidates.filter(attachment => attachment.isPDFAttachment());
      let downloadError;
      for (const attachment of pdfs) {
        let path = await attachment.getFilePathAsync();
        if (!path && attachment.isStoredFileAttachment() && Zotero.Sync.Storage.Local.getEnabledForLibrary(attachment.libraryID)) {
          try {
            await Zotero.Sync.Runner.downloadFile(attachment);
            path = await attachment.getFilePathAsync();
          } catch (error) {
            downloadError = error;
          }
        }
        if (path) {
          await Zotero.Utilities.Internal.exec("/usr/bin/open", ["-b", "com.apple.Preview", path]);
          Zotero.Notifier.trigger("open", "file", attachment.id);
          return;
        }
      }
      if (downloadError) throw downloadError;
      throw new Error(tr("找不到 PDF 文件。请先下载附件或重新定位文件。", "The PDF could not be found. Download the attachment or locate the file."));
    } catch (error) {
      alert(win, tr("用 macOS 预览打开", "Open in macOS Preview"), error);
    }
  }

  function register() {
    if (enabled) return;
    enabled = true;
    originalOpen = Zotero.FileHandlers.open;
    openAttachment = async function (item, ...args) {
      if (enabled && item.isFileAttachment() && isMarkdownFile(item.attachmentFilename, item.attachmentContentType)) {
        const path = await item.getFilePathAsync();
        const win = Zotero.getMainWindow();
        if (enabled && path && win) {
          openViewer(win, { path, attachment: true, attachmentID: item.id });
          return true;
        }
      }
      return originalOpen.call(this, item, ...args);
    };
    Zotero.FileHandlers.open = openAttachment;

    if (Zotero.isMac) {
      menuID = Zotero.MenuManager.registerMenu({
        menuID: "zotero-browser-open-preview",
        pluginID,
        target: "main/library/item",
        menus: [{
          menuType: "menuitem",
          onShowing(_event, context) {
            context.menuElem.setAttribute("label", tr("用 macOS 预览打开", "Open in macOS Preview"));
            context.setVisible(context.items.length === 1 && hasPDF(context.items[0]));
          },
          onCommand(event, { items }) {
            if (enabled && items.length === 1 && hasPDF(items[0])) {
              void openInPreview(event.target.ownerGlobal, items[0]);
            }
          }
        }]
      });
    }
  }

  function unregister() {
    enabled = false;
    if (menuID) Zotero.MenuManager.unregisterMenu(menuID);
    if (Zotero.FileHandlers.open === openAttachment) Zotero.FileHandlers.open = originalOpen;
    readers.closeAll();
  }

  return { register, unregister, openLocal, openURL, detachWindow: readers.detach };
}
