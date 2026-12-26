/**
 * Replaces both "https://apis.google.com/js/api.js" and "https://accounts.google.com/gsi/client".
 * This has only what the app and "react-google-drive-picker" use.
 */
(() => {
  if (window.gapi) return;

  const DRIVE_ORIGIN = "https://www.googleapis.com";
  const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
  let accessToken = "";

  /** Unlike "fetch", this rejects with the response when it isn't successful. */
  async function request({ path, method = "GET", params = {}, headers = {}, body }, token = accessToken) {
    const url = new URL(path, DRIVE_ORIGIN);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));

    let res;
    try {
      res = await fetch(url, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body });
    } catch {
      const message = "A network error occurred, and the request could not be completed.";
      throw { result: { error: { code: -1, message } }, body: null, headers: null, status: null, statusText: null };
    }

    const text = await res.text();
    const ret = {
      result: text ? JSON.parse(text) : false,
      body: text,
      headers: Object.fromEntries(res.headers),
      status: res.status,
      statusText: res.statusText,
    };
    if (!res.ok) throw ret;
    return ret;
  }

  const client = {
    init: async () => {},
    setToken: (token) => (accessToken = token?.access_token ?? ""),
    request,
  };

  window.gapi = {
    load(name, option) {
      const callback = typeof option === "function" ? option : option?.callback;
      setTimeout(() => {
        // It isn't available until it's loaded.
        if (name.split(":").includes("client")) window.gapi.client = client;
        callback?.();
      });
    },
  };

  class DocsView {
    setMimeTypes = () => this;
    setIncludeFolders = () => this;
    setSelectFolderEnabled = () => this;
    setParent = () => this;
  }

  class PickerBuilder {
    #token = "";
    #callback = () => {};
    setAppId = () => this;
    setDeveloperKey = () => this;
    setLocale = () => this;
    setOrigin = () => this;
    addView = () => this;
    enableFeature = () => this;
    setOAuthToken(token) {
      this.#token = token;
      return this;
    }
    setCallback(callback) {
      this.#callback = callback;
      return this;
    }
    build() {
      return { setVisible: (visible) => visible && openPicker(this.#token, this.#callback) };
    }
  }

  window.google = {
    picker: {
      DocsView,
      DocsUploadView: DocsView,
      PickerBuilder,
      ViewId: { DOCS: "all", FOLDERS: "folders" },
      Feature: {},
    },
  };

  function createElement(tag, props, ...children) {
    const elm = Object.assign(document.createElement(tag), props);
    elm.append(...children);
    return elm;
  }

  async function openPicker(token, callback) {
    // The token of the picker has nothing to do with "gapi.client".
    const requestByPicker = (args) => request(args, token);
    const buttonStyle = "display:block;width:100%;padding:8px;margin:4px 0;border:1px solid #999;text-align:left";
    const list = createElement("div", { style: "overflow:auto;max-height:50vh" });
    const input = createElement("input", {
      placeholder: "New folder",
      style: "flex:1;border:1px solid #999;padding:8px",
    });
    const form = createElement(
      "form",
      { style: "display:flex;gap:8px" },
      input,
      createElement("button", { type: "submit", textContent: "Create" }),
    );
    const cancel = createElement("button", { type: "button", textContent: "Cancel", style: "margin-top:16px" });
    const dialog = createElement(
      "div",
      {
        role: "dialog",
        ariaLabel: "Fake Google Drive",
        style:
          "position:fixed;inset:0;margin:auto;width:360px;height:fit-content;z-index:9999;padding:16px;background:#fff;border:4px dashed #f80",
      },
      createElement("h2", { textContent: "Fake Google Drive", style: "font-weight:bold" }),
      list,
      form,
      cancel,
    );

    const close = (data) => {
      dialog.remove();
      callback(data);
    };
    cancel.onclick = () => close({ action: "cancel" });
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!input.value) return;
      const boundary = "fake-boundary";
      const metadata = { name: input.value, mimeType: FOLDER_MIME_TYPE, parents: ["root"] };
      await requestByPicker({
        path: "/upload/drive/v3/files",
        method: "POST",
        params: { uploadType: "multipart" },
        headers: { "Content-Type": `multipart/related; boundary="${boundary}"` },
        body: `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}--`,
      });
      input.value = "";
      await refresh();
    };

    async function refresh() {
      const query = `'root' in parents and mimeType='${FOLDER_MIME_TYPE}' and trashed=false`;
      const res = await requestByPicker({ path: "/drive/v3/files", params: { q: query, pageSize: 1000 } });
      list.replaceChildren(
        ...res.result.files.map(({ id, name, mimeType }) =>
          createElement("button", {
            type: "button",
            textContent: name,
            style: buttonStyle,
            onclick: () => {
              const url = `https://drive.google.com/drive/folders/${id}`;
              close({ action: "picked", docs: [{ id, name, mimeType, url, type: "folder" }] });
            },
          }),
        ),
      );
    }

    document.body.append(dialog);
    callback({ action: "loaded" });
    await refresh();
  }
})();
