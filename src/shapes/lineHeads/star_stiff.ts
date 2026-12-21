import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight } from "./core";

function defineStarStiffHead(type: string, label: string, filled: boolean) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape(head, lineWidth) {
      return {
        draw: [{ kind: "path", points: getStarPoints(getHeadBaseHeight(lineWidth, head.size)), closed: true, filled }],
        fixedRotation: true,
      };
    },
  });
}

export const LineHeadStarStiffFilled = defineStarStiffHead("star_stiff_filled", "StartStiffFilled", true);
export const LineHeadStarStiffBlank = defineStarStiffHead("star_stiff_blank", "StarStiffBlank", false);

function getStarPoints(height: number): IVec2[] {
  const unitR = (Math.PI * 2) / 5;

  const outerRadius = height / 2;
  const ops = [0, 1, 2, 3, 4].map<IVec2>((i) => {
    const r = unitR * i - Math.PI / 2;
    return { x: Math.cos(r) * outerRadius, y: Math.sin(r) * outerRadius };
  });

  const innerRadius = outerRadius * 0.5;
  const ips = [0, 1, 2, 3, 4].map<IVec2>((i) => {
    const r = unitR * i + Math.PI / 2;
    return { x: Math.cos(r) * innerRadius, y: Math.sin(r) * innerRadius };
  });

  return [ops[0], ips[3], ops[1], ips[4], ops[2], ips[0], ops[3], ips[1], ops[4], ips[2]];
}
