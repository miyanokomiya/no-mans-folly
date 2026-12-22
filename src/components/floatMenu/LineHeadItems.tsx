import { Fragment, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LineHead } from "../../models";
import { PopupButton, PopupDirection } from "../atoms/PopupButton";

import iconSwap from "../../assets/icons/swap.svg";
import iconHeadNone from "../../assets/icons/head_none.svg";
import iconHeadOpen from "../../assets/icons/head_open.svg";

import iconHeadClosedFilled from "../../assets/icons/head_closed_filled.svg";
import iconHeadClosedBlank from "../../assets/icons/head_closed_blank.svg";

import iconHeadDotFilled from "../../assets/icons/head_dot_filled.svg";
import iconHeadDotBlank from "../../assets/icons/head_dot_blank.svg";
import iconHeadDotTopFilled from "../../assets/icons/head_dot_top_filled.svg";
import iconHeadDotTopBlank from "../../assets/icons/head_dot_top_blank.svg";
import iconHeadStartStiffFilled from "../../assets/icons/head_star_stiff_filled.svg";
import iconHeadStartStiffBlank from "../../assets/icons/head_star_stiff_blank.svg";

import iconHeadDiamondFilled from "../../assets/icons/head_diamond_filled.svg";
import iconHeadDiamondBlank from "../../assets/icons/head_diamond_blank.svg";
import iconHeadStealthFilled from "../../assets/icons/head_stealth_filled.svg";
import iconHeadStealthBlank from "../../assets/icons/head_stealth_blank.svg";
import iconHeadBullseye from "../../assets/icons/head_bullseye.svg";
import iconHeadSlash from "../../assets/icons/head_slash.svg";
import iconHeadCirclePlus from "../../assets/icons/head_circle_plus.svg";
import iconHeadCirclePlusStiff from "../../assets/icons/head_circle_plus_stiff.svg";
import iconHeadCircleMinusStiff from "../../assets/icons/head_circle_minus_stiff.svg";
import iconHeadHeartFilled from "../../assets/icons/head_heart_filled.svg";
import iconHeadSpadeFilled from "../../assets/icons/head_spade_filled.svg";
import iconHeadCloverFilled from "../../assets/icons/head_clover_filled.svg";
import iconHeadHeartBlank from "../../assets/icons/head_heart_blank.svg";
import iconHeadSpadeBlank from "../../assets/icons/head_spade_blank.svg";
import iconHeadCloverBlank from "../../assets/icons/head_clover_blank.svg";
import iconHeadSquareFilled from "../../assets/icons/head_square_filled.svg";
import iconHeadSquareBlank from "../../assets/icons/head_square_blank.svg";
import iconHeadBar from "../../assets/icons/head_bar.svg";
import iconHeadCross from "../../assets/icons/head_cross.svg";
import iconHeadDiamondStiffFilled from "../../assets/icons/head_diamond_stiff_filled.svg";
import iconHeadDiamondStiffBlank from "../../assets/icons/head_diamond_stiff_blank.svg";
import iconHeadSquareStiffFilled from "../../assets/icons/head_square_stiff_filled.svg";
import iconHeadSquareStiffBlank from "../../assets/icons/head_square_stiff_blank.svg";
import iconHeadCrossStiff from "../../assets/icons/head_cross_stiff.svg";

import iconHeadOne from "../../assets/icons/head_one.svg";
import iconHeadMany from "../../assets/icons/head_many.svg";
import iconHeadOneOnly from "../../assets/icons/head_one_only.svg";
import iconHeadOneMany from "../../assets/icons/head_one_many.svg";
import iconHeadZeroOne from "../../assets/icons/head_zero_one.svg";
import iconHeadZeroMany from "../../assets/icons/head_zero_many.svg";
import { SliderInput } from "../atoms/inputs/SliderInput";
import { RadioSelectInput } from "../atoms/inputs/RadioSelectInput";
import { DEFAULT_HEAD_SIZE, DEFAULT_HEAD_STROKE_RATIO, getHeadStrokeRatio } from "../../shapes/lineHeads/core";
import { HighlightShapeMeta } from "../../composables/states/appCanvas/core";
import { getLinePath, LineShape } from "../../shapes/line";

