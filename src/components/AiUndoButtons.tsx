import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { AppCanvasContext } from "../contexts/AppCanvasContext";
import { useCanUndoRedo } from "../hooks/undoManager";

/**
 * Shows up only when there's any change made via the local MCP server.
 */
export const AiUndoButtons: React.FC = () => {
  const { t } = useTranslation();
  const { aiUndoManager } = useContext(AppCanvasContext);
  const [canUndo, canRedo] = useCanUndoRedo(aiUndoManager);
  const className = "border rounded-xs py-1 px-2 text-sm hover:bg-gray-200 touch-none";

  return (
    <>
      {canUndo ? (
        <button type="button" className={className} onClick={aiUndoManager.undo}>
          {t("local_mcp.undo_ai")}
        </button>
      ) : undefined}
      {canRedo ? (
        <button type="button" className={className} onClick={aiUndoManager.redo}>
          {t("local_mcp.redo_ai")}
        </button>
      ) : undefined}
    </>
  );
};
