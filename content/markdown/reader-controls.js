"use strict";

function initReadingLayout(actions, tr) {
  const get = id => document.getElementById(id);
  const button = get("layout-button");
  const panel = get("layout-controls");
  const size = get("layout-size");
  const spacing = get("layout-spacing");
  const width = get("layout-width");
  const full = get("layout-full-width");
  const reset = get("layout-reset");
  const done = get("layout-done");
  for (const [id, zh, en] of [
    ["layout-button-label", "阅读设置", "Reading settings"],
    ["layout-title", "阅读设置", "Reading settings"],
    ["layout-size-label", "字号", "Font size"],
    ["layout-spacing-label", "行距", "Line spacing"],
    ["layout-width-label", "正文宽度", "Text width"],
    ["layout-full-label", "铺满窗口", "Fit window"],
    ["layout-reset", "恢复默认", "Reset"],
    ["layout-done", "完成", "Done"]
  ]) get(id).textContent = tr(zh, en);

  function current() {
    return { fontSize: size.valueAsNumber, lineHeight: spacing.valueAsNumber,
      width: width.valueAsNumber, fullWidth: full.checked };
  }
  function apply() {
    const values = current();
    const style = document.getElementById("document").style;
    style.setProperty("--reading-size", values.fontSize + "px");
    style.setProperty("--reading-spacing", values.lineHeight);
    style.setProperty("--reading-width", values.fullWidth ? "none" : values.width + "px");
    get("layout-size-value").value = values.fontSize + " px";
    get("layout-spacing-value").value = values.lineHeight.toFixed(1);
    get("layout-width-value").value = values.fullWidth ? tr("全宽", "Full") : values.width + " px";
    width.disabled = values.fullWidth;
  }
  function load(values) {
    size.value = values.fontSize;
    spacing.value = values.lineHeight;
    width.value = values.width;
    full.checked = values.fullWidth;
    apply();
  }
  function persist() {
    try {
      actions.writeLayout(current());
    } catch (error) {
      actions.logError(error);
    }
  }

  panel.addEventListener("input", apply);
  panel.addEventListener("change", persist);
  button.addEventListener("click", () => panel.showModal());
  done.addEventListener("click", () => panel.close());
  reset.addEventListener("click", () => {
    load(actions.defaultLayout);
    persist();
  });
  load(actions.readLayout());
}

function initDestinationPicker(actions, tr, onSave) {
  const get = id => document.getElementById(id);
  const dialog = get("save-destination");
  const form = get("save-destination-form");
  const libraryList = get("destination-libraries");
  const collectionList = get("destination-collections");
  const search = get("destination-search");
  const empty = get("destination-empty");
  const message = get("destination-message");
  const selectedLabel = get("destination-selected");
  const confirm = get("destination-save");
  const cancel = get("destination-cancel");
  let libraries = [];
  let collections = [];
  let libraryID;
  let collectionID;
  for (const [id, zh, en] of [
    ["save-destination-title", "保存到 Zotero", "Save to Zotero"],
    ["destination-library-label", "文献库", "Library"],
    ["destination-collection-label", "分类", "Collection"],
    ["destination-cancel", "取消", "Cancel"],
    ["destination-save", "保存", "Save"]
  ]) get(id).textContent = tr(zh, en);
  search.placeholder = tr("搜索分类", "Search collections");
  search.setAttribute("aria-label", search.placeholder);

  function choice(group, id, label, selected, depth = 0) {
    const row = document.createElement("label");
    row.className = "location-choice";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = group;
    radio.value = id ?? "";
    radio.checked = selected;
    const text = document.createElement("span");
    text.textContent = label;
    text.style.setProperty("--collection-depth", depth);
    row.append(radio, text);
    return row;
  }

  function destinationLabel() {
    const name = libraries.find(library => library.id === libraryID)?.name || "";
    const path = collections.find(collection => collection.id === collectionID)?.path;
    return path ? name + " / " + path : name;
  }

  function renderCollections() {
    const query = search.value.trim().toLocaleLowerCase();
    collectionList.replaceChildren();
    if (libraryID && !query) {
      collectionList.append(choice("collection", undefined, tr("文献库根目录", "Library root"), !collectionID));
    }
    for (const entry of collections) {
      if (query && !entry.path.toLocaleLowerCase().includes(query)) continue;
      collectionList.append(choice("collection", entry.id, query ? entry.path : entry.name,
        entry.id === collectionID, query ? 0 : entry.level));
    }
    empty.hidden = !libraryID || collectionList.childElementCount > 0;
    empty.textContent = tr("没有匹配的分类。", "No matching collections.");
  }

  function loadCollections(selectedID) {
    const parents = [];
    collections = libraryID ? actions.listCollections(libraryID).map(entry => {
      const level = entry.level || 0;
      parents.length = Math.min(parents.length, level);
      parents.push(entry.name);
      return { ...entry, path: parents.join(" / ") };
    }) : [];
    collectionID = collections.find(entry => entry.id === selectedID)?.id;
    search.value = "";
    renderCollections();
    selectedLabel.textContent = destinationLabel();
  }

  libraryList.addEventListener("change", event => {
    libraryID = Number(event.target.value);
    loadCollections();
  });
  search.addEventListener("input", renderCollections);
  collectionList.addEventListener("change", event => {
    collectionID = Number(event.target.value) || undefined;
    selectedLabel.textContent = destinationLabel();
  });
  cancel.addEventListener("click", () => dialog.close());
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!libraryID) return;
    const label = destinationLabel();
    dialog.close();
    onSave({ libraryID, collectionID }, label);
  });

  return (initial, missing) => {
    libraries = actions.listLibraries();
    libraryID = libraries.find(library => library.id === initial.libraryID)?.id ?? libraries[0]?.id;
    libraryList.replaceChildren(...libraries.map(entry => choice("library", entry.id, entry.name, entry.id === libraryID)));
    loadCollections(libraryID === initial.libraryID ? initial.collectionID : undefined);
    confirm.disabled = search.disabled = !libraries.length;
    message.textContent = !libraries.length
      ? tr("目前没有允许添加附件的文献库。", "No library can accept file attachments.")
      : missing ? tr(
        "还有 " + missing + " 个配图路径未找到。保存会包含正文和已找到的图片。",
        missing + " image path(s) are unresolved. The Markdown and all images found will be saved."
      ) : "";
    message.hidden = !message.textContent;
    dialog.showModal();
    collectionList.querySelector(":checked")?.parentElement.scrollIntoView({ block: "nearest" });
  };
}
