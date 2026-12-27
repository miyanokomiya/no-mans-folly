import { newCallback } from "../utils/stateful/reactives";

const CHECK_INTERVAL = 60 * 60 * 1000;
const TICK_INTERVAL = 10 * 60 * 1000;
const SWITCH_TIMEOUT = 5000;

/**
 * "dismissed" turns into "available" when another version is found.
 * "delayed" means that the browser couldn't switch to the new version yet.
 */
export type AppUpdateStatus = "none" | "available" | "dismissed" | "updating" | "delayed";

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
  /** Exists only while updating. */
  let switchTo: ((worker: ServiceWorker) => void) | undefined;

  function setStatus(next: AppUpdateStatus) {
    if (status === next) return;
    status = next;
    callback.dispatch();
  }

  function handleReady(worker: ServiceWorker) {
    onReady?.();
    if (switchTo) {
      // This version has replaced the one being switched to.
      switchTo(worker);
    } else {
      setStatus("available");
    }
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
          if (worker.state === "installed" && target.active) handleReady(worker);
        },
        { signal },
      );
    };
    target.addEventListener("updatefound", watchInstalling, { signal });
    if (target.waiting && target.active) handleReady(target.waiting);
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
    if (status === "updating") return;

    const current = registration?.waiting;
    if (!current) {
      // Another tab has already switched the version.
      reloadPage();
      return;
    }

    setStatus("updating");
    const controller = new AbortController();
    const stop = (next: AppUpdateStatus) => {
      controller.abort();
      clearTimeout(timer);
      switchTo = undefined;
      setStatus(next);
    };
    // Browsers put off switching for minutes while the current service worker has any request in progress.
    // Reloading the page before that would bring back the current version.
    const timer = setTimeout(() => stop("delayed"), SWITCH_TIMEOUT);

    switchTo = (worker) => {
      worker.addEventListener(
        "statechange",
        () => {
          if (worker.state !== "activated") return;
          // The user may stay on the page by canceling the reload.
          stop("available");
          reloadPage();
        },
        { signal: controller.signal },
      );
      worker.postMessage({ type: "SKIP_WAITING" });
    };
    switchTo(current);
  }

  function dismiss() {
    if (status === "available" || status === "delayed") setStatus("dismissed");
  }

  return { start, update, dismiss, getStatus: () => status, watch: callback.bind };
}
