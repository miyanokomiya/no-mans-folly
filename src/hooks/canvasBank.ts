import { useMemo } from "react";
import { newCanvasBank } from "../composables/canvasBank";
import { ShapeStore } from "../stores/shapes";

/**
 * Returns a canvas bank that is renewed whenever the shape store changes.
 */
export function useCanvasBank(shapeStore: ShapeStore) {
  // React Compiler ignores dependencies that the function doesn't use, so that it would never renew the bank.
  "use no memo";

  return useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    shapeStore; // For exhaustive-deps
    return newCanvasBank();
  }, [shapeStore]);
}
