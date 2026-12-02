import type { Meta, StoryObj } from "@storybook/react-vite";

import { LogoImg } from "../components/logo-img";

const meta: Meta<typeof LogoImg> = {
  title: "Primitives/LogoImg",
  component: LogoImg,
};

export default meta;
type Story = StoryObj<typeof LogoImg>;

export const Monograms: Story = {
  render: () => (
    <div className="flex items-center gap-4">
      <LogoImg name="Monzo Bank" size={24} />
      <LogoImg name="Transport for London" size={32} />
      <LogoImg name="Octopus Energy" size={48} />
    </div>
  ),
};