/**
 * Heads rotated along with the line.
 */
const ARROW_HEAD_TYPES = [
  "none",
  "open",
  "closed_filled",
  "closed_blank",
  "stealth_filled",
  "stealth_blank",
  "diamond_filled",
  "diamond_blank",
  "dot_top_filled",
  "dot_top_blank",
  "square_filled",
  "square_blank",
  "bar",
  "slash",
  "cross",
  "circle_plus",
];

/**
 * Heads whose look doesn't depend on the direction of the line.
 */
const MARKER_HEAD_TYPES = [
  "dot_filled",
  "dot_blank",
  "square_stiff_filled",
  "square_stiff_blank",
  "star_stiff_filled",
  "star_stiff_blank",
  "spade_filled",
  "spade_blank",
  "heart_filled",
  "heart_blank",
  "diamond_stiff_filled",
  "diamond_stiff_blank",
  "clover_filled",
  "clover_blank",
  "bullseye",
  "circle_plus_stiff",
  "circle_minus_stiff",
  "cross_stiff",
];

/**
 * ER heads laid out by cardinality.
 * Rows: minimum (zero, one, unspecified), columns: maximum (one, many).
 */
const ER_HEAD_ROWS: { label: string; types: [string, string] }[] = [
  { label: "floatmenu.line_head.er_min_zero", types: ["er_zero_one", "er_zero_many"] },
  { label: "floatmenu.line_head.er_min_one", types: ["er_one_only", "er_one_many"] },
  { label: "floatmenu.line_head.er_min_unspecified", types: ["er_one", "er_many"] },
];

const ER_HEAD_TYPES = new Set(ER_HEAD_ROWS.flatMap((row) => row.types));

type HeadTab = "arrow" | "marker" | "er";

function getHeadTab(type: string): HeadTab {
  if (ER_HEAD_TYPES.has(type)) return "er";
  if (MARKER_HEAD_TYPES.includes(type)) return "marker";
  return "arrow";
}

const INACTIVE_TAB_CLASS = " invisible h-0 -mt-2 overflow-hidden";

const HEAD_ICONS = {
  none: iconHeadNone,
  open: iconHeadOpen,
  closed_filled: iconHeadClosedFilled,
  closed_blank: iconHeadClosedBlank,
  diamond_filled: iconHeadDiamondFilled,
  diamond_blank: iconHeadDiamondBlank,
  dot_top_blank: iconHeadDotTopBlank,
  dot_top_filled: iconHeadDotTopFilled,
  dot_blank: iconHeadDotBlank,
  dot_filled: iconHeadDotFilled,
  star_stiff_filled: iconHeadStartStiffFilled,
  star_stiff_blank: iconHeadStartStiffBlank,
  stealth_filled: iconHeadStealthFilled,
  stealth_blank: iconHeadStealthBlank,
  bullseye: iconHeadBullseye,
  slash: iconHeadSlash,
  circle_plus: iconHeadCirclePlus,
  circle_plus_stiff: iconHeadCirclePlusStiff,
  circle_minus_stiff: iconHeadCircleMinusStiff,
  heart_filled: iconHeadHeartFilled,
  spade_filled: iconHeadSpadeFilled,
  clover_filled: iconHeadCloverFilled,
  heart_blank: iconHeadHeartBlank,
  spade_blank: iconHeadSpadeBlank,
  clover_blank: iconHeadCloverBlank,
  square_filled: iconHeadSquareFilled,
  square_blank: iconHeadSquareBlank,
  bar: iconHeadBar,
  cross: iconHeadCross,
  diamond_stiff_filled: iconHeadDiamondStiffFilled,
  diamond_stiff_blank: iconHeadDiamondStiffBlank,
  square_stiff_filled: iconHeadSquareStiffFilled,
  square_stiff_blank: iconHeadSquareStiffBlank,
  cross_stiff: iconHeadCrossStiff,

  er_one: iconHeadOne,
  er_many: iconHeadMany,
  er_one_only: iconHeadOneOnly,
  er_one_many: iconHeadOneMany,
  er_zero_one: iconHeadZeroOne,
  er_zero_many: iconHeadZeroMany,
};

