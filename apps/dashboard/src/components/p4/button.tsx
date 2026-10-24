import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "default" | "outline" | "ghost" | "destructive";
export type ButtonSize = "default" | "table" | "chip" | "icon";

const VARIANT: Record<ButtonVariant, string> = {
  default: "bg-primary text-primary-foreground hover:opacity-90",
  outline: "border border-border bg-background text-foreground hover:bg-accent",
  ghost: "text-foreground hover:bg-accent",
  destructive: "bg-destructive text-destructive-foreground hover:opacity-90",
};

const SIZE: Record<ButtonSize, string> = {
  default: "h-9 px-3.5 text-sm",
  table: "h-8 px-3 text-sm",
  chip: "h-7 px-2.5 text-xs",
  icon: "size-9",
};

export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";

export const focusRingInset =
  "focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2";

export const linkClass = `rounded-xs underline decoration-input decoration-1 underline-offset-3 hover:decoration-foreground ${focusRing}`;

export function buttonClass(variant: ButtonVariant = "default", size: ButtonSize = "default") {
  return `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium disabled:pointer-events-none disabled:opacity-50 ${focusRing} ${VARIANT[variant]} ${SIZE[size]}`;
}

export function Button({
  variant,
  size,
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button type={type} className={`${buttonClass(variant, size)} ${className}`} {...props} />;
}
