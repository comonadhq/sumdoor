import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";

const meta: Meta<typeof EmptyState> = {
  title: "Primitives/EmptyState",
  component: EmptyState,
};

export default meta;
type Story = StoryObj<typeof EmptyState>;

export const Variants: Story = {
  render: () => (
    <div className="grid gap-4 md:grid-cols-3">
      <EmptyState
        variant="no_data"
        title="No accounts yet"
        body="Import a CSV or add a manual account to start."
        action={<Button type="button">Add your data</Button>}
      />
      <EmptyState
        variant="none_yet"
        title="No bills on the calendar yet"
        body="Confirm a suggested recurring payment to add it."
        action={
          <Button type="button" variant="outline">
            Review suggestions
          </Button>
        }
      />
      <EmptyState
        variant="no_match"
        title="Nothing matches these filters"
        action={
          <Button type="button" variant="outline">
            Clear filters
          </Button>
        }
      />
    </div>
  ),
};
