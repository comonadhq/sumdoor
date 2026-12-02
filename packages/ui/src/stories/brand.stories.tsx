import type { Meta, StoryObj } from "@storybook/react-vite";

import { Lockup, Mark, Wordmark } from "../brand";

const meta: Meta = {
  title: "Brand/Identity",
};

export default meta;
type Story = StoryObj;

export const BrandSet: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-8">
      <Mark size={24} />
      <Mark size={40} />
      <Wordmark />
      <Lockup />
    </div>
  ),
};
