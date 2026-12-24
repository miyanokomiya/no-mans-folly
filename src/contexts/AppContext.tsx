import { createContext } from "react";
import { AppCanvasEvent, AppCanvasStateContext } from "../composables/states/appCanvas/core";
import { StateMachine } from "../composables/states/core";
import { ImageStore } from "../composables/imageStore";

export const AppStateContext = createContext<AppCanvasStateContext>(undefined as any);
export const SetAppStateContext = createContext<React.Dispatch<AppCanvasStateContextPart>>(() => undefined);
export const GetAppStateContext = createContext<() => AppCanvasStateContext>(() => undefined as any);
export const AppStateMachineContext = createContext<StateMachine<AppCanvasEvent>>(undefined as any);

/**
 * This changes only when the image store is replaced, whereas "AppStateContext" changes whenever the viewport moves.
 */
export const ImageStoreContext = createContext<ImageStore>(undefined as any);

type AppCanvasStateContextPart = Omit<
  AppCanvasStateContext,
  | "getTimestamp"
  | "generateUuid"
  | "getShapeStruct"
  | "getStyleScheme"
  | "getUserSetting"
  | "patchUserSetting"
  | "showToastMessage"
  | "assetAPI"
  | "states"
>;
