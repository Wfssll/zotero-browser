const markdownExtension = /\.(?:md|markdown|mdown|mkd|mkdn)$/i;

export function isMarkdownFile(name, contentType = "") {
  return markdownExtension.test(name || "") ||
    /^text\/(?:x-)?markdown(?:\s*;|$)/i.test(contentType || "");
}

export function getMarkdownURL(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:", "file:"].includes(url.protocol)) return null;
    return isMarkdownFile(decodeURIComponent(url.pathname)) ? url : null;
  } catch (_) {
    return null;
  }
}
