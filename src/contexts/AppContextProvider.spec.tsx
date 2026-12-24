import { afterEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { memo, useContext } from "react";
import { AppCanvasProvider } from "./AppContextProvider";
import { ImageStoreContext, SetAppStateContext } from "./AppContext";
import { newUserSettingStore } from "../stores/userSettingStore";
import { createStyleScheme } from "../models/factories";
import { newImageStore } from "../composables/imageStore";

describe("AppCanvasProvider", () => {
  afterEach(() => {
    cleanup();
  });

  test("ImageStoreContext: should provide the latest image store and only notify its replacement", () => {
    let setCtx: (val: any) => void = () => {};
    const onRender = vi.fn();
    const Setter = memo(function Setter() {
      setCtx = useContext(SetAppStateContext);
      return undefined;
    });
    const Consumer = memo(function Consumer() {
      onRender(useContext(ImageStoreContext));
      return undefined;
    });

    const acctx: any = { userSettingStore: newUserSettingStore({}), getStyleScheme: createStyleScheme };
    render(
      <AppCanvasProvider acctx={acctx} toastMessages={[]} showToastMessage={() => {}}>
        <Setter />
        <Consumer />
      </AppCanvasProvider>,
    );

    const imageStore = newImageStore();
    act(() => setCtx({ getImageStore: () => imageStore, getScale: () => 1 }));
    expect(onRender).toHaveBeenLastCalledWith(imageStore);

    const count = onRender.mock.calls.length;
    act(() => setCtx({ getImageStore: () => imageStore, getScale: () => 2 }));
    expect(onRender).toHaveBeenCalledTimes(count);
  });
});
