import type { Meta, StoryObj } from "@storybook/react-vite";

import { Button } from "../components/button";

const meta: Meta<typeof Button> = {
  title: "Base/Button",
  component: Button,
};

export default meta;
type Story = StoryObj<typeof Button>;

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button">Primary action</Button>
      <Button type="button" variant="outline">
        Outline
      </Button>
      <Button type="button" variant="ghost">
        Ghost
      </Button>
      <Button type="button" variant="destructive">
        Delete
      </Button>
    </div>
  ),
};
