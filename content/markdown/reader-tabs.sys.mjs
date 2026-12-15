const markdownType = "markdown";
const tabIconStyle = 'background: url("chrome://zotero-browser/content/icons/attachment-markdown.svg") center / contain no-repeat !important;';

export function createMarkdownTabs() {
  const windows = new Map();

  function setup(win) {
    const tabs = win.Zotero_Tabs;
    const originalGetState = tabs.getState;
    const style = win.document.createElement("style");
    style.textContent = '.tab-icon[data-item-type="zoteroBrowserMarkdown"] {' + tabIconStyle + '}';
    win.document.documentElement.append(style);
    let active = true;
    // Zotero's session restore only understands its native tab types.
    function getState(...args) {
      const state = originalGetState.apply(this, args);
      if (!active || !state.some(tab => tab.type === markdownType)) return state;
      const nativeTabs = state.filter(tab => tab.type !== markdownType);
      return nativeTabs.some(tab => tab.selected)
        ? nativeTabs
        : nativeTabs.map(tab => tab.type === "library" ? { ...tab, selected: true } : tab);
    }
    tabs.getState = getState;
    const state = {
      entries: new Map(),
      dispose() {
        active = false;
        if (tabs.getState === getState) tabs.getState = originalGetState;
        style.remove();
      }
    };
    windows.set(win, state);
    return state;
  }

  function open(win, key, title, url, actions) {
    const tabs = win.Zotero_Tabs;
    const state = windows.get(win) || setup(win);
    const existing = state.entries.get(key);
    if (existing) {
      tabs.select(existing);
      win.focus();
      return existing;
    }

    const iframe = win.document.createElementNS("http://www.w3.org/1999/xhtml", "iframe");
    iframe.style.cssText = "flex: 1; width: 100%; height: 100%; min-height: 0; border: 0;";
    iframe.setAttribute("title", title);
    // The privileged reader claims its actions when its deferred script runs.
    // This avoids relying on chrome iframe load events reaching the tab host.
    const bridge = iframe.wrappedJSObject || iframe;
    bridge.markdownReaderActions = actions;
    iframe.src = url;
    const { id, container } = tabs.add({
      type: markdownType,
      title,
      data: { icon: "zoteroBrowserMarkdown" },
      select: true,
      onClose() {
        state.entries.delete(key);
        delete bridge.markdownReaderActions;
      }
    });
    state.entries.set(key, id);
    try {
      container.append(iframe);
    } catch (error) {
      tabs.close(id);
      throw error;
    }
    win.focus();
    return id;
  }

  function detach(win) {
    const state = windows.get(win);
    if (!state) return;
    windows.delete(win);
    state.dispose();
  }

  function closeAll() {
    for (const [win, state] of windows) {
      if (!win.closed && state.entries.size) win.Zotero_Tabs.close(Array.from(state.entries.values()));
      detach(win);
    }
  }

  return { open, detach, closeAll };
}
