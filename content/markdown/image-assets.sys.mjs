const imageTypes = new Map([
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"],
  ["gif", "image/gif"], ["webp", "image/webp"], ["avif", "image/avif"]
]);
const maxImageBytes = 20 * 1024 * 1024;
const maxDocumentImageBytes = 100 * 1024 * 1024;

export function relativeMarkdownImage(reference) {
  const pathname = reference.split(/[?#]/, 1)[0];
  if (!pathname || pathname.startsWith("/")) return null;
  const parts = [];
  try {
    for (const encoded of pathname.split("/")) {
      const part = decodeURIComponent(encoded);
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!parts.length) return null;
        parts.pop();
      } else {
        // Keep names portable through Zotero's attachment storage and ZIP extraction.
        if (part.startsWith(".") || /[. ]$|[/\\:*?"<>|\u0000-\u001f]/.test(part)
            || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) {
          return null;
        }
        parts.push(part);
      }
    }
  } catch (_) {
    return null;
  }
  const type = imageTypes.get(parts.at(-1)?.match(/\.([a-z]+)$/i)?.[1].toLowerCase());
  return type ? { relativePath: parts.join("/"), type } : null;
}

export function createMarkdownImageSet(Zotero) {
  const assets = new Map();
  let loadedBytes = 0;

  async function load(root, references) {
    const result = [];
    const checked = new Set();
    for (const reference of new Set(references)) {
      const image = relativeMarkdownImage(reference);
      if (!image) continue;
      const { relativePath, type } = image;
      if (!assets.has(relativePath) && !checked.has(relativePath)) {
        checked.add(relativePath);
        const maxBytes = Math.min(maxImageBytes, maxDocumentImageBytes - loadedBytes);
        if (maxBytes > 0) {
          const bytes = await readImage(root, relativePath, maxBytes, Zotero);
          if (bytes) {
            assets.set(relativePath, { type, bytes });
            loadedBytes += bytes.byteLength;
          }
        }
      }
      if (assets.has(relativePath)) result.push({ reference, ...assets.get(relativePath) });
    }
    return result;
  }

  return { assets, load };
}

async function readImage(root, relativePath, maxBytes, Zotero) {
  try {
    const file = Zotero.File.pathToFile(root);
    for (const part of relativePath.split("/")) {
      file.append(part);
      if (file.isSymlink()) return null;
    }
    const stat = await IOUtils.stat(file.path);
    if (stat.type !== "regular" || stat.size === 0 || stat.size > maxBytes) return null;
    const bytes = await IOUtils.read(file.path, { maxBytes: maxBytes + 1 });
    return bytes.byteLength <= maxBytes ? bytes : null;
  } catch (error) {
    if (!["NotFoundError", "NS_ERROR_FILE_NOT_FOUND", "NS_ERROR_FILE_TARGET_DOES_NOT_EXIST"].includes(error.name)) {
      Zotero.debug("Zotero Browser could not read a local Markdown image: " + error.name);
    }
    return null;
  }
}

export async function importMarkdownWithImages(Zotero, options, bytes, assets) {
  const stage = await Zotero.Attachments.createTemporaryStorageDirectory();
  const filename = Zotero.File.getValidFileName(options.title);
  let attachment, committedPath;
  const remove = path => IOUtils.remove(path, { recursive: true, ignoreAbsent: true }).catch(error => Zotero.logError(error));
  try {
    await IOUtils.write(PathUtils.join(stage.path, filename), bytes);
    for (const [reference, image] of assets) {
      const parts = reference.split("/").map(part => Zotero.File.getValidFileName(part));
      const destination = PathUtils.join(stage.path, ...parts);
      await IOUtils.makeDirectory(PathUtils.parent(destination), { createAncestors: true });
      await IOUtils.write(destination, image.bytes, { mode: "create" });
    }

    // Publish the item only after the complete directory can move into storage.
    await Zotero.DB.executeTransaction(async () => {
      attachment = new Zotero.Item("attachment");
      attachment.libraryID = options.libraryID;
      attachment.setField("title", options.title);
      if (options.collections) attachment.setCollections(options.collections);
      attachment.attachmentLinkMode = Zotero.Attachments.LINK_MODE_IMPORTED_FILE;
      attachment.attachmentContentType = options.contentType;
      attachment.attachmentCharset = options.charset;
      attachment.attachmentPath = "storage:" + filename;
      await attachment.save();
      const destination = Zotero.Attachments.getStorageDirectory(attachment).path;
      await IOUtils.move(stage.path, destination, { noOverwrite: true });
      committedPath = destination;
    });
  } catch (error) {
    if (committedPath) await remove(committedPath);
    throw error;
  } finally {
    await remove(stage.path);
  }
  return attachment;
}
