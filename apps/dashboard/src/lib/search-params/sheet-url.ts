export function removeSheetParams(params: URLSearchParams) {
  if (params.has("sheet")) {
    params.delete("sheet");
    params.delete("id");
  }
  if (params.has("createdAccount")) params.delete("createdAccount");
}
