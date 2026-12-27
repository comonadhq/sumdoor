import { ADD_DATA_OPTIONS } from "../add-data/registry";

export const CSV_IMPORT_AVAILABLE = ADD_DATA_OPTIONS.some((option) => option.block === "B11");
