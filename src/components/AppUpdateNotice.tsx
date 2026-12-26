import { useTranslation } from "react-i18next";
import iconDelete from "../assets/icons/delete_filled.svg";

interface Props {
  onUpdate: () => void;
  onClose: () => void;
}

export const AppUpdateNotice: React.FC<Props> = ({ onUpdate, onClose }) => {
  const { t } = useTranslation();

  return (
    <div role="status" className="w-64 p-2 flex flex-col gap-2 border-2 rounded-xs bg-green-100 text-sm">
      <div className="flex items-start gap-2">
        <p className="grow">{t("update_sw")}</p>
        <button type="button" className="w-5 h-5 p-0.5 shrink-0" onClick={onClose}>
          <img src={iconDelete} alt="Close" />
        </button>
      </div>
      <button
        type="button"
        className="self-center py-1 px-4 rounded-xs bg-white border border-gray-500 font-semibold"
        onClick={onUpdate}
      >
        {t("reload")}
      </button>
    </div>
  );
};
