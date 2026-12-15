# Changelog

## 0.0.17 — Responsive browser dock

- Adapt navigation, page actions, bookmarks, home links and settings to the actual dock width. Respect reduced motion.
- Open DOI and arXiv identifiers, copy page links, edit quick links in place and undo removals.
- Reuse tab controls, restore up to ten closed web addresses per window and coalesce resize events.
- Search save destinations by collection path, prevent double saves and release listeners on disposal.

## 0.0.15 — Markdown reader tabs

- Open Markdown in a native Zotero tab and reuse the tab when opening the same document again.
- Move layout controls into Reading Settings and replace the macOS dropdowns with a searchable save location list.

## 0.0.13 — Markdown reading layout and save destination

- Adjust Markdown font size, line spacing, and text width. Reading settings persist across previews.
- Choose a writable library and collection when saving Markdown, including attachments with local images.

## 0.0.12 — Local Markdown images

- Render relative image references from the Markdown document folder, including nested image directories.
- Save Markdown and its referenced local images as one Zotero attachment, or locate missing images for an existing attachment.

## 0.0.11 — CSTCloud attachment uploads

- Use fresh authenticated CSTCloud request URLs for ZIP transfers and attachment metadata uploads. Preserve Zotero’s normal attachment conflict and sync-state handling.

## 0.0.10 — CSTCloud metadata reads

- Use a fresh request URL for authenticated CSTCloud attachment metadata reads to recover from stale 401 responses. Attachment archives and writes retain their existing URLs.

## 0.0.9 — WebDAV and Google Drive attachment sync

- Keep configured WebDAV as the primary attachment store and mirror personal-library attachments to Google Drive. Restore matching Drive copies when WebDAV has no usable file.
- Serialize Digest-authenticated WebDAV transfers and refresh the challenge once on a 401, including CSTCloud.
- Show both destinations, the Drive copy count, and a Sync Now button in the redesigned Google Drive settings.

## 0.0.5 — Markdown icon and white preview

- Identify Markdown files in the Zotero library by extension or Markdown MIME type and mark them with an MD icon.
- Use a white background for the Markdown reading and source views.

## 0.0.4 — Markdown preview and macOS Preview

- Open local Markdown, raw Markdown URLs, and Markdown attachments in Zotero. Render tables and LaTeX formulas offline, view the source, and save the original Markdown file.
- Use the Zotero library context menu to open a PDF in macOS Preview independently of the default PDF reader.

## 0.0.3 — Zotero 10 support and a browser for each window

- Extend installation from Zotero 9.0.* to 10.0.*, including Zotero 10.0.6. The plugin ID and the Zotero 9 minimum stay the same.
- Use plural collection and library selection for Cite and webpage saving, with Zotero 9 fallbacks.
- Give a paper opened in its own window a separate browser. The button in that window no longer opens or focuses the main window. Each window keeps its own tabs; site logins stay shared.
- Keep page transitions on the requested document, and present the embedded engine's own Firefox identity so verification pages are not carrying the app's extra product token.
- 89 automated tests pass. macOS Zotero 10.0.6 confirmed installation and the main dock home. Windows/Linux and the standalone reader dock still need a manual check.

## 0.0.2 — Safari Cookie import fix

- Use Zotero’s current FilePicker wrapper so selecting a Safari Cookie file works on current Gecko.
- Accept cross-global Uint8Array/ArrayBuffer data returned by IOUtils; preserve byte offsets.
- Check actual file readability, distinguish macOS access denial from missing/invalid files, and show persistent permission guidance.
- Preserve manually selected files and the selected source when re-detecting; enable import after access becomes available.
- System authorization remains required for protected Safari data. A readable copy can be selected instead. The plugin does not bypass macOS privacy controls.
- 82 automated tests pass. Installed-package testing in macOS Zotero 9.0.6 confirms the native file picker, file validation and one-cookie domain-scoped import into Zotero’s cookie store using a synthetic file without login credentials.

## 0.0.1 — First public pre-release

- Multi-tab academic browser with a persistent, collapsible Zotero dock.
- Manual NASA ADS Cite popup, complete BibTeX copying/export and batch Cite notes.
- PDF-specific bilingual vocabulary notes and reader-only local PDF file copying.
- Home search, ten interface palettes, eight local landscape backgrounds, image
  import and staged background previews.
- Command/Ctrl + plus/minus/0 zoom for the active home, webpage or PDF tab.
- Fix generic-page saves using the title and URL captured before the destination
  picker, even when another tab becomes active while it is open.
- Limit installation to Zotero 9.0.x; broader compatibility needs real testing.
- Add licensing, privacy information, CI, release packaging and SHA-256 checksums.

This is an early public release. Automated checks and macOS Zotero 9.0.6 API/UI
probes have been performed; complete installed-package workflows and Windows/Linux
have not yet been validated. See docs/RELEASE_CHECKLIST.md.
