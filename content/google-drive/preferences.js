(() => {
  const { getGoogleDriveSync } = ChromeUtils.importESModule("resource://zotero-browser/content/google-drive/sync.sys.mjs");
  const rootId = "zb-google-drive-preferences";
  const tr = (zh, en) => Zotero.locale.startsWith("zh") ? zh : en;
  let root;
  let busy = false;
  let feedback = "";
  let feedbackKind = "info";

  const element = suffix => root.querySelector("#zb-google-drive-" + suffix);
  const label = (suffix, value) => { element(suffix).textContent = value; };

  function render() {
    const service = getGoogleDriveSync();
    const account = service?.account();
    const enabled = service?.enabled();
    const mode = service?.mode();
    const webdav = service?.webdavLabel();
    element("account").textContent = account || tr("连接 Google Drive", "Connect Google Drive");
    label("sub", tr("附件副本保存在 Google Drive 应用数据空间", "Attachment copies use Google Drive app data"));
    const badge = element("badge");
    badge.setAttribute("data-state", enabled ? "on" : "off");
    badge.textContent = mode === "dual" ? tr("双云已启用", "Dual sync enabled")
      : enabled ? tr("已启用", "Enabled") : account ? tr("已连接", "Connected") : tr("未连接", "Disconnected");
    label("data", tr("Zotero 账号", "Zotero account"));
    label("files", mode === "dual" ? `${webdav} + Google Drive` : mode === "drive" ? "Google Drive"
      : mode === "webdav" ? webdav : tr("使用账户页的设置", "Uses the Account settings"));

    const stats = service?.mirrorStatus();
    const result = element("result");
    result.hidden = mode !== "dual" || !stats;
    if (stats) result.textContent = stats.running
      ? tr(`Google Drive 正在检查附件（${stats.checked}/${stats.total}）`, `Checking Google Drive copies (${stats.checked}/${stats.total})`)
      : tr(
          `Google Drive 已有 ${stats.mirrored} 个匹配副本，本次上传 ${stats.uploaded} 个。` +
            (stats.missing ? ` ${stats.missing} 个附件在本机和 Google Drive 暂无副本。` : "") +
            (stats.failed ? ` ${stats.failed} 个失败，可重试。` : ""),
          `Google Drive has ${stats.mirrored} matching copies. Uploaded ${stats.uploaded} this run.` +
            (stats.missing ? ` ${stats.missing} attachments are missing locally and on Google Drive.` : "") +
            (stats.failed ? ` ${stats.failed} failed and can be retried.` : "")
        );

    const box = element("feedback");
    box.textContent = feedback;
    box.setAttribute("data-kind", feedbackKind);
    box.hidden = !feedback;
    label("connect", account ? tr("重新授权…", "Reconnect…") : tr("连接 Google Drive…", "Connect Google Drive…"));
    label("toggle", enabled ? tr("暂停 Drive 同步", "Pause Drive sync") : tr("启用 Drive 同步", "Enable Drive sync"));
    element("sync").hidden = !enabled;
    element("toggle").hidden = !account;
    element("check").hidden = !account;
    element("disconnect").hidden = !account;
    element("connect").classList.toggle("zgd-primary", !account);
    element("toggle").classList.toggle("zgd-primary", Boolean(account) && !enabled);
    for (const suffix of ["sync", "connect", "check", "toggle", "disconnect"]) {
      element(suffix).disabled = !service || busy;
    }
    label("note", mode === "dual"
      ? tr(
          `右上角的同步按钮会更新文献条目和附件。缺文件时先尝试${webdav}，再从 Google Drive 恢复匹配的副本。`,
          `The top-right sync button updates library data and attachments. Missing files are checked in ${webdav} first, then restored from Google Drive when versions match.`)
      : tr("要同时使用 WebDAV，请先在「账户」里启用并配置 WebDAV 附件同步。",
          "To use WebDAV alongside Drive, enable and configure WebDAV attachment sync in Account."));

  }

  async function run(action) {
    if (busy) return;
    const service = getGoogleDriveSync();
    if (!service) return;
    busy = true;
    feedback = "";
    try {
      render();
      await action(service);
    } catch (error) {
      feedbackKind = "error";
      feedback = error.message || String(error);
    } finally {
      busy = false;
      render();
    }
  }

  async function connect(service) {
    const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
    const picker = new FilePicker();
    picker.init(window, tr("选择 Google OAuth 桌面应用 JSON", "Select the Google OAuth Desktop app JSON"), picker.modeOpen);
    picker.appendFilter("JSON", "*.json");
    if (await picker.show() !== picker.returnOK) return;
    feedbackKind = "info";
    feedback = tr("请在系统浏览器中完成 Google 授权…", "Finish authorizing Google in your system browser…");
    render();
    await service.connect(await Zotero.File.getContentsAsync(picker.file, "utf-8", 32768));
    feedback = "";
  }

  document.addEventListener("showing", event => {
    if (event.target.id !== rootId) return;
    if (root !== event.target) {
      root = event.target;
      label("data-label", tr("条目与笔记", "Items and notes"));
      label("files-label", tr("我的文库附件", "My Library attachments"));
      label("sync", tr("立即同步", "Sync now"));
      element("sync").addEventListener("click", () => run(async service => {
        feedbackKind = "info";
        feedback = tr("Zotero 正在同步…", "Zotero is syncing…");
        render();
        await service.syncNow();
        feedback = "";
      }));
      label("check", tr("验证连接", "Verify connection"));
      label("disconnect", tr("断开连接", "Disconnect"));
      label("setup", tr("OAuth 桌面应用设置说明", "OAuth Desktop app setup"));
      element("connect").addEventListener("click", () => run(connect));
      element("check").addEventListener("click", () => run(async service => {
        await service.verify();
        feedbackKind = "success";
        feedback = tr("Google Drive API 连接正常。", "Google Drive API connection verified.");
      }));
      element("toggle").addEventListener("click", () => run(async service => {
        const wasEnabled = service.enabled();
        await service.changeEnabled(!wasEnabled);
        feedbackKind = "success";
        feedback = wasEnabled
          ? tr("已暂停 Google Drive 附件同步。", "Google Drive attachment sync paused.")
          : tr("已启用 Google Drive 附件同步。", "Google Drive attachment sync enabled.");
      }));
      element("disconnect").addEventListener("click", () => run(async service => {
        await service.disconnect();
        feedbackKind = "info";
        feedback = tr("已断开 Google Drive 连接。", "Google Drive disconnected.");
      }));
      element("setup").addEventListener("click", () => Zotero.launchURL(
        "https://developers.google.com/identity/protocols/oauth2/native-app#creatingcred"));
    }
    render();
  }, true);
})();
