import { useCallback, useContext, useEffect, useState } from "react";
import { GroupAccordion } from "./molecules/ShapeLibraryGroup";
import { AppStateMachineContext, GetAppStateContext } from "../contexts/AppContext";
import { parseTemplateShapes } from "../shapes/utils/shapeTemplateUtil";
import { AffineMatrix, getRectCenter } from "okageo";
import { newShapeComposite } from "../composables/shapeComposite";
import { duplicateShapes } from "../shapes/utils/duplicator";
import { getSymbolAssetMigrationInfo } from "../shapes/utils/symbol";

const TEMPLATE_LIST = ["Flowchart", "Sequence", "Presentation", "Circuit", "Misc"];

export const ShapeTemplatePanel: React.FC = () => {
  const getCtx = useContext(GetAppStateContext);
  const sm = useContext(AppStateMachineContext);

  const [selected, setSelected] = useState<string>("");
  const handleClickAccordion = useCallback((name: string) => {
    setSelected((v) => (v === name ? "" : name));
  }, []);

  const [stateLabel, setStateLabel] = useState("");
  useEffect(() => {
    return sm.watch(() => {
      setStateLabel(sm.getStateSummary().label);
    });
  }, [sm]);

  const saveTemplateAssets = useCallback(
    async (assets: [string, Blob][]) => {
      const smctx = getCtx();
      const assetAPI = smctx.assetAPI;
      const imageStore = smctx.getImageStore();
      const unstored = assets.filter(([id]) => !imageStore.getImage(id));

      // Every asset has to be reserved by "lazyLoadFromFile" before its shape is added.
      // => Otherwise, adding the shape would try to load the file that hasn't been saved yet.
      let saving: Promise<void> = Promise.resolve();
      const promises = unstored.map(async ([id, blob]) => {
        let saved = false;
        const save = async () => {
          await assetAPI.saveAsset(id, blob);
          saved = true;
        };
        try {
          await imageStore.lazyLoadFromFile(id, async () => {
            // Save assets one by one, even when some of them fail.
            const current = saving.then(save);
            saving = current.catch(() => {});
            await current;
            return blob;
          });
        } catch (e) {
          console.error(e);
          smctx.showToastMessage(
            saved
              ? { text: "Failed to load asset files.", type: "warn" }
              : { text: "Failed to save asset file.", type: "error" },
          );
        }
      });
      await Promise.all(promises);
    },
    [getCtx],
  );

  const createTemplate = useCallback(
    async (url: string) => {
      const res = await fetch(url);
      const svgText = await res.text();
      const template = parseTemplateShapes(svgText);
      if (!template) return;

      const smctx = getCtx();
      const symbolAssetMigrationInfo = await getSymbolAssetMigrationInfo(template.shapes);

      if (template.assets) {
        const adjustedAssets = template.assets.map<[string, Blob]>((info) => [
          symbolAssetMigrationInfo.assetIdMigrationMap.get(info[0]) ?? info[0],
          info[1],
        ]);
        // Save and load assets without waiting.
        saveTemplateAssets(adjustedAssets);
      }

      const adjustedShapes = template.shapes.map((s) => {
        const patch = symbolAssetMigrationInfo.patch[s.id];
        return patch ? { ...s, ...patch } : s;
      });

      const duplicated = duplicateShapes(
        smctx.getShapeStruct,
        adjustedShapes,
        template.docs,
        smctx.generateUuid,
        smctx.createLastIndex(), // This is just a temprorary value and adjusted later.
        new Set(),
        undefined,
        undefined,
        smctx.getSelectedSheet()?.id,
      );
      return duplicated;
    },
    [getCtx, saveTemplateAssets],
  );

  const handleIconDragStart = useCallback(
    async (url: string) => {
      const duplicated = await createTemplate(url);
      if (!duplicated) return;

      sm.handleEvent({
        type: "state",
        data: {
          name: "DroppingNewShape",
          options: duplicated,
        },
      });
    },
    [sm, createTemplate],
  );

  const handleIconClick = useCallback(
    async (url: string) => {
      const duplicated = await createTemplate(url);
      if (!duplicated) return;

      const smctx = getCtx();
      const minShapeComposite = newShapeComposite({
        getStruct: smctx.getShapeStruct,
        shapes: duplicated.shapes,
      });
      const wrapper = minShapeComposite.getWrapperRectForShapes(duplicated.shapes);
      const wrapperCenter = getRectCenter(wrapper);
      const viewCenter = getRectCenter(smctx.getViewRect());
      const affine: AffineMatrix = [1, 0, 0, 1, viewCenter.x - wrapperCenter.x, viewCenter.y - wrapperCenter.y];

      smctx.addShapes(
        duplicated.shapes.map((s) => ({ ...s, ...minShapeComposite.transformShape(s, affine) })),
        duplicated.docMap,
      );
      smctx.multiSelectShapes(duplicated.shapes.map((s) => s.id));
    },
    [getCtx, createTemplate],
  );

  return (
    <div className={"transition-opacity" + (stateLabel === "DroppingNewShape" ? " opacity-30" : "")}>
      {TEMPLATE_LIST.map((name) => (
        <GroupAccordion
          key={name}
          selectedName={selected}
          name={name}
          label={name}
          type="templates"
          size="lg"
          onClick={handleClickAccordion}
          onIconDragStart={handleIconDragStart}
          onIconClick={handleIconClick}
        />
      ))}
    </div>
  );
};