function getHeadIcon(type = "none"): string {
  return (HEAD_ICONS as any)[type] ?? iconHeadNone;
}

interface Props {
  popupedKey: string;
  setPopupedKey: (key: string) => void;
  popupDefaultDirection?: PopupDirection;
  lineShape: LineShape;
  onChange?: (val: { pHead?: LineHead; qHead?: LineHead }, draft?: boolean) => void;
  highlighShape?: (meta: HighlightShapeMeta) => void;
}

export const LineHeadItems: React.FC<Props> = ({
  popupedKey,
  setPopupedKey,
  popupDefaultDirection,
  lineShape,
  onChange,
  highlighShape,
}) => {
  const { pHead, qHead } = lineShape;

  const onPHeadClick = useCallback(() => {
    setPopupedKey("line-p-head");
  }, [setPopupedKey]);

  const onPHeadChanged = useCallback(
    (value?: LineHead, draft = false) => {
      onChange?.({ pHead: value }, draft);
    },
    [onChange],
  );

  const onQHeadClick = useCallback(() => {
    setPopupedKey("line-q-head");
  }, [setPopupedKey]);

  const onQHeadChanged = useCallback(
    (value?: LineHead, draft = false) => {
      onChange?.({ qHead: value }, draft);
    },
    [onChange],
  );

  const onHeadSwapClick = useCallback(() => {
    onChange?.({ pHead: qHead, qHead: pHead });
  }, [onChange, pHead, qHead]);

  const handleFirstVertexEnter = useCallback(() => {
    highlighShape?.({ type: "vertex", index: 0 });
  }, [highlighShape]);

  const handleLastVertexEnter = useCallback(() => {
    highlighShape?.({ type: "vertex", index: getLinePath(lineShape).length - 1 });
  }, [highlighShape, lineShape]);

  const handleLeave = useCallback(() => {
    highlighShape?.({ type: "vertex", index: -1 });
  }, [highlighShape]);

  return (
    <div className="flex gap-1 items-center">
      <div onPointerEnter={handleFirstVertexEnter} onPointerLeave={handleLeave}>
        <PopupButton
          name="line-p-head"
          opened={popupedKey === "line-p-head"}
          popup={<LineHeadPanel head={pHead} onChange={onPHeadChanged} flip />}
          defaultDirection={popupDefaultDirection}
          onClick={onPHeadClick}
        >
          <div className="w-8 h-8 p-1" style={{ transform: "scaleX(-1)" }}>
            <img src={getHeadIcon(pHead?.type)} alt="Closed Filled" />
          </div>
        </PopupButton>
      </div>
      <button type="button" className="w-7 h-7 p-1 border rounded-xs" onClick={onHeadSwapClick}>
        <img src={iconSwap} alt="Swap heads" />
      </button>
      <div onPointerEnter={handleLastVertexEnter} onPointerLeave={handleLeave}>
        <PopupButton
          name="line-q-head"
          opened={popupedKey === "line-q-head"}
          popup={<LineHeadPanel head={qHead} onChange={onQHeadChanged} />}
          defaultDirection={popupDefaultDirection}
          onClick={onQHeadClick}
        >
          <div className="w-8 h-8 p-1">
            <img src={getHeadIcon(qHead?.type)} alt="Closed Filled" />
          </div>
        </PopupButton>
      </div>
    </div>
  );
};

interface LineHeadPanelProps {
  head?: LineHead;
  onChange?: (value?: LineHead, draft?: boolean) => void;
  flip?: boolean;
}

