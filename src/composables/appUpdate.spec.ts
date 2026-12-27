import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newAppUpdate } from "./appUpdate";

const HOUR = 60 * 60 * 1000;

class FakeWorker extends EventTarget {
  state = "installing";
  postMessage = vi.fn();
  changeState(state: string) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class FakeRegistration extends EventTarget {
  active: FakeWorker | null = new FakeWorker();
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  update = vi.fn(() => Promise.resolve());

  find() {
    const worker = new FakeWorker();
    this.installing = worker;
    this.dispatchEvent(new Event("updatefound"));
    return worker;
  }
  findAndInstall() {
    const worker = this.find();
    this.installing = null;
    this.waiting = worker;
    worker.changeState("installed");
    return worker;
  }
}

describe("newAppUpdate", () => {
  let stop: (() => void) | undefined;
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup(registration = new FakeRegistration()) {
    const reloadPage = vi.fn();
    const onReady = vi.fn();
    const target = newAppUpdate({ reloadPage, onReady });
    stop = target.start(registration as any);
    return { target, registration, reloadPage, onReady };
  }

  test("should check for new versions right away and every hour", () => {
    const { registration } = setup();
    expect(registration.update).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HOUR - 1);
    expect(registration.update).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(registration.update).toHaveBeenCalledTimes(2);
    stop?.();
    vi.advanceTimersByTime(HOUR * 2);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  test("should put off checking until the page gets visible", () => {
    const { registration } = setup();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    vi.advanceTimersByTime(HOUR * 3);
    expect(registration.update).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(registration.update).toHaveBeenCalledTimes(2);
  });

  test("should tell when a new version is ready, and never reload by itself", () => {
    const { target, registration, reloadPage, onReady } = setup();
    const worker = registration.find();
    expect(target.getStatus()).toBe("none");
    worker.changeState("installed");
    expect(target.getStatus()).toBe("available");
    expect(onReady).toHaveBeenCalledTimes(1);

    // Another tab switches to the new version.
    worker.changeState("activated");
    expect(reloadPage).not.toHaveBeenCalled();
  });

  test("should tell about the version found before the page loads", () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    expect(setup(registration).target.getStatus()).toBe("available");
  });

  test("should ignore the first installation", () => {
    const registration = new FakeRegistration();
    registration.active = null;
    const { target } = setup(registration);
    expect(registration.update).not.toHaveBeenCalled();
    registration.findAndInstall();
    expect(target.getStatus()).toBe("none");
  });

  test("should tell about another version after being dismissed", () => {
    const { target, registration } = setup();
    registration.findAndInstall();
    target.dismiss();
    expect(target.getStatus()).toBe("dismissed");
    registration.findAndInstall();
    expect(target.getStatus()).toBe("available");
  });

  test("should reload once the new version takes over", () => {
    const { target, registration, reloadPage } = setup();
    const worker = registration.findAndInstall();
    target.update();
    target.update();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(target.getStatus()).toBe("updating");
    expect(reloadPage).not.toHaveBeenCalled();
    worker.changeState("activated");
    expect(reloadPage).toHaveBeenCalledTimes(1);
    expect(target.getStatus()).toBe("available");
    vi.advanceTimersByTime(HOUR);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  test("should give up when the browser doesn't switch the version soon, and let the user try again", () => {
    const { target, registration, reloadPage } = setup();
    const worker = registration.findAndInstall();
    target.update();
    vi.advanceTimersByTime(4999);
    expect(target.getStatus()).toBe("updating");
    vi.advanceTimersByTime(1);
    expect(target.getStatus()).toBe("delayed");

    // The page shouldn't reload out of the blue.
    registration.waiting = null;
    worker.changeState("activated");
    expect(reloadPage).not.toHaveBeenCalled();
    target.update();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  test("should switch to the newer version when it replaces the one being switched to", () => {
    const { target, registration, reloadPage } = setup();
    const worker = registration.findAndInstall();
    target.update();
    worker.changeState("redundant");
    const newer = registration.findAndInstall();
    expect(target.getStatus()).toBe("updating");
    expect(newer.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    newer.changeState("activated");
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  test("should not reload again when another tab switches to a newer version later", () => {
    const { target, registration, reloadPage } = setup();
    const worker = registration.findAndInstall();
    target.update();
    registration.waiting = null;
    // The user may stay on the page by canceling this reload.
    worker.changeState("activated");
    expect(reloadPage).toHaveBeenCalledTimes(1);

    const newer = registration.findAndInstall();
    worker.changeState("redundant");
    newer.changeState("activated");
    expect(newer.postMessage).not.toHaveBeenCalled();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  test("should just reload when another tab has already switched the version", () => {
    const { target, registration, reloadPage } = setup();
    registration.findAndInstall();
    registration.waiting = null;
    target.update();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });
});
