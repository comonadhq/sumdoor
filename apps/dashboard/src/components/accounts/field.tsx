import { Label } from "@sumdoor/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@sumdoor/ui/components/select";
import type { ReactNode } from "react";

export function Field({
  id,
  label,
  hint,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {typeof hint === "string" ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : (
        hint
      )}
    </div>
  );
}

export function SelectField<Value extends string>({
  id,
  label,
  hint,
  items,
  value,
  placeholder,
  disabled = false,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly items: readonly { readonly value: Value; readonly label: string }[];
  readonly value: Value | null;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: Value) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Select
        items={[...items]}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onValueChange={(next) => {
          if (next !== null) onChange(next);
        }}
      >
        <SelectLabel>{label}</SelectLabel>
        <SelectTrigger
          id={id}
          className="w-full"
          aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function FormMessage({
  tone,
  children,
}: {
  readonly tone: "saved" | "error";
  readonly children: ReactNode;
}) {
  return tone === "saved" ? (
    <p role="status" className="text-sm text-positive-ink">
      {children}
    </p>
  ) : (
    <p role="alert" className="text-sm text-danger-ink">
      {children}
    </p>
  );
}
