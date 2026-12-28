import { SheetStore } from "../stores/sheets";
import { generateKeyBetweenAllowSame } from "../utils/findex";

/**
 * Adds new sheet next to the specified one, or the selected one by default. This doesn't select it.
 */
export function addSheetNextTo(
  sheetStore: SheetStore,
  id: string,
  name = "New Sheet",
  previousId = sheetStore.getSelectedSheet()?.id,
) {
  const sheets = sheetStore.getEntities();
  const previousIndex = sheets.findIndex((s) => s.id === previousId);
  const previous = previousIndex === -1 ? undefined : sheets[previousIndex];
  sheetStore.addEntity({
    id,
    findex: generateKeyBetweenAllowSame(previous?.findex ?? null, sheets[previousIndex + 1]?.findex ?? null),
    name,
    bgcolor: previous?.bgcolor,
  });
}
