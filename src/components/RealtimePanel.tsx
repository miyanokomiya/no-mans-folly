import { useCallback, useContext, useEffect, useState } from "react";
import { TextInput } from "./atoms/inputs/TextInput";
import { closeWSClient, initWSClient, websocketCallback } from "../composables/realtime/websocketChannel";
import { InlineField } from "./atoms/InlineField";
import { FormButton } from "./atoms/buttons/FormButton";
import { GetAppStateContext } from "../contexts/AppContext";
import { useTranslation } from "react-i18next";
import { AppCanvasContext } from "../contexts/AppCanvasContext";
import { useWebsocketClient } from "../hooks/realtimeHooks";
import { LocalMcpPanel } from "./LocalMcpPanel";

export const RealtimePanel: React.FC = () => {
  const { t } = useTranslation();
  const anyClient = useWebsocketClient();
  const client = anyClient?.kind === "room" ? anyClient : undefined;
  const [roomIdDraft, setRoomIdDraft] = useState(client?.id ?? "");
  const [status, setStatus] = useState<"disconnected" | "connecting" | "connected">(
    client ? "connected" : "disconnected",
  );

  const { workspaceType } = useContext(AppCanvasContext);
  const getCtx = useContext(GetAppStateContext);

  useEffect(() => {
    return websocketCallback.bind((client) => {
      setStatus(client?.kind === "room" ? "connected" : "disconnected");
    });
  }, []);

  const handleConnect = useCallback(
    async (e: React.SubmitEvent) => {
      e.preventDefault();
      if (!roomIdDraft || status !== "disconnected") return;

      setStatus("connecting");
      try {
        await initWSClient({ canHost: !!workspaceType, roomId: roomIdDraft });
      } catch {
        setStatus("disconnected");
        const ctx = getCtx();
        ctx.showToastMessage({
          type: "error",
          text: "Failed to connect to the room.",
        });
      }
    },
    [workspaceType, roomIdDraft, status, getCtx],
  );

  const handleDisconnect = useCallback(() => {
    closeWSClient();
  }, []);

  function getStatusLabel() {
    switch (status) {
      case "connected":
        return `${client?.count ?? 0} ${t("realtime.connected")}`;
      case "connecting":
        return t("realtime.connecting");
      default:
        return t("realtime.disconnected");
    }
  }

  return (
    <div>
      <div className="flex flex-col gap-1">
        <p className="text-xl font-bold text-red-500">!Experimental!</p>
        <InlineField label="Status">
          <span>{getStatusLabel()}</span>
        </InlineField>
        <form onSubmit={handleConnect} className="flex flex-col gap-1">
          <InlineField label="Room ID" inert={status !== "disconnected"}>
            <TextInput value={roomIdDraft} onChange={setRoomIdDraft} placeholder="ROOM_ID" />
          </InlineField>
          {status !== "connected" ? (
            <FormButton type="submit" variant="submit" disabled={!roomIdDraft || status !== "disconnected"}>
              {t("realtime.connect")}
            </FormButton>
          ) : undefined}
        </form>
        {status === "connected" ? (
          <FormButton variant="delete" onClick={handleDisconnect}>
            {t("realtime.disconnect")}
          </FormButton>
        ) : undefined}
        <h3 className="mt-2 text-lg font-bold">{t("realtime.about_workspace.title")}</h3>
        <p>{t("realtime.about_workspace.open")}</p>
        <p>{t("realtime.about_workspace.save_and_open")}</p>
        <h3 className="mt-2 text-lg font-bold">{t("realtime.about_dataflow.title")}</h3>
        <p>{t("realtime.about_dataflow.dataflow")}</p>
        <p>{t("realtime.about_dataflow.host")}</p>
        <hr className="my-2" />
        <LocalMcpPanel />
      </div>
    </div>
  );
};
