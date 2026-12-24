import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TextEditor } from "./TextEditor";

describe("TextEditor", () => {
  afterEach(() => {
    cleanup();
  });

  test("should focus the textarea on every render", () => {
    const { rerender } = render(<TextEditor position={{ x: 0, y: 0 }} />);
    const textarea = screen.getByRole("textbox");
    expect(document.activeElement).toBe(textarea);

    textarea.blur();
    expect(document.activeElement).not.toBe(textarea);

    rerender(<TextEditor position={{ x: 1, y: 0 }} />);
    expect(document.activeElement).toBe(textarea);
  });
});
