import type { Meta, StoryObj } from "@storybook/react-vite";

import { StatusChip } from "../components/status-chip";

const meta: Meta<typeof StatusChip> = {
  title: "Primitives/StatusChip",
  component: StatusChip,
};

export default meta;
type Story = StoryObj<typeof StatusChip>;

export const VariantsAndTones: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <StatusChip word="Synced" variant="positive" />
      <StatusChip word="Posted" variant="positive" tone="quiet" />
      <StatusChip word="Needs review" variant="warning" />
      <StatusChip word="Updating" variant="info" />
      <StatusChip word="Overdue" variant="danger" />
      <StatusChip word="Not available" variant="neutral" />
      <StatusChip word="Manual" variant="neutral" tone="quiet" />
    </div>
  ),
};
