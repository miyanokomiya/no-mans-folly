import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  answerApproval,
  ApprovalDetails,
  fetchApprovalDetails,
  getRemoteMcpSecret,
} from "../../composables/realtime/remoteMcp";

interface Props {
  request: string;
}

export const ConnectAi: React.FC<Props> = ({ request }) => {
  const { t } = useTranslation();
  const [details, setDetails] = useState<ApprovalDetails>();
  const [error, setError] = useState("");
  const [answering, setAnswering] = useState(false);
  const hasSecret = !!getRemoteMcpSecret();

  useEffect(() => {
    if (!hasSecret) return;
    fetchApprovalDetails(request).then(setDetails, (e) => setError(e.message));
  }, [request, hasSecret]);

  async function answer(allowed: boolean) {
    setAnswering(true);
    try {
      location.assign(await answerApproval(request, allowed));
    } catch (e: any) {
      setError(e.message);
    }
  }

  function getContent() {
    if (!hasSecret) return <p>{t("connect_ai.no_secret")}</p>;
    if (error) return <p className="text-red-500 font-semibold">{error}</p>;
    if (!details) return <p>{t("connect_ai.loading")}</p>;

    const buttonStyle = "w-40 p-2 rounded-xs border disabled:opacity-50";
    return (
      <>
        <p>{t("connect_ai.permission")}</p>
        <p>
          {t("connect_ai.destination")}{" "}
          <strong>{details.isLocal ? t("connect_ai.local_app") : details.redirectHost}</strong>
        </p>
        {details.isLocal ? (
          <p>
            {t("connect_ai.identity")} <strong>{details.clientDomain ?? t("connect_ai.unknown")}</strong>
          </p>
        ) : undefined}
        <p className="font-semibold">{t("connect_ai.caution")}</p>
        {details.isLocal ? <p className="font-semibold">{t("connect_ai.local_caution")}</p> : undefined}
        <div className="mt-2 flex gap-4">
          <button type="button" className={buttonStyle} disabled={answering} onClick={() => answer(false)}>
            {t("connect_ai.deny")}
          </button>
          <button
            type="button"
            className={buttonStyle + " bg-blue-400 text-white"}
            disabled={answering}
            onClick={() => answer(true)}
          >
            {t("connect_ai.allow")}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="max-w-lg flex flex-col items-center justify-center gap-4 text-center text-lg">
      <h1 className="text-2xl font-semibold">{t("connect_ai.title", { name: details?.clientName ?? "AI" })}</h1>
      {getContent()}
    </div>
  );
};
