"use client";

import { useId } from "react";
import {
  OrderPaymentMethodSchema,
  type OrderAdvanceInput,
  type OrderPaymentMethod,
} from "@aaraj/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatBdtPrice } from "@/lib/currency";
import { orderPaymentMethodLabels } from "./orders-format";

export type OrderPaymentDraft = {
  amount: string;
  method: OrderPaymentMethod;
  reference: string;
};

export const emptyOrderPaymentDraft: OrderPaymentDraft = {
  amount: "",
  method: "bkash",
  reference: "",
};

export function parseOrderPaymentDraft(
  draft: OrderPaymentDraft,
  maximumBdt: number,
): OrderAdvanceInput | null {
  const amountBdt = Number(draft.amount);
  if (
    !Number.isSafeInteger(amountBdt) ||
    amountBdt <= 0 ||
    amountBdt > maximumBdt
  ) {
    return null;
  }
  return {
    amountBdt,
    method: draft.method,
    reference: draft.reference.trim() || null,
  };
}

export function OrderAmountField({
  autoFocus = false,
  disabled = false,
  label,
  maximumBdt,
  onChange,
  value,
}: {
  autoFocus?: boolean;
  disabled?: boolean;
  label: string;
  maximumBdt: number | null;
  onChange: (value: string) => void;
  value: string;
}) {
  const id = useId();
  const invalid =
    value !== "" &&
    parseOrderPaymentDraft(
      { ...emptyOrderPaymentDraft, amount: value },
      maximumBdt ?? Number.MAX_SAFE_INTEGER,
    ) === null;

  return (
    <div className="grid gap-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <label className="text-sm font-medium" htmlFor={id}>
          {label}
        </label>
        {maximumBdt !== null && maximumBdt > 0 && (
          <Button
            disabled={disabled}
            onClick={() => onChange(String(maximumBdt))}
            size="sm"
            type="button"
            variant="ghost"
          >
            Full {formatBdtPrice({ amountBdt: maximumBdt })}
          </Button>
        )}
      </div>
      <Input
        aria-invalid={invalid}
        autoFocus={autoFocus}
        disabled={disabled}
        id={id}
        inputMode="numeric"
        onChange={(event) => onChange(event.target.value.trim())}
        value={value}
      />
      {invalid && (
        <p className="text-sm text-destructive" role="alert">
          {maximumBdt === null
            ? "Enter a whole BDT amount."
            : `Enter a whole BDT amount up to ${formatBdtPrice({ amountBdt: maximumBdt })}.`}
        </p>
      )}
    </div>
  );
}

export function OrderPaymentFields({
  amountLabel,
  autoFocus = false,
  disabled = false,
  draft,
  maximumBdt,
  onChange,
}: {
  amountLabel: string;
  autoFocus?: boolean;
  disabled?: boolean;
  draft: OrderPaymentDraft;
  maximumBdt: number | null;
  onChange: (draft: OrderPaymentDraft) => void;
}) {
  return (
    <div className="grid gap-3">
      <OrderAmountField
        autoFocus={autoFocus}
        disabled={disabled}
        label={amountLabel}
        maximumBdt={maximumBdt}
        onChange={(amount) => onChange({ ...draft, amount })}
        value={draft.amount}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2 text-sm font-medium">
          <span>Method</span>
          <Select
            disabled={disabled}
            itemToStringLabel={(value: OrderPaymentMethod) =>
              orderPaymentMethodLabels[value]
            }
            onValueChange={(value) => {
              if (value) onChange({ ...draft, method: value });
            }}
            value={draft.method}
          >
            <SelectTrigger aria-label="Payment method" className="h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {OrderPaymentMethodSchema.options.map((method) => (
                <SelectItem key={method} value={method}>
                  {orderPaymentMethodLabels[method]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <label className="grid gap-2 text-sm font-medium">
          TrxID (optional)
          <Input
            autoComplete="off"
            disabled={disabled}
            maxLength={64}
            onChange={(event) =>
              onChange({ ...draft, reference: event.target.value })
            }
            value={draft.reference}
          />
        </label>
      </div>
    </div>
  );
}
