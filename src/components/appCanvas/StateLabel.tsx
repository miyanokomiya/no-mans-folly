import { useContext, useSyncExternalStore } from "react";
import { AppStateMachineContext } from "../../contexts/AppContext";

export const StateLabel: React.FC = () => {
  const sm = useContext(AppStateMachineContext);
  return useSyncExternalStore(sm.watch, () => sm.getStateSummary().label);
};
