import { IVec2 } from "okageo";
import { LineHead } from "../../models";
import { defineLineHead, getHeadBaseHeight } from "./core";

/**
 * Stiff heads are centered on the endpoint and never rotated.
 */
function defineStiffPolygonHead(type: string, label: string, getPoints: (h: number) => IVec2[], filled: boolean) {
  return defineLineHead<LineHead>({
    label,
    create: (arg) => ({ ...arg, type }),
    getShape(head, lineWidth) {
      return {
        draw: [{ kind: "path", points: getPoints(getHeadBaseHeight(lineWidth, head.size)), closed: true, filled }],
        fixedRotation: true,
      };
    },
  });
}

export const LineHeadStarStiffFilled = defineStiffPolygonHead(
  "star_stiff_filled",
  "StartStiffFilled",
  getStarPoints,
  true,
);
export const LineHeadStarStiffBlank = defineStiffPolygonHead(
  "star_stiff_blank",
  "StarStiffBlank",
  getStarPoints,
  false,
);

function getDiamondPoints(h: number): IVec2[] {
  return [
    { x: 0, y: -h / 2 },
    { x: h / 2, y: 0 },
    { x: 0, y: h / 2 },
    { x: -h / 2, y: 0 },
  ];
}

export const LineHeadDiamondStiffFilled = defineStiffPolygonHead(
  "diamond_stiff_filled",
  "DiamondStiffFilled",
  getDiamondPoints,
  true,
);
export const LineHeadDiamondStiffBlank = defineStiffPolygonHead(
  "diamond_stiff_blank",
  "DiamondStiffBlank",
  getDiamondPoints,
  false,
);

function getSquarePoints(h: number): IVec2[] {
  return [
    { x: -h / 2, y: -h / 2 },
    { x: h / 2, y: -h / 2 },
    { x: h / 2, y: h / 2 },
    { x: -h / 2, y: h / 2 },
  ];
}

export const LineHeadSquareStiffFilled = defineStiffPolygonHead(
  "square_stiff_filled",
  "SquareStiffFilled",
  getSquarePoints,
  true,
);
export const LineHeadSquareStiffBlank = defineStiffPolygonHead(
  "square_stiff_blank",
  "SquareStiffBlank",
  getSquarePoints,
  false,
);

export const LineHeadCrossStiff = defineLineHead<LineHead>({
  label: "CrossStiff",
  create: (arg) => ({ ...arg, type: "cross_stiff" }),
  getShape(head, lineWidth) {
    const r = getHeadBaseHeight(lineWidth, head.size) / 2;
    return {
      draw: [
        {
          kind: "path",
          points: [
            { x: -r, y: -r },
            { x: r, y: r },
          ],
        },
        {
          kind: "path",
          points: [
            { x: -r, y: r },
            { x: r, y: -r },
          ],
        },
      ],
      fixedRotation: true,
    };
  },
});

export const LineHeadCirclePlusStiff = defineLineHead<LineHead>({
  label: "CirclePlusStiff",
  create: (arg) => ({ ...arg, type: "circle_plus_stiff" }),
  getShape(head, lineWidth) {
    const r = getHeadBaseHeight(lineWidth, head.size) / 2;
    return {
      draw: [
        { kind: "circle", c: { x: 0, y: 0 }, r },
        {
          kind: "path",
          points: [
            { x: -r, y: 0 },
            { x: r, y: 0 },
          ],
        },
        {
          kind: "path",
          points: [
            { x: 0, y: -r },
            { x: 0, y: r },
          ],
        },
      ],
      fixedRotation: true,
    };
  },
});

export const LineHeadCircleMinusStiff = defineLineHead<LineHead>({
  label: "CircleMinusStiff",
  create: (arg) => ({ ...arg, type: "circle_minus_stiff" }),
  getShape(head, lineWidth) {
    const r = getHeadBaseHeight(lineWidth, head.size) / 2;
    return {
      draw: [
        { kind: "circle", c: { x: 0, y: 0 }, r },
        {
          kind: "path",
          points: [
            { x: -r, y: 0 },
            { x: r, y: 0 },
          ],
        },
      ],
      fixedRotation: true,
    };
  },
});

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
