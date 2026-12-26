import { isRemoteMcpAvailable } from "./composables/realtime/remoteMcp";

export const loadEmojiPicker = () => import("./components/molecules/_EmojiPicker");
export const loadRemoteMcpServer = () => import("./mcp/remoteServer");

/** Once loaded, modules are available in this page even after their files are gone. */
export function preloadLazyModules() {
  loadEmojiPicker().catch(() => {});
  if (isRemoteMcpAvailable()) loadRemoteMcpServer().catch(() => {});
}
