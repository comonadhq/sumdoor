"use client";

import { Check, ChevronDown, X } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { Amount } from "./amount";
import { Button, focusRing } from "./button";
import { Kbd } from "./kbd";
import { useMask } from "./mask";

export function Switch({
  name,
  on,
  onChange,
}: {
  name: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2.5">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => onChange(!on)}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-md border border-transparent motion-safe:transition-colors ${focusRing} ${
          on ? "bg-primary" : "bg-input"
        }`}
      >
        <span
          aria-hidden
          className={`size-4 rounded-md bg-background motion-safe:transition-transform ${on ? "translate-x-4" : "translate-x-0"}`}
        />
      </button>
      <label htmlFor={id}>{name}</label>
    </div>
  );
}

export function MaskSwitch() {
  const { masked, setMasked } = useMask();
  return <Switch name="Mask amounts" on={masked} onChange={setMasked} />;
}

export function Checkbox({
  name,
  defaultChecked = false,
}: {
  name: string;
  defaultChecked?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2.5">
      <span className="relative inline-flex size-4">
        <input
          id={id}
          type="checkbox"
          defaultChecked={defaultChecked}
          className={`peer size-4 appearance-none rounded-md border border-input bg-background checked:border-primary checked:bg-primary ${focusRing}`}
        />
        <Check
          aria-hidden
          size={12}
          strokeWidth={2.5}
          className="pointer-events-none absolute inset-0.5 hidden text-primary-foreground peer-checked:block"
        />
      </span>
      <label htmlFor={id}>{name}</label>
    </div>
  );
}

export function TextInput({ name, placeholder }: { name: string; placeholder: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-xs">
        {name}
      </label>
      <input
        id={id}
        placeholder={placeholder}
        className={`h-9 w-full rounded-md border border-input bg-background px-3 text-sm placeholder:text-muted-foreground ${focusRing}`}
      />
    </div>
  );
}

export function Select({ name, options }: { name: string; options: readonly string[] }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-xs">
        {name}
      </label>
      <span className="relative">
        <select
          id={id}
          className={`h-9 w-full appearance-none rounded-md border border-input bg-background pr-8 pl-3 text-sm ${focusRing}`}
        >
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
        <ChevronDown
          aria-hidden
          size={16}
          strokeWidth={1.5}
          className="pointer-events-none absolute top-2.5 right-2.5 text-muted-foreground"
        />
      </span>
    </div>
  );
}

export function Tabs({ tabs }: { tabs: readonly { name: string; body: ReactNode }[] }) {
  const [active, setActive] = useState(0);
  const base = useId();
  return (
    <div>
      <div
        role="tablist"
        className="inline-flex h-9 items-center gap-0.5 rounded-md bg-muted p-0.5"
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.name}
            id={`${base}-tab-${index}`}
            type="button"
            role="tab"
            aria-selected={active === index}
            aria-controls={`${base}-panel-${index}`}
            tabIndex={active === index ? 0 : -1}
            onClick={() => setActive(index)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") setActive((active + 1) % tabs.length);
              if (event.key === "ArrowLeft") setActive((active - 1 + tabs.length) % tabs.length);
            }}
            className={`relative h-8 rounded-md px-3 font-medium text-sm ${focusRing} ${
              active === index
                ? "bg-background text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.name}
            {active === index ? (
              <span aria-hidden className="absolute inset-x-3 bottom-1 h-0.5 bg-foreground" />
            ) : null}
          </button>
        ))}
      </div>
      {tabs.map((tab, index) => (
        <div
          key={tab.name}
          id={`${base}-panel-${index}`}
          role="tabpanel"
          aria-labelledby={`${base}-tab-${index}`}
          hidden={active !== index}
          className="pt-3 text-muted-foreground"
        >
          {tab.body}
        </div>
      ))}
    </div>
  );
}

export function DialogDemo() {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button variant="outline" onClick={() => ref.current?.showModal()}>
        Open dialog
      </Button>
      <dialog
        ref={ref}
        aria-labelledby="p4-dialog-title"
        className="m-auto w-[min(420px,calc(100vw-32px))] rounded-md border border-border bg-popover p-6 text-foreground shadow-sheet backdrop:bg-overlay"
      >
        <h3 id="p4-dialog-title" className="font-semibold text-base">
          Merge these two Transactions?
        </h3>
        <p className="mt-2 text-muted-foreground">
          The older row keeps its Category and notes. You can undo this from Activity.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button onClick={() => ref.current?.close()}>Merge</Button>
        </div>
      </dialog>
    </>
  );
}

export function SheetDemo() {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button variant="outline" onClick={() => ref.current?.showModal()}>
        Open sheet
      </Button>
      <dialog
        ref={ref}
        aria-labelledby="p4-sheet-title"
        className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-full rounded-md border border-border bg-popover p-6 text-foreground shadow-sheet backdrop:bg-overlay md:w-[480px]"
      >
        <div className="flex items-start justify-between gap-4">
          <h3 id="p4-sheet-title" className="font-semibold text-base">
            Corner Grocer
          </h3>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={() => ref.current?.close()}
          >
            <X aria-hidden size={16} strokeWidth={1.5} />
          </Button>
        </div>
        <Amount amountMinor={-2340} currency="GBP" className="mt-4 block text-4xl" />
        <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt className="text-muted-foreground">Account</dt>
          <dd>Everyday GBP</dd>
          <dt className="text-muted-foreground">Category</dt>
          <dd>Groceries</dd>
          <dt className="text-muted-foreground">Booked</dt>
          <dd className="tabular font-mono">23 Oct 2026</dd>
        </dl>
        <p className="mt-8 flex items-center gap-1.5 text-muted-foreground text-xs">
          <Kbd>Esc</Kbd> close
        </p>
      </dialog>
    </>
  );
}
