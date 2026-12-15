"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../content/sidebar-browser.js"), "utf8");

function run(helpers, globals) {
  const context = vm.createContext(globals);
  for (const name of helpers) {
    const start = source.search(new RegExp("  (async )?function " + name + "[(]"));
    assert.notEqual(start, -1);
    vm.runInContext(source.slice(start, source.indexOf("\n  }", start) + 4), context);
  }
  return context;
}

test("academic identifiers open directly, while ordinary searches and direct URLs retain their meaning", () => {
  const urls = [];
  const ctx = run(["handleSearchOrUrl"], {
    engines: [{ id: "bing", url: "search?q=%s" }], engineSelect: { value: "bing" },
    navigate: url => urls.push(url)
  });
  for (const value of ["arXiv: 2609.36355v2", "astro-ph/9901234", "doi:10.1234/A?B#C", "10.1234/a",
    "https://doi.org/10.1234/a", "arXiv: black hole"]) ctx.handleSearchOrUrl(value);
  assert.deepEqual(urls, ["https://arxiv.org/abs/2609.36355v2", "https://arxiv.org/abs/astro-ph/9901234",
    "https://doi.org/10.1234/A%3FB%23C", "https://doi.org/10.1234/a", "https://doi.org/10.1234/a",
    "search?q=arXiv%3A%20black%20hole"]);
});

test("reopen history is bounded, ignores home and local files, and restores the source PDF", () => {
  const opened = [];
  const ctx = run(["rememberClosedTab", "reopenClosedTab"], {
    closedTabs: [], btnRestore: { hidden: true }, addTab: url => opened.push(url)
  });
  for (let i = 0; i < 12; i++) ctx.rememberClosedTab({ url: "https://example.org/" + i });
  ctx.rememberClosedTab({ url: "resource://viewer", pdfUrl: "https://example.org/paper.pdf", pdfBuffer: new Uint8Array(2) });
  ctx.rememberClosedTab({ url: "file:///notes.txt" });
  ctx.rememberClosedTab({ url: "https://example.org/hidden", homeOpen: true });
  assert.equal(ctx.closedTabs.length, 10);
  assert.equal(ctx.btnRestore.hidden, false);
  for (let i = 0; i < 11; i++) ctx.reopenClosedTab();
  assert.equal(opened.length, 10);
  assert.equal(opened[0], "https://example.org/paper.pdf");
  assert.equal(opened.at(-1), "https://example.org/3");
  assert.equal(ctx.btnRestore.hidden, true);
});

test("home tabs cannot save the previous browser URL or inherit its title", () => {
  const tab = { homeOpen: true, url: "about:blank", title: "主页" };
  const ctx = run(["getCleanCurrentUrl", "snapshotActiveTabPdf"], {
    currentTab: () => tab, currentPdfUrl: null, isPdfOpen: () => false,
    lastPdfBuffer: null, lastClosedPdfUrl: null,
    browser: { currentURI: { spec: "https://old.example" }, contentTitle: "Old page" }
  });
  ctx.snapshotActiveTabPdf();
  assert.equal(ctx.getCleanCurrentUrl(), "about:blank");
  assert.equal(tab.url, "about:blank");
  assert.equal(tab.title, "主页");
});

test("a delayed progress fade cannot hide the next navigation", () => {
  let id = 0;
  const timers = new Map();
  const ctx = run(["startProgress", "updateProgress", "stopProgress"], {
    btnStop: {}, btnReload: {}, progressBar: { style: {} }, progressTimer: null, progressFade: null,
    setTimeout(fn) { timers.set(++id, fn); return id; }, clearTimeout(key) { timers.delete(key); }
  });
  ctx.startProgress(true);
  ctx.stopProgress();
  const fade = ctx.progressFade;
  ctx.startProgress(true);
  ctx.updateProgress(35);
  assert.equal(timers.has(fade), false);
  assert.equal(ctx.progressBar.style.width, "35%");
  assert.equal(ctx.btnReload.hidden, true);
  ctx.stopProgress();
  timers.get(ctx.progressFade)();
  assert.equal(ctx.progressBar.style.opacity, "0");
  assert.equal(ctx.btnStop.hidden, true);
});

test("simultaneous save requests share one picker and release busy state after failure", async () => {
  const calls = [];
  let reject;
  const button = { setAttribute() {}, removeAttribute() {} };
  const ctx = run(["requestPageSave"], {
    saving: false, currentTab: () => ({}), updatePageActions() {}, btnSave: button, btnOpenInReader: button,
    saveCurrentPageToZotero(reader) { calls.push(reader); return new Promise((_, fail) => { reject = fail; }); }
  });
  const pending = ctx.requestPageSave(false);
  await ctx.requestPageSave(true);
  assert.deepEqual(calls, [false]);
  reject(new Error("cancel"));
  await assert.rejects(pending, /cancel/);
  assert.equal(ctx.saving, false);
});

test("removing the last bookmark does not bring the default bookmark back", () => {
  const ctx = run(["loadBookmarks"], { PREF_BOOKMARKS: "bookmarks", Zotero: { Prefs: { get: () => "[]" } } });
  assert.equal(ctx.loadBookmarks().length, 0);
});

test("nested collections include their parent paths for disambiguation", () => {
  const ctx = run(["flattenCollections"], {
    Zotero: { Collections: { getByLibrary: () => [
      { id: 1, name: "文献", getChildCollections: () => [{ id: 2, name: "笔记" }] },
      { id: 3, name: "课程", getChildCollections: () => [{ id: 4, name: "笔记" }] }
    ] } }
  });
  assert.deepEqual(Array.from(ctx.flattenCollections(1), row => row.path), ["文献", "文献 / 笔记", "课程", "课程 / 笔记"]);
});

test("toolbar visibility and PDF zoom read the same global preferences that were written", () => {
  const prefs = { toolbar: false, fit: false, zoom: "1.3" };
  const ctx = run(["loadToolbarsVisibility", "getPdfZoomQuery"], {
    PREF_TOOLBARS_VISIBLE: "toolbar", PREF_PDF_FITWIDTH: "fit", PREF_PDF_ZOOM: "zoom",
    Zotero: { Prefs: { get(key, global) { return global ? prefs[key] : undefined; } } }
  });
  assert.equal(ctx.loadToolbarsVisibility(), false);
  assert.equal(ctx.getPdfZoomQuery(), "&fit=0&z=1.3");
  prefs.fit = true;
  delete prefs.toolbar;
  assert.equal(ctx.loadToolbarsVisibility(), true);
  assert.equal(ctx.getPdfZoomQuery(), "&fit=1");
});
