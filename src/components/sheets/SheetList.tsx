import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { AppCanvasContext } from "../../contexts/AppCanvasContext";
import { AiChangedMark } from "./AiChangedMark";
import { SheetPanel } from "./SheetPanel";
import { generateUuid } from "../../utils/random";
import iconAdd from "../../assets/icons/add_filled.svg";
import iconDropdown from "../../assets/icons/dropdown.svg";
import { SortableListV } from "../atoms/SortableListV";
import { useSelectedSheet, useSheets } from "../../hooks/storeHooks";
import { Dialog, DialogButtonAlert, DialogButtonPlain } from "../atoms/Dialog";
import { generateKeyBetweenAllowSame } from "../../utils/findex";
import { addSheetNextTo } from "../../composables/sheets";
import { useLocalStorageAdopter } from "../../hooks/localStorage";
import { useUserSetting } from "../../hooks/storeHooks";
import { AiChangedSheetsContext } from "../../contexts/AiChangedSheetsContext";
import { AppStateContext, GetAppStateContext } from "../../contexts/AppContext";
import { getSheetThumbnailFileName } from "../../utils/fileAccess";
import { createShape } from "../../shapes";
import { SheetImageShape } from "../../shapes/sheetImage";
import { useTranslation } from "react-i18next";
import { ToggleInput } from "../atoms/inputs/ToggleInput";
import { Tooltip } from "../atoms/Tooltip";
import { useWebsocketAwareness } from "../../hooks/realtimeHooks";
import { UserAwareness } from "../../composables/realtime/core";

interface Props {
  /** Called after the sheet is deleted, when the user chooses to delete its file as well. */
  onDeleteSheetFile: (sheetId: string) => void;
}

