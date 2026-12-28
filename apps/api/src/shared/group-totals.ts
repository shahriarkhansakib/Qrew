/** The rows of a list that share a value, with one sum per currency. */
export interface GroupTotal {
  readonly key: string | null;
  readonly label: string | null;
  readonly count: number;
  readonly totals: { readonly currency: string; readonly totalMinor: number }[];
}

export interface GroupTotalPage {
  readonly items: GroupTotal[];
  readonly totalItems: number;
}
