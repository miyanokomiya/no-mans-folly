import { useEffect, useState, useSyncExternalStore } from "react";
import { registerSW } from "virtual:pwa-register";
import { newAppUpdate } from "../composables/appUpdate";
import { preloadLazyModules } from "../lazyModules";

export function useAppUpdate() {
  // Files of this version are gone once any tab switches to the new one, so load the rest of them beforehand.
  const [appUpdate] = useState(() => newAppUpdate({ onReady: preloadLazyModules }));
  const status = useSyncExternalStore(appUpdate.watch, appUpdate.getStatus);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let unmounted = false;
    registerSW({
      onRegisteredSW(_, registration) {
        if (registration && !unmounted) stop = appUpdate.start(registration);
      },
      // Without this, all tabs reload when any of them switches to the new version.
      onNeedReload() {},
    });
    return () => {
      unmounted = true;
      stop?.();
    };
  }, [appUpdate]);

  return { status, update: appUpdate.update, dismiss: appUpdate.dismiss };
}
