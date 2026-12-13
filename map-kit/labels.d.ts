/** A centred rectangle in screen units. Angles run clockwise in radians. */
export interface LabelBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly angle: number
  readonly cos: number
  readonly sin: number
  /** Half the horizontal extent after rotation. */
  readonly dx: number
  /** Half the vertical extent after rotation. */
  readonly dy: number
}
/** Create a box from positive dimensions, including any padding. */
export declare function labelBox(
  x: number,
  y: number,
  width: number,
  height: number,
  angle?: number,
): LabelBox
/** Fit upright text along the visible part of a straight segment. */
export declare function lineLabel(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  viewWidth: number,
  viewHeight: number,
  width: number,
  height: number,
): LabelBox | null
/** A shared edge alone is not an overlap. */
export declare function overlaps(a: LabelBox, b: LabelBox): boolean
