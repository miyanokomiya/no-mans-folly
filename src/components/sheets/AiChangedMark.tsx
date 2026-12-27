import { useTranslation } from "react-i18next";

interface Props {
  /** Shows only a dot. */
  small?: boolean;
}

/**
 * Tells that AI changed the sheet and the user hasn't opened it since then.
 */
export const AiChangedMark: React.FC<Props> = ({ small }) => {
  const { t } = useTranslation();
  const label = t("ai_changed_sheet.mark");

  return small ? (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="absolute right-0 top-0 w-2 h-2 rounded-full bg-sky-500"
    />
  ) : (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="flex-none px-1 rounded-xs bg-sky-500 text-white text-xs"
    >
      AI
    </span>
  );
};
