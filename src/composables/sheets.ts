import { SheetStore } from "../stores/sheets";
import { generateKeyBetweenAllowSame } from "../utils/findex";

/**
 * Adds new sheet next to the selected one. This doesn't select it.
 */
export function addSheetNextToSelected(sheetStore: SheetStore, id: string, name = "New Sheet") {
  const sheets = sheetStore.getEntities();
  const selected = sheetStore.getSelectedSheet();
  const selectedIndex = sheets.findIndex((s) => s.id === selected?.id);
  sheetStore.addEntity({
    id,
    findex: generateKeyBetweenAllowSame(selected?.findex ?? null, sheets[selectedIndex + 1]?.findex ?? null),
    name,
    bgcolor: selected?.bgcolor,
  });
}
