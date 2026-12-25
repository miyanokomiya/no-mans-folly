import { describe, expect, test, vi } from "vitest";
import { newKeyedQueue } from "./keyedQueue";

describe("newKeyedQueue", () => {
  test("should run processes having the same key one by one, even when one of them fails", async () => {
    const queue = newKeyedQueue();
    let reject!: (e: Error) => void;
    const first = queue.run("a", () => new Promise((_, r) => (reject = r)));
    const second = vi.fn(async () => 2);
    const other = vi.fn(async () => 3);
    const secondResult = queue.run("a", second);
    queue.run("b", other);
    expect(other).toHaveBeenCalled();
    await Promise.resolve();
    expect(second).not.toHaveBeenCalled();

    const settled = queue.settle();
    reject(new Error("failed"));
    await expect(first).rejects.toThrow("failed");
    await expect(secondResult).resolves.toBe(2);
    await settled;
  });
});
