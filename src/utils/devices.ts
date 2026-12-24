// "window" doesn't exist when this module is used by the local MCP server.
const ua = typeof window === "undefined" ? "" : window.navigator.userAgent.toLowerCase();

const _isMac = ua.indexOf("mac os x") !== -1;
export function isMac(): boolean {
  return _isMac;
}

export function isTouchDevice() {
  return "ontouchstart" in window || navigator.maxTouchPoints > 0;
}

export function isFileAccessAvailable() {
  return "showDirectoryPicker" in window;
}

export function isEyedropperAvailable() {
  return "EyeDropper" in window;
}

export function isPointerLockAvailable() {
  return !!Element.prototype.requestPointerLock;
}

export type ModifierOptions = {
  // "Command" key is also treated as Ctrl key
  // When those keys need to be distinguished, check "command" value and use "isMac" in "devices.ts"
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  command?: boolean;
};

export interface ModifiedEvent {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

interface ModifiedMouseEvent extends ModifiedEvent {
  button: number;
}

interface ModifiedKeyboardEvent extends ModifiedEvent {
  key: string;
}

export function isCtrlOrMeta(e: ModifiedEvent): boolean {
  return !!e.ctrlKey || !!e.metaKey;
}

export function isAltOrOpt(e: ModifiedEvent): boolean {
  return !!e.altKey;
}

export function getCtrlOrMetaStr(): string {
  return isMac() ? "⌘" : "Ctrl";
}

export function getAltOrOptionStr(): string {
  return isMac() ? "⌥" : "Alt";
}

export function switchClick(
  e: ModifiedEvent,
  callbacks: { plain?: () => void; shift?: () => void; ctrl?: () => void },
) {
  if (isCtrlOrMeta(e)) {
    callbacks.ctrl?.();
  } else if (e.shiftKey) {
    callbacks.shift?.();
  } else {
    callbacks.plain?.();
  }
}

export type MouseOptions = ModifierOptions & { button: number };

export function getModifierOptions(e: ModifiedEvent): ModifierOptions {
  return {
    shift: e.shiftKey,
    ctrl: isCtrlOrMeta(e),
    alt: isAltOrOpt(e),
    command: e.metaKey,
  };
}

export function getMouseOptions(e: ModifiedMouseEvent): MouseOptions {
  const options = getModifierOptions(e);
  if (isMac() && e.button === 0 && e.ctrlKey)
    return {
      ...options,
      button: 2,
      ctrl: false,
    };

  return {
    ...options,
    button: e.button,
    // For Mac, "ctrl+left click" should be treated as "right click"
    // => Turn off "ctrl" as a modifier for pointer down event.
    ctrl: isMac() && e.ctrlKey ? false : options.ctrl,
  };
}

/**
 * When "key" is capital case, "shift" is true
 */
export type KeyOptions = ModifierOptions & { key: string };

export function getKeyOptions(e: ModifiedKeyboardEvent): KeyOptions {
  return {
    ...getModifierOptions(e),
    key: e.key,
  };
}

export function isCopyPasteKeyevent(option: KeyOptions): boolean {
  return !option.shift && !!option.ctrl && (option.key === "v" || option.key === "c");
}
