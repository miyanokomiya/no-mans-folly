import type { DocOutput } from "../models/document";
import type { Shape } from "../models";
import { createShape, getCommonStruct } from "../shapes";
import { isTreeShapeBase, type TreeShapeBase } from "../shapes/tree/core";
import { isTreeNodeShape, type TreeNodeShape } from "../shapes/tree/treeNode";
import { isTreeRootShape, type TreeRootShape } from "../shapes/tree/treeRoot";
import { createFillStyle } from "../utils/fillStyle";
import { generateUuid } from "../utils/random";
import { createStrokeStyle } from "../utils/strokeStyle";
import { getStrokePatch, parsePaint, type StrokeInput } from "./style";
import {
  createDoc,
  getBlockAttributes,
  getInlineAttributes,
  getPatchToFitText,
  type MeasureText,
  type TextInput,
  type TextStyleInput,
} from "./text";

/**
 * "indented" is the style of file trees.
 */
const TREE_DIRECTIONS = {
  right: { direction: 1, dropdown: undefined },
  left: { direction: 3, dropdown: undefined },
  down: { direction: 2, dropdown: undefined },
  up: { direction: 0, dropdown: undefined },
  indented: { direction: 1, dropdown: 2 },
} as const satisfies { [name: string]: Pick<TreeNodeShape, "direction" | "dropdown"> };

export type TreeDirectionName = keyof typeof TREE_DIRECTIONS;
export const TREE_DIRECTION_NAMES = Object.keys(TREE_DIRECTIONS) as [TreeDirectionName];

export type NewTreeNodeInput = TextStyleInput &
  StrokeInput & {
    ref: string;
    parent?: string;
    direction?: TreeDirectionName;
    x?: number;
    y?: number;
    text?: TextInput;
    maxWidth?: number;
    fill?: string;
    siblingGap?: number;
    childGap?: number;
  };

/**
 * Creates nodes one by one, since each node depends on preceding ones.
 * Their positions have to be settled by the layout logic afterwards.
 */
export function newTreeBuilder(shapes: Shape[], measureText: MeasureText) {
  const treeShapes = new Map<string, TreeShapeBase>(shapes.filter(isTreeShapeBase).map((s) => [s.id, s]));
  const rootDirections = new Map<string, TreeDirectionName>();

  function getRelation(
    input: NewTreeNodeInput,
    parent: Shape,
  ): Pick<TreeNodeShape, "parentId" | "treeParentId" | "direction" | "dropdown"> {
    const { ref, direction } = input;
    if (input.siblingGap !== undefined || input.childGap !== undefined) {
      throw new Error(`Only the root of a tree can have siblingGap and childGap: ${ref}`);
    }

    if (isTreeNodeShape(parent) && treeShapes.has(parent.parentId ?? "")) {
      if (direction && direction !== getTreeDirectionName(parent)) {
        throw new Error(`Only the root of a tree and its children can have their own direction: ${ref}`);
      }
      return {
        parentId: parent.parentId,
        treeParentId: parent.id,
        direction: parent.direction,
        dropdown: parent.dropdown,
      };
    }

    if (!isTreeRootShape(parent)) throw new Error(`The parent isn't a tree node: ${input.parent}`);

    const sibling = Array.from(treeShapes.values()).findLast(
      (s): s is TreeNodeShape => isTreeNodeShape(s) && s.treeParentId === parent.id,
    );
    // New roots always have their direction. Existing ones don't keep it, so follow their children.
    const name = direction ?? rootDirections.get(parent.id);
    const relation = name ? TREE_DIRECTIONS[name] : (sibling ?? TREE_DIRECTIONS.right);
    if (sibling && (sibling.dropdown === undefined) !== (relation.dropdown === undefined)) {
      throw new Error(`"indented" can't be mixed with other directions in a tree: ${ref}`);
    }
    return {
      parentId: parent.id,
      treeParentId: parent.id,
      direction: relation.direction,
      dropdown: relation.dropdown,
    };
  }

  async function create(
    input: NewTreeNodeInput,
    parent: Shape | undefined,
    findex: string,
  ): Promise<[TreeShapeBase, DocOutput]> {
    const base = {
      id: generateUuid(),
      findex,
      fill: input.fill ? createFillStyle(parsePaint(input.fill)) : undefined,
      stroke: createStrokeStyle(getStrokePatch(input)),
      maxWidth: input.maxWidth,
    };
    const shape: TreeShapeBase = parent
      ? createShape<TreeNodeShape>(getCommonStruct, "tree_node", { ...base, ...getRelation(input, parent) })
      : createShape<TreeRootShape>(getCommonStruct, "tree_root", {
          ...base,
          p: { x: input.x ?? 0, y: input.y ?? 0 },
          siblingMargin: input.siblingGap,
          childMargin: input.childGap,
        });
    if (!parent) rootDirections.set(shape.id, input.direction ?? "right");

    const doc = createDoc(input.text ?? "", getInlineAttributes(input), getBlockAttributes(input));
    const ret = { ...shape, ...(await getPatchToFitText(shape, doc, measureText)) } as TreeShapeBase;
    treeShapes.set(ret.id, ret);
    return [ret, doc];
  }

  return { create };
}

export function getTreeDirectionName({ direction, dropdown }: TreeNodeShape): TreeDirectionName {
  if (dropdown !== undefined) return "indented";
  return TREE_DIRECTION_NAMES.find((name) => TREE_DIRECTIONS[name].direction === direction) ?? "right";
}
