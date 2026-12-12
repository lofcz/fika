import { SVGPathData, SVGPathDataTransformer } from 'svg-pathdata';

/**
 * Parse an SVG path and convert arc (A) segments to cubic Bézier (C) segments.
 * @param d SVG path `d` attribute
 */
export const toPoints = (d: string) => {
  const pathData = new SVGPathData(d).transform(SVGPathDataTransformer.TO_ABS()).transform(SVGPathDataTransformer.NORMALIZE_HVZ()).transform(SVGPathDataTransformer.NORMALIZE_ST()).transform(SVGPathDataTransformer.QT_TO_C()).transform(SVGPathDataTransformer.A_TO_C());
  const points = [];
  for (const item of pathData.commands) {
    if (item.type === SVGPathData.MOVE_TO) {
      points.push({
        x: item.x,
        y: item.y,
        type: 'M',
        relative: false
      });
    } else if (item.type === SVGPathData.LINE_TO) {
      points.push({
        x: item.x,
        y: item.y,
        type: 'L',
        relative: false
      });
    } else if (item.type === SVGPathData.CURVE_TO) {
      points.push({
        x: item.x,
        y: item.y,
        type: 'C',
        relative: false,
        curve: {
          type: 'cubic',
          x1: item.x1,
          y1: item.y1,
          x2: item.x2,
          y2: item.y2
        }
      });
    } else if (item.type === SVGPathData.CLOSE_PATH) {
      points.push({
        close: true,
        type: 'Z'
      });
    }
  }
  return points;
};
export const getSvgPathRange = (path: string) => {
  try {
    const pathData = new SVGPathData(path).transform(SVGPathDataTransformer.TO_ABS()).transform(SVGPathDataTransformer.NORMALIZE_HVZ()).transform(SVGPathDataTransformer.NORMALIZE_ST()).transform(SVGPathDataTransformer.QT_TO_C()).transform(SVGPathDataTransformer.A_TO_C());
    const xList: number[] = [];
    const yList: number[] = [];
    for (const item of pathData.commands) {
      if ('x' in item) xList.push(item.x);
      if ('y' in item) yList.push(item.y);
    }
    return {
      minX: Math.min(...xList),
      minY: Math.min(...yList),
      maxX: Math.max(...xList),
      maxY: Math.max(...yList)
    };
  } catch {
    return {
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0
    };
  }
};
export type SvgPoints = ReturnType<typeof toPoints>;

// Some authoring tools repeat the sweep flag. Only try this after a strict
// parse fails, and only for a single explicit arc with one surplus argument.
// Compact flags, implicit arc repetitions and valid coordinates stay intact.
function repairArcFlags(d: string) {
  return d.replace(/[Aa][^a-df-z]*/gi, arc => {
    const args = arc.slice(1).trim().split(/[\s,]+/);
    if (args.length !== 8 || !/^[01]$/.test(args[4]) || args[4] !== args[5]) return arc;
    args.splice(5, 1);
    return arc[0] + args.join(' ') + ' ';
  });
}

/** PowerPoint uses native geometry. Isolate damage to one independent
 * subpath so a malformed drawing cannot prevent exporting the whole deck. */
export function pptxPathPoints(d: string): SvgPoints {
  try {
    return toPoints(d);
  } catch {
    // Relative moves depend on the preceding position. Only absolute moves
    // can restart the path safely after invalid geometry.
    return d.split(/(?=M)/).flatMap(part => {
      if (!part.trim()) return [];
      try {
        return toPoints(part);
      } catch {
        const repaired = repairArcFlags(part);
        if (repaired !== part) {
          try {
            return toPoints(repaired);
          } catch {
            // The subpath has other invalid commands.
          }
        }
        return [];
      }
    });
  }
}
