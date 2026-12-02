import type { Meta, StoryObj } from "@storybook/react-vite";

import { Kbd } from "../components/kbd";

const meta: Meta<typeof Kbd> = {
  title: "Primitives/Kbd",
  component: Kbd,
};

export default meta;
type Story = StoryObj<typeof Kbd>;

export const Shortcuts: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <Kbd label="Command K">⌘K</Kbd>
      <Kbd label="Escape">Esc</Kbd>
      <Kbd label="Mask amounts">m</Kbd>
    </div>
  ),
};
