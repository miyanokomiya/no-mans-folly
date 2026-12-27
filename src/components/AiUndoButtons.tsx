import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { AppCanvasContext } from "../contexts/AppCanvasContext";
import { useCanUndoRedo } from "../hooks/undoManager";

/**
 * Shows up only when there's any change made via the local MCP server.
 * Both buttons are always displayed together, so that neither of them moves when the other becomes unavailable.
 */
export const AiUndoButtons: React.FC = () => {
  const { t } = useTranslation();
  const { aiUndoManager } = useContext(AppCanvasContext);
  const [canUndo, canRedo] = useCanUndoRedo(aiUndoManager);
  if (!canUndo && !canRedo) return;

  const className =
    "border rounded-xs py-1 px-2 text-sm whitespace-nowrap enabled:hover:bg-gray-200 disabled:opacity-50 touch-none";

  return (
    <div className="p-1 border rounded-xs bg-white flex gap-1 items-center select-none">
      <button type="button" className={className} disabled={!canUndo} onClick={aiUndoManager.undo}>
        {t("local_mcp.undo_ai")}
      </button>
      <button type="button" className={className} disabled={!canRedo} onClick={aiUndoManager.redo}>
        {t("local_mcp.redo_ai")}
      </button>
    </div>
  );
};
