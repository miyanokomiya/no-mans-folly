import { useTranslation } from "react-i18next";

interface Props {
  onRetry: () => void;
}

export const SheetLoadError: React.FC<Props> = ({ onRetry }) => {
  const { t } = useTranslation();

  return (
    <div role="alert" className="w-full h-full flex items-center justify-center bg-black/50">
      <div className="max-w-md m-4 p-4 rounded-xs bg-white">
        <p className="mb-1 text-lg font-medium">{t("sheet_load_error.title")}</p>
        <p>{t("sheet_load_error.description")}</p>
        <div className="flex justify-end mt-4">
          <button type="button" className="py-1 px-2 border rounded-xs bg-blue-400 text-white" onClick={onRetry}>
            {t("sheet_load_error.retry")}
          </button>
        </div>
      </div>
    </div>
  );
};
