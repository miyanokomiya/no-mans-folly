import { AffineMatrix, IVec2 } from "okageo";
import { LineHead } from "../../models";
import { getHeadStrokeRatio, LineHeadFallbackStruct, LineHeadStruct } from "./core";
import {
  LineHeadOpen,
  LineHeadClosedFilledStruct,
  LineHeadClosedBlankStruct,
  LineHeadDiamondFilled,
  LineHeadDiamondBlank,
  LineHeadStealthFilled,
  LineHeadStealthBlank,
  LineHeadSquareFilled,
  LineHeadSquareBlank,
  LineHeadBar,
  LineHeadCross,
  LineHeadSlash,
  LineHeadCirclePlus,
} from "./arrow";
import {
  LineHeadDotBlank,
  LineHeadDotFilled,
  LineHeadDotTopFilled,
  LineHeadDotTopBlank,
  LineHeadBullseye,
} from "./dot";
import {
  LineHeadHeartFilled,
  LineHeadHeartBlank,
  LineHeadSpadeFilled,
  LineHeadSpadeBlank,
  LineHeadCloverFilled,
  LineHeadCloverBlank,
} from "./suit";
import {
  LineHeadStarStiffFilled,
  LineHeadStarStiffBlank,
  LineHeadDiamondStiffFilled,
  LineHeadDiamondStiffBlank,
  LineHeadSquareStiffFilled,
  LineHeadSquareStiffBlank,
  LineHeadCrossStiff,
  LineHeadCirclePlusStiff,
  LineHeadCircleMinusStiff,
} from "./stiff";
import {
  LineHeadErOne,
  LineHeadErMany,
  LineHeadErOneOnly,
  LineHeadErOneMany,
  LineHeadErZeroOne,
  LineHeadErZeroMany,
} from "./er";
import { CanvasCTX } from "../../utils/types";

const STRUCTS: { [type: string]: LineHeadStruct<any> } = {
  open: LineHeadOpen,
  closed_filled: LineHeadClosedFilledStruct,
  closed_blank: LineHeadClosedBlankStruct,
  dot_filled: LineHeadDotFilled,
  dot_blank: LineHeadDotBlank,
  dot_top_filled: LineHeadDotTopFilled,
  dot_top_blank: LineHeadDotTopBlank,
  diamond_filled: LineHeadDiamondFilled,
  diamond_blank: LineHeadDiamondBlank,
  star_stiff_filled: LineHeadStarStiffFilled,
  star_stiff_blank: LineHeadStarStiffBlank,
  stealth_filled: LineHeadStealthFilled,
  square_filled: LineHeadSquareFilled,
  square_blank: LineHeadSquareBlank,
  bar: LineHeadBar,
  cross: LineHeadCross,
  diamond_stiff_filled: LineHeadDiamondStiffFilled,
  diamond_stiff_blank: LineHeadDiamondStiffBlank,
  square_stiff_filled: LineHeadSquareStiffFilled,
  square_stiff_blank: LineHeadSquareStiffBlank,
  cross_stiff: LineHeadCrossStiff,
  stealth_blank: LineHeadStealthBlank,
  bullseye: LineHeadBullseye,
  slash: LineHeadSlash,
  circle_plus: LineHeadCirclePlus,
  circle_plus_stiff: LineHeadCirclePlusStiff,
  circle_minus_stiff: LineHeadCircleMinusStiff,
  heart_filled: LineHeadHeartFilled,
  spade_filled: LineHeadSpadeFilled,
  clover_filled: LineHeadCloverFilled,
  heart_blank: LineHeadHeartBlank,
  spade_blank: LineHeadSpadeBlank,
  clover_blank: LineHeadCloverBlank,

  er_one: LineHeadErOne,
  er_many: LineHeadErMany,
  er_one_only: LineHeadErOneOnly,
  er_one_many: LineHeadErOneMany,
  er_zero_one: LineHeadErZeroOne,
  er_zero_many: LineHeadErZeroMany,
};

export function getLineHeadStruct(type: string): LineHeadStruct<any> {
  return STRUCTS[type] ?? LineHeadFallbackStruct;
}

export function createLineHead<T extends LineHead>(type: string, arg?: Partial<T>): T {
  return getLineHeadStruct(type).create(arg) as T;
}

export function renderLineHead<T extends LineHead>(
  ctx: CanvasCTX,
  head: T,
  transform: AffineMatrix,
  lineWidth: number,
) {
  getLineHeadStruct(head.type).render(ctx, head, transform, lineWidth);
}

export function createLineHeadSVGElementInfo<T extends LineHead>(head: T, transform: AffineMatrix, lineWidth: number) {
  return getLineHeadStruct(head.type).createSVGElementInfo(head, transform, lineWidth);
}

export function clipLineHead<T extends LineHead>(region: Path2D, head: T, transform: AffineMatrix, lineWidth: number) {
  getLineHeadStruct(head.type).clip(region, head, transform, lineWidth);
}

export function createLineHeadSVGClipPathCommand<T extends LineHead>(
  head: T,
  transform: AffineMatrix,
  lineWidth: number,
) {
  return getLineHeadStruct(head.type).createSVGClipPathCommand(head, transform, lineWidth);
}

export function getLineHeadStrokeWidth(head: LineHead, lineWidth: number): number {
  return lineWidth * getHeadStrokeRatio(head);
}

export function getLineHeadWrapperPath<T extends LineHead>(
  head: T,
  transform: AffineMatrix,
  lineWidth: number,
): IVec2[] {
  return getLineHeadStruct(head.type).getWrapperPath(head, transform, lineWidth);
}

export function getLineHeadRotationOriginDistance<T extends LineHead>(head: T, lineWidth: number): number | undefined {
  return getLineHeadStruct(head.type).getRotationOriginDistance?.(head, lineWidth);
}
