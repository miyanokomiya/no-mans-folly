import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { newImageWaiter } from "./imageStore";
import { newCallback } from "../utils/stateful/reactives";

describe("newImageWaiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const images = new Map<string, any>([["loaded", {}]]);
    const callback = newCallback<[string, HTMLImageElement]>();
    const { wait } = newImageWaiter({ getImage: (id) => images.get(id), watch: callback.bind }, 5000);
    async function isDone(promise: Promise<void>) {
      let done = false;
      promise.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(0);
      return done;
    }
    const unload = (id: string) => images.delete(id);
    const load = (id: string) => {
      images.set(id, {});
      callback.dispatch([id, {} as any]);
    };
    return { wait, isDone, load, unload };
  }

  test("should wait until all images are loaded", async () => {
    const { wait, isDone, load } = setup();
    expect(await isDone(wait(["loaded"]))).toBe(true);
    const promise = wait(["loaded", "a", "b"]);
    load("a");
    expect(await isDone(promise)).toBe(false);
    load("b");
    expect(await isDone(promise)).toBe(true);
  });

  test("should wait again for images that were loaded late and dropped", async () => {
    const { wait, isDone, load, unload } = setup();
    wait(["a"]);
    await vi.advanceTimersByTimeAsync(6000);
    load("a");
    unload("a");
    const promise = wait(["a"]);
    expect(await isDone(promise)).toBe(false);
    load("a");
    expect(await isDone(promise)).toBe(true);
  });

  test("should give up images that take too long, and never wait for them again", async () => {
    const { wait, isDone } = setup();
    const promise = wait(["a"]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await isDone(promise)).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await isDone(promise)).toBe(true);
    expect(await isDone(wait(["a"]))).toBe(true);
    const other = wait(["a", "b"]);
    expect(await isDone(other)).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await isDone(other)).toBe(true);
  });
});
