const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/drive.appdata";
const REALM = "Zotero Browser Google Drive";
const CALLBACK_PATH = "/zotero-browser/google-drive";

export function parseDesktopClient(json) {
  let client;
  try {
    client = JSON.parse(json)?.installed;
  } catch {
    // Report an actionable error for malformed JSON and for the wrong client type.
  }
  if (!/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(client?.client_id ?? "") ||
      (client.client_secret && typeof client.client_secret !== "string")) {
    throw new Error("Select the OAuth JSON for a Google Cloud Desktop app.");
  }
  return { clientId: client.client_id, clientSecret: client.client_secret || "" };
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function createOAuth({ Services, launchURL, openCallback, fetchHTTP = fetch }) {
  let authorization;
  let pendingRefresh;
  let access;

  function login() {
    return Services.logins.findLogins(new URL(TOKEN_URL).origin, null, REALM)[0];
  }

  function stored() {
    const entry = login();
    return entry ? JSON.parse(entry.password) : null;
  }

  async function save(value) {
    const entry = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
    entry.init(new URL(TOKEN_URL).origin, null, REALM, "Google Drive", JSON.stringify(value), "", "");
    const previous = login();
    if (previous) {
      Services.logins.modifyLogin(previous, entry);
    } else {
      await Services.logins.addLoginAsync(entry);
    }
  }

  async function exchange(client, fields, signal) {
    const body = new URLSearchParams({ ...fields, client_id: client.clientId });
    if (client.clientSecret) body.set("client_secret", client.clientSecret);
    const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const abort = new AbortController();
    const cancel = () => abort.abort();
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    const timeout = setTimeout(cancel, 30000);
    try {
      const response = await fetchHTTP(TOKEN_URL, {
        method: "POST", body, signal: abort.signal, credentials: "omit", redirect: "error",
      });
      const token = await response.json();
      if (!response.ok || !token.access_token || !(Number(token.expires_in) > 0)) {
        const reason = /^[a-z_]+$/.test(token.error ?? "") ? `: ${token.error}` : "";
        throw new Error(`Google authorization failed (HTTP ${response.status}${reason}). Reconnect in Google Drive Sync.`);
      }
      return token;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
    }
  }

  function remember(token) {
    access = { token: token.access_token, expiresAt: Date.now() + Number(token.expires_in) * 1000 };
    return access.token;
  }

  async function authorize(client, identify) {
    if (authorization) throw new Error("Google authorization is already in progress.");
    const abort = new AbortController();
    authorization = abort;
    let callback;
    try {
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
      const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      callback = openCallback(state, abort.signal);
      const auth = new URL(AUTH_URL);
      auth.search = new URLSearchParams({
        response_type: "code", client_id: client.clientId, redirect_uri: callback.url, scope: SCOPE,
        access_type: "offline", prompt: "consent select_account", state,
        code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: "S256",
      });
      callback.code.catch(() => {});
      await launchURL(auth.href);
      const code = await callback.code;
      callback.close();
      const token = await exchange(client, {
        grant_type: "authorization_code", code,
        code_verifier: verifier, redirect_uri: callback.url,
      }, abort.signal);
      if (!token.refresh_token) throw new Error("Google did not grant offline access. Reconnect and approve access.");
      const account = await identify(token.access_token, abort.signal);
      const previous = stored();
      if (previous && (previous.accountId !== account.permissionId || previous.clientId !== client.clientId)) {
        throw new Error("This is a different Google account or OAuth client. Disconnect the current account first.");
      }
      await save({ ...client, accountId: account.permissionId, email: account.emailAddress, refreshToken: token.refresh_token });
      remember(token);
    } finally {
      callback?.close();
      authorization = null;
    }
  }

  async function getToken(rejectedToken) {
    if (access && access.token !== rejectedToken && access.expiresAt - Date.now() > 60000) {
      return access.token;
    }
    if (!pendingRefresh) {
      const config = stored();
      if (!config?.refreshToken) throw new Error("Connect Google Drive in Zotero Settings.");
      pendingRefresh = (async () => {
        const token = await exchange(config, { grant_type: "refresh_token", refresh_token: config.refreshToken });
        if (token.refresh_token && token.refresh_token !== config.refreshToken) {
          await save({ ...config, refreshToken: token.refresh_token });
        }
        return remember(token);
      })().finally(() => { pendingRefresh = null; });
    }
    return pendingRefresh;
  }

  return {
    authorize, getToken,
    account() {
      const config = stored();
      return config ? config.email || "Google Drive" : "";
    },
    disconnect: async () => {
      authorization?.abort();
      if (pendingRefresh) await pendingRefresh.catch(() => {});
      const entry = login();
      if (entry) Services.logins.removeLogin(entry);
      access = null;
    },
    stop: () => authorization?.abort(),
  };
}

export function openLoopbackCallback(state, signal) {
  const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const { HttpServer } = ChromeUtils.importESModule("chrome://remote/content/server/httpd.sys.mjs");
  const server = new HttpServer();
  server.start(-1);
  const port = server.identity.primaryPort;
  server.identity.add("http", "127.0.0.1", port);
  let finish;
  let timeout;
  let closed = false;

  const code = new Promise((resolve, reject) => {
    finish = { resolve, reject };
  });

  function cancel() {
    finish.reject(new Error("Google authorization was canceled."));
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    server.stop(() => {});
  }

  timeout = setTimeout(() => finish.reject(new Error("Google authorization timed out.")), 180000);
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  server.registerPathHandler(CALLBACK_PATH, (request, response) => {
    const params = new URLSearchParams(request.queryString);
    const authCode = params.get("code");
    const matched = request.method === "GET" && request.host === "127.0.0.1" &&
      params.getAll("state").length === 1 && params.get("state") === state;
    const ok = matched && params.getAll("code").length === 1 && authCode && !params.has("error");
    response.setStatusLine(request.httpVersion, ok ? 200 : 400, ok ? "OK" : "Bad Request");
    response.setHeader("Content-Type", "text/plain; charset=utf-8", false);
    response.setHeader("Cache-Control", "no-store", false);
    response.setHeader("Referrer-Policy", "no-referrer", false);
    response.write(ok ? "Google authorization received. Return to Zotero." : "Google authorization could not be completed.");
    if (ok) finish.resolve(authCode);
    else if (matched) finish.reject(new Error("Google authorization was declined or did not return a code."));
  });
  return { url: `http://127.0.0.1:${port}${CALLBACK_PATH}`, code, close };
}