const LineHeadPanel: React.FC<LineHeadPanelProps> = ({ head, onChange, flip }) => {
  const { t, i18n } = useTranslation();
  const [hoveredType, setHoveredType] = useState<string>();
  const selectedType = head?.type ?? "none";
  // Open the tab containing the selected head.
  const [tab, setTab] = useState<HeadTab>(() => getHeadTab(selectedType));

  const handleTypeChange = useCallback(
    (e: React.MouseEvent) => {
      const type = e.currentTarget.getAttribute("data-type");
      // Clicking the selected head again clears it.
      if (!type || type === "none" || type === head?.type) {
        onChange?.(undefined);
      } else {
        onChange?.({ ...head, type });
      }
    },
    [head, onChange],
  );

  const handleSizeChange = useCallback(
    (val: number, draft = false) => {
      if (!head || head?.type === "none") return;
      onChange?.({ ...head, size: val }, draft);
    },
    [head, onChange],
  );

  const handleStrokeRatioChange = useCallback(
    (val: number, draft = false) => {
      if (!head || head?.type === "none") return;
      onChange?.({ ...head, strokeRatio: val }, draft);
    },
    [head, onChange],
  );

  const handleTypeEnter = useCallback((e: React.PointerEvent) => {
    setHoveredType(e.currentTarget.getAttribute("data-type") ?? undefined);
  }, []);

  const handleTypeLeave = useCallback(() => {
    setHoveredType(undefined);
  }, []);

  const iconStyle = useMemo(() => {
    return flip ? { transform: "scaleX(-1)" } : {};
  }, [flip]);

  const renderTypeButton = (type: string) => {
    const selected = type === selectedType;
    return (
      <button
        key={type}
        type="button"
        className={"w-10 h-10 p-1 rounded-xs border" + (selected ? " border-cyan-400" : "")}
        data-type={type}
        aria-label={t(`floatmenu.line_head.name.${type}`)}
        onClick={handleTypeChange}
        onPointerEnter={handleTypeEnter}
        onPointerLeave={handleTypeLeave}
      >
        <img src={getHeadIcon(type)} alt={type} style={iconStyle} />
      </button>
    );
  };

  // Describe the hovered head, or the selected one when nothing is hovered.
  // => The latter works for touch devices as well.
  const describedType = hoveredType ?? selectedType;
  const descKey = `floatmenu.line_head.desc.${describedType}`;

  return (
    <div className="p-2 w-max flex flex-col gap-2">
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2">
        <span>{t("floatmenu.line_head.size")}:</span>
        <SliderInput
          value={head?.size ?? DEFAULT_HEAD_SIZE}
          min={1}
          max={10}
          step={0.1}
          onChanged={handleSizeChange}
          showValue
        />
        <span>{t("floatmenu.line_head.stroke_ratio")}:</span>
        <SliderInput
          value={head ? getHeadStrokeRatio(head) : DEFAULT_HEAD_STROKE_RATIO}
          min={0.1}
          max={3}
          step={0.05}
          onChanged={handleStrokeRatioChange}
          showValue
        />
      </div>
      <RadioSelectInput
        value={tab}
        options={(["arrow", "marker", "er"] as const).map((value) => ({
          value,
          element: <span className="px-2 py-1 text-sm">{t(`floatmenu.line_head.group_${value}`)}</span>,
        }))}
        onChange={setTab}
      />
      {/*
        Keep all tabs rendered so that the panel keeps the width of the widest one.
        The inactive one is collapsed so that the panel height follows the active one.
      */}
      <div className={"grid grid-cols-6" + (tab === "arrow" ? "" : INACTIVE_TAB_CLASS)}>
        {ARROW_HEAD_TYPES.map(renderTypeButton)}
      </div>
      <div className={"grid grid-cols-6" + (tab === "marker" ? "" : INACTIVE_TAB_CLASS)}>
        {MARKER_HEAD_TYPES.map(renderTypeButton)}
      </div>
      <div
        className={
          "w-max grid grid-cols-[auto_repeat(2,4rem)] items-center justify-items-center gap-x-1 text-xs text-gray-500 whitespace-nowrap" +
          (tab === "er" ? "" : INACTIVE_TAB_CLASS)
        }
      >
        <span />
        <span>{t("floatmenu.line_head.er_max_one")}</span>
        <span>{t("floatmenu.line_head.er_max_many")}</span>
        {ER_HEAD_ROWS.map((row) => (
          <Fragment key={row.label}>
            <span className="justify-self-end">{t(row.label)}</span>
            {row.types.map(renderTypeButton)}
          </Fragment>
        ))}
      </div>
      <div className="border-t pt-1 h-14 w-0 min-w-full text-sm">
        <p className="font-semibold">{t(`floatmenu.line_head.name.${describedType}`)}</p>
        {i18n.exists(descKey) ? <p className="text-xs text-gray-600">{t(descKey)}</p> : undefined}
      </div>
    </div>
  );
};
