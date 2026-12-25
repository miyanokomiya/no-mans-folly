import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Dialog } from "./Dialog";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function pressEscape() {
  const elm = document.querySelector("dialog")!;
  // Browsers close dialogs by themselves without asking the owner.
  act(() => {
    if (elm.open) elm.close();
    vi.runAllTimers();
  });
}

describe("Dialog", () => {
  test("should tell the owner when the browser closes it", () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose}>
        a
      </Dialog>,
    );
    pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("should show it again when the owner keeps it open", () => {
    render(
      <Dialog open required>
        a
      </Dialog>,
    );
    pressEscape();
    expect(document.querySelector("dialog")!.open).toBe(true);
  });

  test("should not show it again when the owner closes it", () => {
    const ret = render(
      <Dialog open onClose={() => ret.rerender(<Dialog open={false}>a</Dialog>)}>
        a
      </Dialog>,
    );
    pressEscape();
    expect(document.querySelector("dialog")).toBe(null);
  });
});
