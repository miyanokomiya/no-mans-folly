import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EmojiPicker } from "./EmojiPicker";

vi.mock("../../lazyModules", () => ({ loadEmojiPicker: () => Promise.reject(new Error("The file is gone")) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("should not take down the app when the picker can't be loaded", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const onClose = vi.fn();
  render(
    <div>
      <button>outside</button>
      <EmojiPicker onClose={onClose} />
    </div>,
  );
  await screen.findByRole("alert");
  fireEvent.click(screen.getByText("outside"));
  expect(onClose).toHaveBeenCalled();
});
