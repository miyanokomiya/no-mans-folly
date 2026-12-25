import { useTranslation } from "react-i18next";
import { isRemoteMcpAvailable } from "../composables/realtime/remoteMcp";
import { useWebsocketClient } from "../hooks/realtimeHooks";
import { DisclosureField } from "./atoms/DisclosureField";
import { LocalMcpPanel } from "./LocalMcpPanel";
import { RemoteMcpPanel } from "./RemoteMcpPanel";

export const AiPanel: React.FC = () => {
  const { t } = useTranslation();
  const localConnected = useWebsocketClient()?.kind === "local-mcp";

  if (!isRemoteMcpAvailable()) {
    return (
      <div className="flex flex-col gap-2">
        <h3 className="text-lg font-bold flex items-center gap-2">
          {t("local_mcp.title")}
          <BetaLabel />
        </h3>
        <LocalMcpPanel />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <RemoteMcpPanel badge={<BetaLabel />} />
      <DisclosureField
        label={t("local_mcp.advanced") + (localConnected ? ` (${t("realtime.connected")})` : "")}
        storageKey="ai-panel-local"
      >
        <LocalMcpPanel />
      </DisclosureField>
    </div>
  );
};

const BetaLabel: React.FC = () => {
  const { t } = useTranslation();
  return <span className="px-1 border border-gray-400 rounded-xs text-xs font-normal">{t("remote_mcp.beta")}</span>;
};
