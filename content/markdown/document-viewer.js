"use strict";

async function initMarkdownViewer(documentActions) {
  const get = id => document.getElementById(id);
  const status = get("status");
  if (!documentActions) {
    status.textContent = "Open a Markdown file from Zotero.";
    return;
  }
  const tr = (zh, en) => documentActions.chinese ? zh : en;
  const { name, saveCopy, saveToLibrary } = documentActions;
  let initialDestination = documentActions.initialDestination;
  const preview = get("preview");
  const source = get("source");
  const previewButton = get("preview-button");
  const sourceButton = get("source-button");
  const copyButton = get("save-copy");
  const libraryButton = get("save-library");
  const locateButton = get("locate-images");
  const scroller = get("document");
  const imageURLs = new Map();
  const imageNodes = new Map();
  let previewScroll = 0;
  let sourceScroll = 0;
  let bytes;

  function showStatus(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  function showPreview(show) {
    if (show === !preview.hidden) return;
    if (show) sourceScroll = scroller.scrollTop;
    else previewScroll = scroller.scrollTop;
    preview.hidden = !show;
    source.hidden = show;
    previewButton.setAttribute("aria-pressed", String(show));
    sourceButton.setAttribute("aria-pressed", String(!show));
    scroller.scrollTop = show ? previewScroll : sourceScroll;
  }

  function showImages(matches) {
    for (const { reference, type, bytes } of matches) {
      if (imageURLs.has(reference)) continue;
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      imageURLs.set(reference, url);
      for (const image of imageNodes.get(reference)) image.src = url;
    }
  }

  function missingImages() {
    return Array.from(imageNodes.keys()).filter(reference => !imageURLs.has(reference));
  }

  function updateImageControls() {
    const missing = missingImages().length;
    locateButton.hidden = !missing;
    showStatus(missing ? tr(
      "有 " + missing + " 个本地配图路径尚未找到。请选择包含 Markdown 文件及其图片子目录的原目录。",
      missing + " local image path(s) could not be loaded. Choose the original folder containing the Markdown file and its image folders."
    ) : "");
  }

  function setBusy(busy) {
    copyButton.disabled = libraryButton.disabled = locateButton.disabled = busy;
  }

  document.documentElement.lang = tr("zh-CN", "en");
  document.title = name + " — Markdown";
  previewButton.textContent = tr("阅读", "Read");
  sourceButton.textContent = tr("源码", "Source");
  copyButton.textContent = tr("另存为…", "Save as…");
  libraryButton.textContent = tr("保存到 Zotero…", "Save to Zotero…");
  locateButton.textContent = tr("定位配图…", "Locate images…");
  libraryButton.hidden = !initialDestination;
  initReadingLayout(documentActions, tr);
  previewButton.addEventListener("click", () => showPreview(true));
  sourceButton.addEventListener("click", () => showPreview(false));
  window.addEventListener("unload", () => {
    for (const url of imageURLs.values()) URL.revokeObjectURL(url);
  }, { once: true });

  locateButton.addEventListener("click", async () => {
    setBusy(true);
    try {
      const result = await documentActions.locateImages(missingImages());
      if (!result) return;
      showImages(result.matches);
      initialDestination ||= result.initialDestination;
      libraryButton.hidden = !initialDestination;
      updateImageControls();
    } catch (error) {
      documentActions.logError(error);
      showStatus(tr("无法读取配图", "Could not read the images") + " · " + error.message, true);
    } finally {
      setBusy(false);
    }
  });

  preview.addEventListener("click", event => {
    const link = event.target.closest?.("a[href]");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href");
    if (href.startsWith("#")) {
      try {
        const heading = document.getElementById(decodeURIComponent(href.slice(1)));
        if (heading && preview.contains(heading)) heading.scrollIntoView();
      } catch (_) {}
    } else if (/^(?:https?:|mailto:)/i.test(href)) {
      documentActions.openLink(href);
    }
  });

  async function save(action, successMessage) {
    if (!bytes || copyButton.disabled) return;
    setBusy(true);
    showStatus(tr("正在保存…", "Saving…"));
    try {
      showStatus(await action() ? successMessage : "");
    } catch (error) {
      documentActions.logError(error);
      showStatus(tr("保存失败", "Save failed") + " · " + error.message, true);
    } finally {
      setBusy(false);
    }
  }

  copyButton.addEventListener("click", () => save(() => saveCopy(bytes), tr("已保存 Markdown 文件。", "Markdown file saved.")));
  const pickDestination = initDestinationPicker(documentActions, tr, (target, label) => {
    void save(async () => {
      const item = await saveToLibrary(target, bytes);
      if (item) initialDestination = target;
      return item;
    }, tr("已保存到", "Saved to") + " " + label);
  });
  libraryButton.addEventListener("click", () => {
    if (!initialDestination) return;
    try {
      pickDestination(initialDestination, missingImages().length);
    } catch (error) {
      documentActions.logError(error);
      showStatus(tr("无法列出文献库", "Could not list libraries") + " · " + error.message, true);
    }
  });
  showStatus(tr("正在读取 Markdown…", "Loading Markdown…"));
  try {
    const file = await documentActions.load();
    bytes = file.bytes;
    source.textContent = file.text;
    sourceButton.disabled = false;
    const render = createMarkdownRenderer(window.markdownit, window.mdItPluginTex.tex, window.katex);
    preview.innerHTML = render(file.text, file.baseURL, documentActions.isLocalImage);
    previewButton.disabled = false;
    for (const image of preview.querySelectorAll("img[data-markdown-image]")) {
      const reference = image.dataset.markdownImage;
      if (!imageNodes.has(reference)) imageNodes.set(reference, []);
      imageNodes.get(reference).push(image);
    }
    if (imageNodes.size) {
      libraryButton.textContent = tr("连同配图保存到 Zotero…", "Save to Zotero with images…");
      showStatus(tr("正在读取配图…", "Loading images…"));
      showImages(await documentActions.loadImages(Array.from(imageNodes.keys())));
    }
    updateImageControls();
  } catch (error) {
    documentActions.logError(error);
    if (bytes) showPreview(false);
    showStatus(tr("无法预览 Markdown", "Could not preview Markdown") + " · " + error.message, true);
  } finally {
    if (bytes) setBusy(false);
  }
}

const markdownHost = window.frameElement?.wrappedJSObject || window.frameElement;
void initMarkdownViewer(markdownHost?.markdownReaderActions);

