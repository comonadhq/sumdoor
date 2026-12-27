export interface CommandMenuState {
  readonly open: boolean;
  readonly query: string;
  readonly pages: string[];
  readonly loadingSources: readonly string[];
}

export type CommandMenuAction =
  | { readonly type: "toggled" }
  | { readonly type: "open-changed"; readonly open: boolean }
  | { readonly type: "close-completed" }
  | { readonly type: "query-changed"; readonly query: string }
  | { readonly type: "pages-changed"; readonly pages: string[] }
  | { readonly type: "source-loading-changed"; readonly id: string; readonly loading: boolean };

export const CLOSED_COMMAND_MENU: CommandMenuState = {
  open: false,
  query: "",
  pages: [],
  loadingSources: [],
};

export function reduceCommandMenu(
  state: CommandMenuState,
  action: CommandMenuAction,
): CommandMenuState {
  switch (action.type) {
    case "toggled":
      return reduceCommandMenu(state, { type: "open-changed", open: !state.open });
    case "open-changed":
      return action.open
        ? { open: true, query: "", pages: [], loadingSources: [] }
        : { ...state, open: false, loadingSources: [] };
    case "close-completed":
      return state.open ? state : CLOSED_COMMAND_MENU;
    case "query-changed":
      return { ...state, query: action.query };
    case "pages-changed":
      return { ...state, query: "", pages: action.pages, loadingSources: [] };
    case "source-loading-changed": {
      if (!state.open) {
        return state;
      }
      const alreadyLoading = state.loadingSources.includes(action.id);
      if (action.loading === alreadyLoading) {
        return state;
      }
      return {
        ...state,
        loadingSources: action.loading
          ? [...state.loadingSources, action.id]
          : state.loadingSources.filter((id) => id !== action.id),
      };
    }
    default: {
      const unknown: never = action;
      return unknown;
    }
  }
}
