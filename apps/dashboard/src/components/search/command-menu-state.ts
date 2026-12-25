export interface CommandMenuState {
  readonly open: boolean;
  readonly query: string;
  readonly pages: string[];
}

export type CommandMenuAction =
  | { readonly type: "toggled" }
  | { readonly type: "open-changed"; readonly open: boolean }
  | { readonly type: "query-changed"; readonly query: string }
  | { readonly type: "pages-changed"; readonly pages: string[] };

export const CLOSED_COMMAND_MENU: CommandMenuState = { open: false, query: "", pages: [] };

export function reduceCommandMenu(
  state: CommandMenuState,
  action: CommandMenuAction,
): CommandMenuState {
  switch (action.type) {
    case "toggled":
      return reduceCommandMenu(state, { type: "open-changed", open: !state.open });
    case "open-changed":
      return action.open ? { open: true, query: "", pages: [] } : CLOSED_COMMAND_MENU;
    case "query-changed":
      return { ...state, query: action.query };
    case "pages-changed":
      return { ...state, query: "", pages: action.pages };
    default: {
      const unknown: never = action;
      return unknown;
    }
  }
}
