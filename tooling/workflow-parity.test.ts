import { expect, test } from "bun:test";
import { workflowNotes } from "./scaffolds";

test("[control:workflow-advisory] deployment without migration ordering remains an advisory diagnostic", () => {
  expect(workflowNotes("jobs:\n  deploy-api:\n    runs-on: ubuntu-latest", "")).toEqual([
    "workflow-parity advisory until B04/S4: deployment lacks migrate dependency",
  ]);
  expect(workflowNotes("jobs:\n  migrate: {}\n  deploy-api:\n    needs: migrate", "")).toEqual([]);
});