export const SheetList: React.FC<Props> = ({ onDeleteSheetFile }) => {
  const { t } = useTranslation();
  const { sheetStore, workspaceType } = useContext(AppCanvasContext);
  const selectedSheet = useSelectedSheet();
  const sheets = useSheets();
  const [userSetting] = useUserSetting();
  const [deleteTargetId, setDeleteTargetId] = useState<string>();
  const [deleteFile, setDeleteFile] = useState(false);
  const canDeleteSheet = useMemo(() => sheets.length > 1, [sheets]);
  const imageStore = useContext(AppStateContext).getImageStore();
  const getSmctx = useContext(GetAppStateContext);
  const awareness = useWebsocketAwareness();
  const aiChangedSheetIds = useContext(AiChangedSheetsContext);

  const sheetAwareness = useMemo<Map<string, UserAwareness[]>>(() => {
    const ret = new Map<string, UserAwareness[]>();
    for (const [, v] of awareness) {
      if (!v.sheetId) continue;

      const s = ret.get(v.sheetId);
      if (s) {
        s.push(v);
      } else {
        ret.set(v.sheetId, [v]);
      }
    }
    return ret;
  }, [awareness]);

  const sheetIdByThumbnail = useMemo(
    () => new Map(sheets.map((s) => [getSheetThumbnailFileName(s.id), s.id])),
    [sheets],
  );

  const initialThumbnails = useMemo(() => {
    return sheetIdByThumbnail.entries().reduce<Record<string, HTMLImageElement>>((acc, [imageId, sheetId]) => {
      const image = imageStore.getImage(imageId);
      if (image) acc[sheetId] = image;
      return acc;
    }, {});
  }, [imageStore, sheetIdByThumbnail]);

  const [lazyLoadedThumbnails, setLazyLoadedThumbnails] = useState<Record<string, HTMLImageElement>>({});
  useEffect(() => {
    return imageStore.watch(([id, image]) => {
      const sheetId = sheetIdByThumbnail.get(id);
      if (sheetId) {
        setLazyLoadedThumbnails((val) => ({ ...val, [sheetId]: image }));
      }
    });
  }, [imageStore, sheetIdByThumbnail]);

  const getThumbnail = useCallback<(id: string) => HTMLImageElement | undefined>(
    (id: string) => initialThumbnails[id] ?? lazyLoadedThumbnails[id],
    [initialThumbnails, lazyLoadedThumbnails],
  );

  const handleSheetSelect = useCallback(
    (id: string) => {
      sheetStore.selectSheet(id);
    },
    [sheetStore],
  );

  const handleSheetAdd = useCallback(() => {
    const id = generateUuid();
    addSheetNextTo(sheetStore, id);
    sheetStore.selectSheet(id);
  }, [sheetStore]);

  const handleSheetDeleteConfirm = useCallback((id: string) => {
    setDeleteTargetId(id);
    setDeleteFile(false);
  }, []);

  const handleSheetDelete = useCallback(() => {
    if (!deleteTargetId) return;
    setDeleteTargetId(undefined);
    // Others may have deleted sheets while the dialog was open. At least one has to remain.
    if (!sheetStore.getEntity(deleteTargetId) || sheetStore.getEntities().length <= 1) return;

    if (selectedSheet?.id === deleteTargetId) {
      const currentSheets = sheetStore.getEntities();
      const selectedIndex = currentSheets.findIndex((s) => s.id === selectedSheet?.id);
      const nextSelected = currentSheets[Math.max(selectedIndex - 1, 0)].id;
      sheetStore.selectSheet(nextSelected);
    }

    sheetStore.deleteEntities([deleteTargetId]);
    if (workspaceType && deleteFile) onDeleteSheetFile(deleteTargetId);
  }, [sheetStore, selectedSheet, deleteTargetId, workspaceType, deleteFile, onDeleteSheetFile]);

  const handleSheetDeleteCancel = useCallback(() => {
    setDeleteTargetId(undefined);
  }, []);

  const handleNameChange = useCallback(
    (id: string, name: string) => {
      sheetStore.patchEntity(id, { name });
    },
    [sheetStore],
  );

  const handleAddSheetImage = useCallback(
    (sheetId: string) => {
      const smctx = getSmctx();
      const size = 200;
      const viewRect = smctx.getViewRect();
      const shape = createShape<SheetImageShape>(smctx.getShapeStruct, "sheet_image", {
        id: smctx.generateUuid(),
        findex: smctx.createLastIndex(),
        assetId: getSheetThumbnailFileName(sheetId),
        p: { x: viewRect.x + viewRect.width / 2 - size / 2, y: viewRect.y + viewRect.height / 2 - size / 2 },
        width: size,
        height: size,
      });
      smctx.addShapes([shape]);
      smctx.selectShape(shape.id);
    },
    [getSmctx],
  );

  const sheetItems = useMemo<[string, React.ReactNode][]>(() => {
    return sheets.map((s, i) => {
      return [
        s.id,
        <SheetPanel
          sheet={s}
          selected={s.id === selectedSheet?.id}
          index={i + 1}
          canDeleteSheet={canDeleteSheet}
          thumbnail={getThumbnail(s.id)}
          awarenessCount={sheetAwareness.get(s.id)?.length}
          aiChanged={aiChangedSheetIds.has(s.id)}
          onChangeName={handleNameChange}
          onDelete={handleSheetDeleteConfirm}
          onAddSheetImage={handleAddSheetImage}
          onClickSheet={handleSheetSelect}
        />,
      ];
    });
  }, [
    selectedSheet,
    sheets,
    canDeleteSheet,
    getThumbnail,
    sheetAwareness,
    aiChangedSheetIds,
    handleNameChange,
    handleSheetDeleteConfirm,
    handleSheetSelect,
    handleAddSheetImage,
  ]);

  const handleOrderChange = useCallback(
    ([from, to]: [number, number]) => {
      const target = sheets[from];
      const beforeFindex = sheets[to - 1]?.findex ?? null;
      const nextFindex = sheets[to]?.findex ?? null;

      sheetStore.patchEntity(target.id, {
        findex: generateKeyBetweenAllowSame(beforeFindex, nextFindex),
      });
    },
    [sheets, sheetStore],
  );

  const [hidePanel, setHidePanel] = useLocalStorageAdopter({
    key: "sheet-list",
    version: "1",
    initialValue: false,
    duration: 100,
  });
  const toggleHidePanel = useCallback(() => {
    setHidePanel((val) => !val);
  }, [setHidePanel]);

  const toggleButton = (
    <button type="button" className="w-6 h-6 p-1 border rounded-xs" onClick={toggleHidePanel}>
      <img src={iconDropdown} alt="Toggle Panel" />
    </button>
  );

  return userSetting.displayMode === "no-hud" ? undefined : (
    <div className="bg-white border rounded-xs flex flex-col p-1 gap-1">
      {hidePanel ? (
        <>
          <div className="-rotate-90">{toggleButton}</div>
          <div className="overflow-auto flex flex-col" style={{ maxHeight: "calc(100vh - 100px)" }}>
            {sheets.map((sheet, i) => (
              <Tooltip content={sheetItems[i][1]} direction="right" key={sheet.id}>
                <MinSheetButton
                  key={sheet.id}
                  id={sheet.id}
                  index={i}
                  highlight={sheet.id === selectedSheet?.id}
                  aiChanged={aiChangedSheetIds.has(sheet.id)}
                  onClick={handleSheetSelect}
                />
              </Tooltip>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-1">
            <button type="button" className="w-6 h-6 p-1 border rounded-xs" onClick={handleSheetAdd}>
              <img src={iconAdd} alt="Add Sheet" />
            </button>
            <div className="rotate-90">{toggleButton}</div>
          </div>
          <div className="overflow-auto" style={{ maxHeight: "calc(100vh - 100px)" }}>
            <SortableListV
              items={sheetItems}
              onClick={handleSheetSelect}
              onChange={handleOrderChange}
              anchor="[data-anchor]"
            />
          </div>
        </>
      )}
      <Dialog
        open={!!deleteTargetId}
        onClose={handleSheetDeleteCancel}
        title="Delete sheet"
        actions={
          <>
            <DialogButtonPlain onClick={handleSheetDeleteCancel}>Cancel</DialogButtonPlain>
            <DialogButtonAlert onClick={handleSheetDelete}>Delete</DialogButtonAlert>
          </>
        }
      >
        <div>
          <p>This action cannot be undone</p>
          {workspaceType ? (
            <div className="mt-3 max-w-80">
              <ToggleInput value={deleteFile} onChange={setDeleteFile}>
                {t(workspaceType === "google" ? "delete_sheet.trash_file" : "delete_sheet.delete_file")}
              </ToggleInput>
              <p className="mt-1 ml-6 text-sm text-gray-600">
                {t(workspaceType === "google" ? "delete_sheet.trash_file_desc" : "delete_sheet.delete_file_desc")}
              </p>
            </div>
          ) : undefined}
        </div>
      </Dialog>
    </div>
  );
};

interface MinSheetButtonProps {
  id: string;
  index: number;
  highlight?: boolean;
  aiChanged?: boolean;
  onClick: (id: string) => void;
}

const MinSheetButton: React.FC<MinSheetButtonProps> = ({ id, index, highlight, aiChanged, onClick }) => {
  const handleClick = useCallback(() => {
    onClick(id);
  }, [id, onClick]);

  return (
    <button
      type="button"
      className={"relative min-w-6 px-1 border rounded-xs" + (highlight ? " border-sky-400" : "")}
      key={id}
      onClick={handleClick}
    >
      {index + 1}
      {aiChanged ? <AiChangedMark small /> : undefined}
    </button>
  );
};
