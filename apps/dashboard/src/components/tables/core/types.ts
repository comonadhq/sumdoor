import type { ReactElement } from "react";

export interface DataTableColumnMeta {
  readonly sticky?: boolean;
  readonly interactive?: boolean;
  readonly rowTrigger?: boolean;
  readonly numeric?: boolean;
  readonly minWidth?: number;
  readonly defaultWidth?: number;
  readonly canHide?: boolean;
  readonly label?: string;
}

export interface DataTableBulkAction<TData> {
  readonly id: string;
  readonly label: string;
  readonly onAction: (rows: readonly TData[]) => void;
}

export interface DataTableEmptyConfig {
  readonly title: string;
  readonly body?: string;
  readonly action: ReactElement;
}

export function extractColumnMeta(meta: unknown): DataTableColumnMeta {
  if (typeof meta !== "object" || meta === null) return {};
  return meta;
}
