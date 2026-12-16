/** Only numeric offsets into the masked page and inert formatting are exposed to the renderer. */
export interface OfficeStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  fill?: string;
  size?: number;
  align?: "left" | "center" | "right" | "justify";
}
export interface OfficeBlock extends OfficeStyle {
  runs: Array<OfficeStyle & { start: number; end: number }>;
  heading?: number;
  table?: number;
  row?: number;
  cell?: number;
  bullet?: boolean;
}
export interface OfficeShape {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  fill?: string;
  placeholder?: "title" | "ctrTitle" | "subTitle" | "body";
  blocks: OfficeBlock[];
}
export interface OfficeLayout {
  shapes: OfficeShape[];
  width?: number;
  height?: number;
  columns?: number[];
  cells?: Array<[number, number, OfficeStyle & { display?: string }]>;
  merges?: Array<[number, number, number, number]>;
}
