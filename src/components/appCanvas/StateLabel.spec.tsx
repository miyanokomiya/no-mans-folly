import { afterEach, describe, expect, test } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { StateLabel } from "./StateLabel";
import { AppStateMachineContext } from "../../contexts/AppContext";
import { ModeStateBase, newStateMachine } from "../../composables/states/core";

describe("StateLabel", () => {
  afterEach(() => {
    cleanup();
  });

  test("should follow the state of the state machine", () => {
    const newState = (label: string): ModeStateBase<object, any> => ({
      getLabel: () => label,
      handleEvent: (_, e) => () => newState(e.type),
    });
    const sm = newStateMachine<object, any>(
      () => ({ getTimestamp: Date.now }),
      () => newState("A"),
    );
    const { container } = render(
      <AppStateMachineContext.Provider value={sm}>
        <StateLabel />
      </AppStateMachineContext.Provider>,
    );
    expect(container.textContent).toBe("A");
    act(() => sm.handleEvent({ type: "B" }));
    expect(container.textContent).toBe("B");
  });
});
