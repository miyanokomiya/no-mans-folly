import { expect, describe, test, beforeEach, afterEach, vi } from "vitest";
import { createElement, useCallback, useRef } from "react";
import { render, renderHook, act, cleanup } from "@testing-library/react";
import { useCanvas } from "./canvas";

describe("useCanvas", () => {
  const wrapper = document.createElement("div");
  wrapper.getBoundingClientRect = () => ({ x: 10, y: 20, width: 100, height: 200 }) as DOMRect;
  const getWrapper = () => wrapper;

  beforeEach(() => {
    cleanup();
    localStorage.clear();
  });

  describe("viewSize", () => {
    const observed = new Map<Element, () => void>();

    // The wrapper is null in the first render since the ref is attached in the commit phase.
    const Target = ({ wrapperKey }: { wrapperKey?: string }) => {
      const ref = useRef<HTMLDivElement>(null);
      const getWrapper = useCallback(() => ref.current, []);
      const { viewSize } = useCanvas(getWrapper);
      const size = `${viewSize.width}x${viewSize.height}`;
      return createElement(
        "div",
        { "data-testid": "root", "data-size": size },
        wrapperKey ? createElement("div", { key: wrapperKey, ref, "data-testid": wrapperKey }) : undefined,
      );
    };

    function resize(elm: HTMLElement, width: number, height: number) {
      elm.getBoundingClientRect = () => ({ x: 0, y: 0, width, height }) as DOMRect;
      act(() => observed.get(elm)?.());
    }

    beforeEach(() => {
      observed.clear();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          private targets: Element[] = [];
          constructor(private callback: () => void) {}
          observe(elm: Element) {
            this.targets.push(elm);
            observed.set(elm, this.callback);
          }
          disconnect() {
            this.targets.forEach((elm) => observed.delete(elm));
          }
        },
      );
    });

    afterEach(() => {
      cleanup();
      vi.unstubAllGlobals();
    });

    test("should follow the wrapper size when the wrapper is null in the first render", () => {
      const { getByTestId } = render(createElement(Target, { wrapperKey: "a" }));
      expect(getByTestId("root").dataset.size).toBe("600x100");
      resize(getByTestId("a"), 300, 400);
      expect(getByTestId("root").dataset.size).toBe("300x400");
      resize(getByTestId("a"), 500, 600);
      expect(getByTestId("root").dataset.size).toBe("500x600");
    });

    test("should follow the wrapper when it is mounted later, replaced or unmounted", () => {
      const { getByTestId, rerender } = render(createElement(Target));
      expect(observed.size).toBe(0);

      rerender(createElement(Target, { wrapperKey: "a" }));
      const a = getByTestId("a");
      expect([...observed.keys()]).toEqual([a]);

      rerender(createElement(Target, { wrapperKey: "b" }));
      const b = getByTestId("b");
      expect([...observed.keys()]).toEqual([b]);
      resize(b, 300, 400);
      expect(getByTestId("root").dataset.size).toBe("300x400");

      rerender(createElement(Target));
      expect(observed.size).toBe(0);
    });
  });

  describe("view transition", () => {
    test("should pan the viewport", () => {
      const rendered = renderHook(() => useCanvas(getWrapper));
      act(() => {
        rendered.result.current.setMousePoint({ x: 0, y: 0 });
      });
      act(() => {
        rendered.result.current.startMoving();
      });
      act(() => {
        rendered.result.current.panView({
          start: { x: 0, y: 0 },
          current: { x: -10, y: -20 },
          scale: 1,
        });
      });
      expect(rendered.result.current.viewToCanvas({ x: 10, y: 10 })).toEqual({ x: 20, y: 30 });
    });

    test("should fit the range", () => {
      const rendered = renderHook(() => useCanvas(getWrapper));
      act(() => {
        rendered.result.current.setViewSize({ width: 100, height: 200 });
      });
      act(() => {
        rendered.result.current.setViewport({
          x: -50,
          y: -100,
          width: 100,
          height: 200,
        });
      });
      expect(rendered.result.current.viewOrigin).toEqual({ x: -50, y: -100 });
      expect(rendered.result.current.scale).toBe(1);

      act(() => {
        rendered.result.current.setViewport({
          x: 0,
          y: 0,
          width: 200,
          height: 400,
        });
      });
      expect(rendered.result.current.viewOrigin).toEqual({ x: 0, y: 0 });
      expect(rendered.result.current.scale).toBe(2);

      act(() => {
        rendered.result.current.setViewport();
      });
      expect(rendered.result.current.viewOrigin).toEqual({ x: -50, y: -100 });
      expect(rendered.result.current.scale).toBe(1);
    });

    test("should zoom in and out the viewport", () => {
      const rendered = renderHook(() => useCanvas(getWrapper));
      act(() => {
        rendered.result.current.zoomView(1);
      });
      expect(rendered.result.current.scale).toBeCloseTo(1.1);

      act(() => {
        rendered.result.current.zoomView(-1);
      });
      expect(rendered.result.current.scale).toBeCloseTo(1);

      act(() => {
        rendered.result.current.zoomView(-1);
      });
      expect(rendered.result.current.scale).toBeCloseTo(1 / 1.1);
    });
  });
});
