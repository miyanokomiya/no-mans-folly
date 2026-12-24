import { useCallback, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { isValidLocalMcpToken, LOCAL_MCP_DEFAULT_PORT } from "../composables/realtime/localMcp";
import { closeWSClient, initLocalMcpClient } from "../composables/realtime/websocketChannel";
import { GetAppStateContext } from "../contexts/AppContext";
import { useLocalStorageAdopter } from "../hooks/localStorage";
import { useWebsocketClient } from "../hooks/realtimeHooks";
import { FormButton } from "./atoms/buttons/FormButton";
import { InlineField } from "./atoms/InlineField";
import { TextInput } from "./atoms/inputs/TextInput";

export const LocalMcpPanel: React.FC = () => {
  const { t } = useTranslation();
  const getCtx = useContext(GetAppStateContext);
  const connected = useWebsocketClient()?.kind === "local-mcp";
  const [connecting, setConnecting] = useState(false);
  const [setting, setSetting] = useLocalStorageAdopter({
    key: "local_mcp",
    version: "1",
    initialValue: { port: `${LOCAL_MCP_DEFAULT_PORT}`, token: "" },
    duration: 0,
  });

  const port = /^\d+$/.test(setting.port) ? parseInt(setting.port) : 0;
  const token = setting.token.trim();
  const connectable = 0 < port && port <= 65535 && isValidLocalMcpToken(token);
  const editable = !connected && !connecting;

  const handlePortChange = useCallback((port: string) => setSetting((s) => ({ ...s, port })), [setSetting]);
  const handleTokenChange = useCallback((token: string) => setSetting((s) => ({ ...s, token })), [setSetting]);

  const handleConnect = useCallback(
    async (e: React.SubmitEvent) => {
      e.preventDefault();
      if (!connectable || !editable) return;

      setConnecting(true);
      try {
        await initLocalMcpClient({
          port,
          token,
          onClose: () => getCtx().showToastMessage({ type: "warn", text: t("local_mcp.closed") }),
        });
      } catch {
        getCtx().showToastMessage({ type: "error", text: t("local_mcp.failed") });
      } finally {
        setConnecting(false);
      }
    },
    [connectable, editable, port, token, getCtx, t],
  );

  const handleDisconnect = useCallback(() => {
    closeWSClient();
  }, []);

  function getStatusLabel() {
    if (connected) return t("realtime.connected");
    return connecting ? t("realtime.connecting") : t("realtime.disconnected");
  }

  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-lg font-bold">{t("local_mcp.title")}</h3>
      <InlineField label="Status">
        <span>{getStatusLabel()}</span>
      </InlineField>
      <form onSubmit={handleConnect} className="flex flex-col gap-1">
        <InlineField label={t("local_mcp.port")} inert={!editable}>
          <TextInput value={setting.port} onChange={handlePortChange} placeholder={`${LOCAL_MCP_DEFAULT_PORT}`} />
        </InlineField>
        <InlineField label={t("local_mcp.token")} inert={!editable}>
          <TextInput value={setting.token} onChange={handleTokenChange} placeholder="TOKEN" />
        </InlineField>
        {!connected ? (
          <FormButton type="submit" variant="submit" disabled={!connectable || !editable}>
            {t("realtime.connect")}
          </FormButton>
        ) : undefined}
      </form>
      {connected ? (
        <FormButton variant="delete" onClick={handleDisconnect}>
          {t("realtime.disconnect")}
        </FormButton>
      ) : undefined}
      <p>{t("local_mcp.description")}</p>
      <ul className="list-disc pl-4">
        <li>{t("local_mcp.exclusive")}</li>
        <li>{t("local_mcp.undo")}</li>
        <li>{t("local_mcp.save")}</li>
      </ul>
    </div>
  );
};
