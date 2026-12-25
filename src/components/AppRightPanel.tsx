import { TabPanelItem, TabPanelV } from "./atoms/TabPanelV";
import { FramePanel } from "./framePanel/FramePanel";
import { McpPanel } from "./McpPanel";
import { RealtimePanel } from "./RealtimePanel";
import { ShapeInspectorPanel } from "./shapeInspectorPanel/ShapeInspectorPanel";
import { ShapeLibraryPanel } from "./ShapeLibraryPanel";
import { ShapeTemplatePanel } from "./ShapeTemplatePanel";
import { ShapeTreePanel } from "./shapeTreePanel/ShapeTreePanel";
import { UserSettingPanel } from "./UserSettingPanel";
import { ViewportHistoryPanel } from "./ViewportHistoryPanel";

interface Props {
  selected: string;
  onSelect?: (name: string) => void;
  /** Set true when the open sheet can't be edited because its file couldn't be loaded. */
  sheetLoadFailed?: boolean;
}

export const AppRightPanel: React.FC<Props> = ({ selected, onSelect, sheetLoadFailed }) => {
  const items: TabPanelItem[] = [
    [{ name: "Inspector" }, <ShapeInspectorPanel />],
    [{ name: "Tree" }, <ShapeTreePanel />],
    [{ name: "Frames" }, <FramePanel />],
    [{ name: "Viewports" }, <ViewportHistoryPanel />],
    [{ name: "Icons", keepAlive: true }, <ShapeLibraryPanel />],
    [{ name: "Templates", keepAlive: true }, <ShapeTemplatePanel />],
    [{ name: "Realtime" }, <RealtimePanel />],
    [{ name: "MCP" }, <McpPanel />],
    [{ name: "Settings" }, <UserSettingPanel />],
  ];
  // Users should be able to stop AI access at any time.
  const availableItems = items.map<TabPanelItem>(([info, panel]) => [
    info,
    <div className="contents" inert={sheetLoadFailed && info.name !== "MCP"}>
      {panel}
    </div>,
  ]);
  return <TabPanelV name="app-right-panel" selected={selected} onSelect={onSelect} items={availableItems} />;
};
