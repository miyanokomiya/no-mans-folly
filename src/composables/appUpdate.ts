import { newCallback } from "../utils/stateful/reactives";

const CHECK_INTERVAL = 60 * 60 * 1000;
const TICK_INTERVAL = 10 * 60 * 1000;

/** "dismissed" turns into "available" when another version is found. */
export type AppUpdateStatus = "none" | "available" | "dismissed";

interface Option {
  reloadPage?: () => void;
  /** Called every time a new version gets ready, while files of the current version are still available. */
  onReady?: () => void;
}

/**
 * Looks for new versions of the app via its service worker.
 * This never reloads the page unless "update" is called in this tab.
 */
export function newAppUpdate({ reloadPage = () => window.location.reload(), onReady }: Option = {}) {
  const callback = newCallback();
  let status: AppUpdateStatus = "none";
  let registration: ServiceWorkerRegistration | undefined;
  let requested: ServiceWorker | undefined;

  function setStatus(next: AppUpdateStatus) {
    if (status === next) return;
    status = next;
    callback.dispatch();
  }

  function handleReady() {
    onReady?.();
    setStatus("available");
  }

  /** Returns the function to stop checking. */
  function start(target: ServiceWorkerRegistration): () => void {
    registration = target;
    const controller = new AbortController();
    const { signal } = controller;

    const watchInstalling = () => {
      const worker = target.installing;
      worker?.addEventListener(
        "statechange",
        () => {
          // Nothing is active when the app is installed for the first time.
          if (worker.state === "installed" && target.active) handleReady();
        },
        { signal },
      );
    };
    target.addEventListener("updatefound", watchInstalling, { signal });
    if (target.waiting && target.active) handleReady();
    watchInstalling();

    let checkedAt = -Infinity;
    const check = () => {
      if (!target.active || document.visibilityState !== "visible") return;
      if (Date.now() - checkedAt < CHECK_INTERVAL) return;
      checkedAt = Date.now();
      // This fails while offline.
      target.update().catch(() => {});
    };
    // Browsers put off their own check for a while after the page loads, and don't repeat it while the page is open.
    check();
    const timer = setInterval(check, TICK_INTERVAL);
    document.addEventListener("visibilitychange", check, { signal });

    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }

  /** Switches to the new version by reloading this tab. Other tabs stay as they are. */
  function update() {
    const worker = registration?.waiting;
    if (!worker) {
      // Another tab has already switched the version.
      reloadPage();
      return;
    }

    if (requested !== worker) {
      requested = worker;
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated") reloadPage();
        // A newer version has replaced it.
        if (worker.state === "redundant") update();
      });
    }
    worker.postMessage({ type: "SKIP_WAITING" });
  }

  function dismiss() {
    if (status === "available") setStatus("dismissed");
  }

  return { start, update, dismiss, getStatus: () => status, watch: callback.bind };
}
