import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ToastMessage } from "../composables/states/types";
import { SheetStore } from "../stores/sheets";

const TIMEOUT = 8000;

type Option = {
  aiChangedSheetIds: ReadonlySet<string>;
  sheetStore: SheetStore;
  pushToastMessage: (val: ToastMessage) => void;
};

/**
 * Tells the user when AI clients change sheets that aren't open.
 * Following changes on the same sheet aren't told until the user opens it, because AI clients tend to make many changes in a row.
 */
export function useAiChangedSheetNotice({ aiChangedSheetIds, sheetStore, pushToastMessage }: Option) {
  const { t } = useTranslation();
  const previousRef = useRef(aiChangedSheetIds);

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = aiChangedSheetIds;
    for (const id of aiChangedSheetIds) {
      const sheet = previous.has(id) ? undefined : sheetStore.getEntity(id);
      if (!sheet) continue;

      pushToastMessage({
        key: `ai-changed-${id}`,
        type: "info",
        text: t("ai_changed_sheet.message", { name: sheet.name, interpolation: { escapeValue: false } }),
        timeout: TIMEOUT,
        action: { label: t("ai_changed_sheet.open"), onClick: () => sheetStore.selectSheet(id) },
      });
    }
  }, [aiChangedSheetIds, sheetStore, pushToastMessage, t]);
}
