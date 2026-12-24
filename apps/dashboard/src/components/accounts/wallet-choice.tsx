"use client";

import { Input } from "@sumdoor/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { useTRPC } from "../../trpc/client";
import type { Wallet } from "./door-types";
import { Field, SelectField } from "./field";

const NO_WALLET = "none";
const NEW_WALLET = "new";

export function useWalletChoice(initialWalletId: string | null) {
  const trpc = useTRPC();
  const upsertWallet = useMutation(trpc.wallets.upsert.mutationOptions());
  const [choice, setChoice] = useState(initialWalletId ?? NO_WALLET);
  const [newName, setNewName] = useState("");

  return {
    choice,
    setChoice,
    newName,
    setNewName,
    isChanged: choice !== (initialWalletId ?? NO_WALLET),
    isNamed: choice !== NEW_WALLET || newName.trim() !== "",
    resolve: async (): Promise<string | null> => {
      if (choice === NO_WALLET) return null;
      if (choice !== NEW_WALLET) return choice;
      const wallet = await upsertWallet.mutateAsync({ name: newName.trim() });
      setChoice(wallet.id);
      setNewName("");
      return wallet.id;
    },
  };
}

export function WalletField({
  id,
  wallets,
  state,
}: {
  readonly id: string;
  readonly wallets: readonly Wallet[];
  readonly state: ReturnType<typeof useWalletChoice>;
}) {
  const t = useTranslations("ledger");
  return (
    <>
      <SelectField
        id={id}
        label={t("field.wallet")}
        value={state.choice}
        onChange={state.setChoice}
        items={[
          { value: NO_WALLET, label: t("wallet.none") },
          ...wallets.map(({ id: value, name }) => ({ value, label: name })),
          { value: NEW_WALLET, label: t("wallet.new") },
        ]}
      />
      {state.choice === NEW_WALLET ? (
        <Field id={`${id}-name`} label={t("field.walletName")}>
          <Input
            id={`${id}-name`}
            value={state.newName}
            required
            onChange={(event) => state.setNewName(event.target.value)}
          />
        </Field>
      ) : null}
    </>
  );
}
