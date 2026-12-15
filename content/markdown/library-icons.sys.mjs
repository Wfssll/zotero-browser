import { isMarkdownFile } from "./file-type.sys.mjs";

const iconBackground = 'url("chrome://zotero-browser/content/icons/attachment-markdown.svg") center / contain no-repeat content-box';

function isMarkdownAttachment(item) {
  if (!item?.isFileAttachment?.()) return false;
  if (isMarkdownFile("", item.attachmentContentType)) return true;
  try {
    return isMarkdownFile(item.attachmentFilename);
  } catch (_) {
    return false;
  }
}

export function installMarkdownItemIcons(win, Zotero) {
  // Zotero 9 and 10 both render cells through this window's ItemTree module.
  const prototype = win.require?.("zotero/itemTree")?.prototype;
  const original = prototype?._renderCell;
  if (typeof original !== "function") return null;

  const label = Zotero.locale.startsWith("zh") ? "Markdown 附件" : "Markdown attachment";
  let active = true;
  function renderCell(index, data, column, isFirstColumn) {
    const cell = original.apply(this, arguments);
    if (!active || (!isFirstColumn && column.dataKey !== "hasAttachment")) return cell;

    const item = this.getRow(index)?.ref;
    if (isFirstColumn && isMarkdownAttachment(item)) {
      const icon = cell.querySelector(":scope > .cell-icon");
      if (icon) {
        icon.style.background = iconBackground;
        icon.setAttribute("role", "img");
        icon.setAttribute("aria-label", label);
        icon.title = label;
      }
    }
    if (column.dataKey === "hasAttachment") {
      const icon = cell.querySelector(':scope > .icon-attachment-type[data-item-type="attachmentFile"]');
      if (!icon) return cell;
      let attachment = item;
      if (item?.isRegularItem?.()) {
        const key = item.getBestAttachmentStateCached()?.key;
        attachment = key ? Zotero.Items.getByLibraryAndKey(item.libraryID, key) : null;
      }
      if (isMarkdownAttachment(attachment)) {
        icon.style.background = iconBackground;
        icon.setAttribute("aria-label", label);
        cell.title = label;
      }
    }
    return cell;
  }

  prototype._renderCell = renderCell;
  win.ZoteroPane?.itemsView?.tree?.invalidate();
  return () => {
    active = false;
    if (prototype._renderCell === renderCell) prototype._renderCell = original;
    if (!win.closed) win.ZoteroPane?.itemsView?.tree?.invalidate();
  };
}

export function createMarkdownLibraryIcons(Zotero) {
  const windows = new Map();
  function attach(win) {
    if (windows.has(win)) return;
    try {
      const dispose = installMarkdownItemIcons(win, Zotero);
      if (dispose) windows.set(win, dispose);
    } catch (error) {
      Zotero.logError(error);
    }
  }
  function detach(win) {
    const dispose = windows.get(win);
    windows.delete(win);
    dispose?.();
  }
  function unregister() {
    for (const win of windows.keys()) detach(win);
  }
  return { attach, detach, unregister };
}
