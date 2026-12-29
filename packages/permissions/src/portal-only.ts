// Source: B05 Contracts › Scopes + Portal-only; ADR 0006 D4.
export type PortalOnlyRow = {
  readonly procedure: `${string}.${string}`;
  readonly kind: "portal_only" | "binary_deviation";
  readonly reason: string;
  readonly lands: `B${number}` | "B16b";
};

export const PORTAL_ONLY = [
  /* ═══ Spine (stack lane ops) — Access · Platform; B01–B06, B34 and spine PRs (ADR 0006 D4) ═══ */
  {
    procedure: "developer.*",
    kind: "portal_only",
    reason:
      "a credential must not mint credentials; a new secret is shown once, in a browser session",
    lands: "B05",
  },
  {
    procedure: "oauth.*",
    kind: "portal_only",
    reason: "consent is the human's act in a browser by definition",
    lands: "B05",
  },
  {
    procedure: "preferences.*",
    kind: "portal_only",
    reason: "presentation state of the dashboard, meaningless to an agent",
    lands: "B06",
  },

  /* ═══ Lane A — ledger & rhythm (ADR 0006 D4) ══════════════════════════════════════════════════ */
  { procedure: "rules.run", kind: "portal_only", reason: "jobs → API only", lands: "B14" },

  /* ═══ Lane B — connections & budgets (ADR 0006 D4) ════════════════════════════════════════════ */

  {
    procedure: "notifications.send",
    kind: "portal_only",
    reason: "jobs → API only",
    lands: "B16b",
  },
  {
    procedure: "imports.readFile",
    kind: "portal_only",
    reason: "jobs → API only",
    lands: "B11",
  },

  /* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0006 D4) ═══════════════════════════════════ */
  {
    procedure: "documents.download",
    kind: "binary_deviation",
    reason:
      "REST streams the original file. tRPC, MCP and the CLI receive a short-lived signed URL.",
    lands: "B19",
  },
  { procedure: "inbox.ingestEmail", kind: "portal_only", reason: "jobs → API only", lands: "B19" },
  {
    procedure: "merchants.mergeSource",
    kind: "portal_only",
    reason: "jobs → API only",
    lands: "B18",
  },
  {
    procedure: "merchants.resolutionSource",
    kind: "portal_only",
    reason: "jobs → API only",
    lands: "B18",
  },
  {
    procedure: "merchants.candidates",
    kind: "portal_only",
    reason: "jobs → API only",
    lands: "B18",
  },
  {
    procedure: "export.build",
    kind: "portal_only",
    reason: "jobs → API only",
    lands: "B09",
  },
  {
    procedure: "onboarding.dismissChecklist",
    kind: "portal_only",
    reason: "a UI preference: it hides Home's Get started checklist (DZ-77)",
    lands: "B09",
  },
] as const satisfies readonly PortalOnlyRow[];
