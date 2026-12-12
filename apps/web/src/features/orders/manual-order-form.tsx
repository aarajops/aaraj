"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  MAX_CART_LINES,
  ManualOrderCustomerSchema,
  ManualOrderInputSchema,
  type ManualOrderCustomer,
  type ManualOrderPreview,
  type OrderManagementDetail,
} from "@aaraj/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { X } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { searchManualOrderAccounts } from "@/features/customers/customers-client";
import { formatBdtPrice } from "@/lib/currency";
import { CustomerHistoryNote } from "./customer-history-note";
import {
  createManualOrder,
  OrderRequestError,
  previewManualOrder,
} from "./orders-client";
import {
  OrderAddressFields,
  orderAddressDraftSchema,
  toCheckoutAddressInput,
  toOrderAddressDraft,
  useBangladeshGeography,
  type OrderAddressDraft,
} from "./order-address-fields";
import type { OrderItems } from "./order-item-card";
import {
  emptyOrderPaymentDraft,
  OrderAmountField,
  OrderPaymentFields,
  parseOrderPaymentDraft,
  type OrderPaymentDraft,
} from "./order-payment-fields";
import { OrderItemsEditor } from "./order-items-editor";

const manualVariantLineFormSchema =
  ManualOrderInputSchema.shape.lines.element.extend({
    productId: z.uuid(),
    productName: z.string().min(1),
    color: z.string().min(1),
    sizeLabel: z.string().min(1),
    unitPriceBdt: z.number().int().nonnegative(),
  });

const manualComboLineFormSchema =
  ManualOrderInputSchema.shape.combos.element.extend({
    productName: z.string().min(1),
    unitPriceBdt: z.number().int().nonnegative(),
  });

const manualOrderFormSchema = z.object({
  selectedCustomer: ManualOrderCustomerSchema.nullable(),
  address: orderAddressDraftSchema,
  lines: z.array(manualVariantLineFormSchema).max(MAX_CART_LINES),
  combos: z.array(manualComboLineFormSchema).max(MAX_CART_LINES),
  manualDiscountBdt: z
    .number({ error: "Enter a whole amount." })
    .int({ error: "Enter a whole amount." })
    .min(0, { error: "Enter 0 or more." }),
  freeDelivery: z.boolean(),
});

type ManualOrderFormValues = z.infer<typeof manualOrderFormSchema>;

type PreviewState = {
  requestKey: string;
  value: ManualOrderPreview;
};

const emptyAddress: OrderAddressDraft = {
  recipientName: "",
  phone: "",
  divisionId: "",
  districtId: "",
  upazilaId: "",
  doorstepDetails: "",
};

const emptyManualOrderForm: ManualOrderFormValues = {
  selectedCustomer: null,
  address: emptyAddress,
  lines: [],
  combos: [],
  manualDiscountBdt: 0,
  freeDelivery: false,
};

export function ManualOrderForm({
  exchangeFrom = null,
}: {
  exchangeFrom?: OrderManagementDetail | null;
}) {
  const router = useRouter();
  const {
    control,
    handleSubmit,
    register,
    setValue,
    formState: { errors, isValid },
  } = useForm<ManualOrderFormValues>({
    resolver: zodResolver(manualOrderFormSchema),
    defaultValues: exchangeFrom
      ? {
          ...emptyManualOrderForm,
          address: toOrderAddressDraft(exchangeFrom.address),
        }
      : emptyManualOrderForm,
    mode: "onChange",
  });
  const address = useWatch({ control, name: "address" });
  const selectedCustomer = useWatch({ control, name: "selectedCustomer" });
  const lines =
    useWatch({ control, name: "lines" }) ?? emptyManualOrderForm.lines;
  const combos =
    useWatch({ control, name: "combos" }) ?? emptyManualOrderForm.combos;
  const manualDiscountBdt = useWatch({ control, name: "manualDiscountBdt" });
  const freeDelivery = useWatch({ control, name: "freeDelivery" });
  const { geography, geographyError } = useBangladeshGeography();
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerResults, setCustomerResults] = useState<ManualOrderCustomer[]>(
    [],
  );
  const [customerLoading, setCustomerLoading] = useState(false);
  const [customerError, setCustomerError] = useState(false);
  const [itemsComplete, setItemsComplete] = useState(true);
  const [previewState, setPreviewState] = useState<PreviewState | null>(null);
  const [agreedRequestKey, setAgreedRequestKey] = useState("");
  const [advanceDraft, setAdvanceDraft] = useState(emptyOrderPaymentDraft);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const createCommand = useRef<{ fingerprint: string; key: string } | null>(
    null,
  );
  const customerSearchId = useId();

  useEffect(() => {
    const search = customerSearch.trim();
    if (search.length < 2 || selectedCustomer) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setCustomerLoading(true);
      void searchManualOrderAccounts(search, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            setCustomerResults(result.rows);
            setCustomerError(false);
          }
        })
        .catch((error: unknown) => {
          if (error instanceof Error && error.name === "AbortError") return;
          if (!controller.signal.aborted) {
            setCustomerResults([]);
            setCustomerError(true);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setCustomerLoading(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [customerSearch, selectedCustomer]);

  const inputResult = useMemo(() => {
    if (!geography) return null;
    return ManualOrderInputSchema.safeParse({
      customerId: selectedCustomer?.id ?? null,
      address: toCheckoutAddressInput(address, geography),
      lines: lines.map(({ variantId, quantity }) => ({ variantId, quantity })),
      combos: combos.map(
        ({ lineId, productId, comboRevision, quantity, selections }) => ({
          lineId,
          productId,
          comboRevision,
          quantity,
          selections,
        }),
      ),
      manualDiscountBdt,
      freeDelivery,
    });
  }, [
    address,
    combos,
    freeDelivery,
    geography,
    lines,
    manualDiscountBdt,
    selectedCustomer,
  ]);
  const validInput = inputResult?.success ? inputResult.data : null;
  const requestKey = validInput ? JSON.stringify(validInput) : "";
  const preview =
    validInput && previewState?.requestKey === requestKey
      ? previewState.value
      : null;
  const agreed = Boolean(preview && agreedRequestKey === requestKey);
  const maximumPaidBdt = exchangeFrom
    ? Math.min(
        exchangeFrom.exchangeableBdt,
        preview?.totalBdt ?? Number.MAX_SAFE_INTEGER,
      )
    : (preview?.totalBdt ?? null);
  const paid = parseOrderPaymentDraft(
    advanceDraft,
    maximumPaidBdt ?? Number.MAX_SAFE_INTEGER,
  );
  const paidValid =
    paid !== null || (!exchangeFrom && advanceDraft.amount === "");
  const codDueBdt = preview ? preview.totalBdt - (paid?.amountBdt ?? 0) : 0;

  function chooseCustomer(customer: ManualOrderCustomer) {
    setValue("selectedCustomer", customer, {
      shouldDirty: true,
      shouldValidate: true,
    });
    setCustomerSearch("");
    setCustomerResults([]);
    setCustomerLoading(false);
    setCustomerError(false);
    setValue("address.recipientName", customer.name, {
      shouldDirty: true,
      shouldValidate: true,
    });
    setPreviewState(null);
    setErrorMessage(null);
  }

  function clearCustomer() {
    setValue("selectedCustomer", null, {
      shouldDirty: true,
      shouldValidate: true,
    });
    setPreviewState(null);
    setAgreedRequestKey("");
  }

  function changeAddress(changes: Partial<OrderAddressDraft>) {
    for (const field of Object.keys(changes) as Array<
      keyof OrderAddressDraft
    >) {
      setValue(`address.${field}`, changes[field] ?? "", {
        shouldDirty: true,
        shouldValidate: true,
      });
    }
    setErrorMessage(null);
  }

  function changePaid(draft: OrderPaymentDraft) {
    setAdvanceDraft(draft);
    setAgreedRequestKey("");
  }

  function changeItems(items: OrderItems, complete: boolean) {
    setItemsComplete(complete);
    setValue("lines", items.lines, { shouldDirty: true, shouldValidate: true });
    setValue("combos", items.combos, {
      shouldDirty: true,
      shouldValidate: true,
    });
    setPreviewState(null);
    setAgreedRequestKey("");
    setErrorMessage(null);
  }

  async function requestPreview() {
    if (
      !validInput ||
      (validInput.lines.length === 0 && validInput.combos.length === 0)
    ) {
      setErrorMessage(
        "Add at least one catalog item before previewing the Order.",
      );
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setAgreedRequestKey("");
    try {
      const value = await previewManualOrder(validInput);
      setPreviewState({ requestKey, value });
    } catch (error) {
      setPreviewState(null);
      setErrorMessage(
        error instanceof OrderRequestError
          ? error.message
          : "The current prices and delivery fee could not be loaded. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitOrder() {
    if (!validInput || !preview || !agreed || !paidValid) return;
    const fingerprint = `${requestKey}:${preview.fingerprint}:${JSON.stringify(paid)}`;
    if (createCommand.current?.fingerprint !== fingerprint) {
      createCommand.current = {
        fingerprint,
        key: window.crypto.randomUUID(),
      };
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      const order = await createManualOrder(
        {
          ...validInput,
          acceptedTotalBdt: preview.totalBdt,
          previewFingerprint: preview.fingerprint,
          customerAgreed: true,
          advance: exchangeFrom ? null : paid,
          exchange:
            exchangeFrom && paid
              ? { orderId: exchangeFrom.id, creditBdt: paid.amountBdt }
              : null,
        },
        createCommand.current.key,
      );
      router.push(`/admin/orders/${order.id}`);
    } catch (error) {
      if (
        error instanceof OrderRequestError &&
        error.errorCode === "MANUAL_ORDER_PREVIEW_CHANGED"
      ) {
        setPreviewState(null);
        setAgreedRequestKey("");
        createCommand.current = null;
      }
      setErrorMessage(
        error instanceof OrderRequestError
          ? error.message
          : "The Order could not be created. Retry after checking the current details.",
      );
      setBusy(false);
    }
  }

  const hasItems = lines.length > 0 || combos.length > 0;

  return (
    <form
      className="grid gap-6"
      noValidate
      onSubmit={handleSubmit(() => requestPreview())}
    >
      {!exchangeFrom && (
        <section className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:p-6">
          <div>
            <h2 className="text-lg font-semibold">Customer</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Link an existing account or create this as a staff-managed guest
              Order.
            </p>
          </div>
          {selectedCustomer ? (
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
              <div className="min-w-0">
                <p className="font-medium">{selectedCustomer.name}</p>
                <p className="truncate text-sm text-muted-foreground">
                  {selectedCustomer.email}
                </p>
              </div>
              <Button
                aria-label="Remove linked customer account"
                onClick={clearCustomer}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <div className="grid gap-2">
              <label className="text-sm font-medium" htmlFor={customerSearchId}>
                Search existing customer accounts (optional)
              </label>
              <Input
                autoComplete="off"
                id={customerSearchId}
                onChange={(event) => {
                  const value = event.target.value;
                  setCustomerSearch(value);
                  setCustomerResults([]);
                  setCustomerError(false);
                  setCustomerLoading(value.trim().length >= 2);
                }}
                placeholder="Name or email"
                type="search"
                value={customerSearch}
              />
              {customerLoading && (
                <p className="text-sm text-muted-foreground" role="status">
                  Searching customers…
                </p>
              )}
              {customerError && (
                <p className="text-sm text-destructive" role="alert">
                  Customer search failed. You can continue with a guest Order.
                </p>
              )}
              {customerResults.length > 0 && (
                <div className="grid divide-y rounded-lg border border-border">
                  {customerResults.map((customer) => (
                    <button
                      className="flex min-h-12 items-center justify-between gap-4 px-3 py-2 text-left text-sm hover:bg-muted"
                      key={customer.id}
                      onClick={() => chooseCustomer(customer)}
                      type="button"
                    >
                      <span className="font-medium">{customer.name}</span>
                      <span className="text-muted-foreground">
                        {customer.email}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {customerSearch.trim().length >= 2 &&
                !customerLoading &&
                !customerError &&
                customerResults.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    No existing account found. Continue as a guest Order.
                  </p>
                )}
            </div>
          )}
        </section>
      )}

      <section className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold">Delivery details</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Enter the recipient and the Bangladesh delivery destination.
          </p>
        </div>
        <OrderAddressFields
          errors={{
            recipientName: errors.address?.recipientName?.message,
            phone: errors.address?.phone?.message,
            divisionId: errors.address?.divisionId?.message,
            districtId: errors.address?.districtId?.message,
            doorstepDetails: errors.address?.doorstepDetails?.message,
          }}
          geography={geography}
          geographyError={geographyError}
          onChange={changeAddress}
          value={address}
        />
      </section>

      <section className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:p-6">
        <div>
          <h2 className="text-lg font-semibold">Order items</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Prices and delivery are confirmed by the server in the next step.
          </p>
        </div>
        <OrderItemsEditor onChange={changeItems} />
      </section>

      <section className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Confirm price and create</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Stock is reserved only when the confirmed COD Order is created.
            </p>
          </div>
          <Button
            disabled={
              busy ||
              !validInput ||
              !hasItems ||
              !itemsComplete ||
              geographyError ||
              !isValid
            }
            type="submit"
            variant="outline"
          >
            {busy ? "Please wait…" : "Preview current total"}
          </Button>
        </div>

        <label className="grid max-w-xs gap-2 text-sm font-medium">
          Discount (optional)
          <Input
            aria-invalid={Boolean(errors.manualDiscountBdt)}
            inputMode="numeric"
            {...register("manualDiscountBdt", {
              setValueAs: (value: unknown) => {
                const text = String(value).trim();
                if (text === "") return 0;
                return /^\d+$/.test(text) ? Number(text) : Number.NaN;
              },
            })}
          />
          {errors.manualDiscountBdt && (
            <span className="text-sm text-destructive" role="alert">
              {errors.manualDiscountBdt.message}
            </span>
          )}
        </label>

        <label className="flex w-fit items-center gap-3 text-sm font-medium">
          <Checkbox
            checked={freeDelivery}
            disabled={busy}
            onCheckedChange={(checked) =>
              setValue("freeDelivery", checked === true, { shouldDirty: true })
            }
          />
          Free delivery
        </label>

        <div className="max-w-md">
          {exchangeFrom ? (
            <OrderAmountField
              disabled={busy}
              label="Value of the returned item"
              maximumBdt={maximumPaidBdt}
              onChange={(amount) => changePaid({ ...advanceDraft, amount })}
              value={advanceDraft.amount}
            />
          ) : (
            <OrderPaymentFields
              amountLabel="Advance paid (optional)"
              disabled={busy}
              draft={advanceDraft}
              maximumBdt={maximumPaidBdt}
              onChange={changePaid}
            />
          )}
        </div>

        {preview && (
          <div className="grid gap-3 rounded-lg border border-border p-4">
            <h3 className="font-semibold">Current COD total</h3>
            <CustomerHistoryNote history={preview.customerHistory} />
            <div className="divide-y">
              {preview.lines
                .filter((line) => line.comboGroupId === null)
                .map((line, index) => (
                  <div
                    className="flex items-start justify-between gap-3 py-2 text-sm"
                    key={`${line.variantId}:${index}`}
                  >
                    <span>
                      {line.productName} · {line.color} · {line.sizeLabel} ×{" "}
                      {line.quantity}
                    </span>
                    <span className="shrink-0">
                      {formatBdtPrice({ amountBdt: line.grossAmountBdt })}
                    </span>
                  </div>
                ))}
              {preview.comboGroups.map((group) => (
                <div
                  className="flex items-start justify-between gap-3 py-2 text-sm"
                  key={group.groupId}
                >
                  <span>
                    {group.comboName} · Combo × {group.quantity}
                  </span>
                  <span className="shrink-0">
                    {formatBdtPrice({ amountBdt: group.grossAmountBdt })}
                  </span>
                </div>
              ))}
            </div>
            <dl className="grid gap-2 border-t border-border pt-3 text-sm">
              <PriceRow
                label="Merchandise"
                amountBdt={preview.merchandiseGrossBdt}
              />
              {preview.manualDiscountBdt > 0 && (
                <PriceRow
                  label="Discount"
                  amountBdt={preview.manualDiscountBdt}
                  negative
                />
              )}
              <PriceRow
                label="Delivery"
                amountBdt={preview.deliveryAmountBdt}
              />
              {paid && (
                <PriceRow
                  label={exchangeFrom ? "Exchange credit" : "Advance paid"}
                  amountBdt={paid.amountBdt}
                  negative
                />
              )}
              <PriceRow label="COD amount due" amountBdt={codDueBdt} strong />
            </dl>
            <label className="flex items-start gap-3 border-t border-border pt-3 text-sm">
              <Checkbox
                checked={agreed}
                disabled={busy}
                onCheckedChange={(checked) =>
                  setAgreedRequestKey(checked === true ? requestKey : "")
                }
              />
              <span>
                {codDueBdt === 0 ? (
                  "The customer agreed to this order and has nothing more to pay."
                ) : (
                  <>
                    The customer agreed to pay{" "}
                    {formatBdtPrice({ amountBdt: codDueBdt })} by cash on
                    delivery.
                  </>
                )}
              </span>
            </label>
            <Button
              disabled={busy || !agreed || !paidValid}
              onClick={() => void submitOrder()}
              type="button"
            >
              {busy ? "Creating Order…" : "Create confirmed COD Order"}
            </Button>
          </div>
        )}

        {!validInput && !geographyError && (
          <p className="text-sm text-muted-foreground">
            Complete recipient and delivery details to preview the total.
          </p>
        )}
        {!itemsComplete && (
          <p className="text-sm text-muted-foreground">
            Choose a size or color for every item.
          </p>
        )}
        {itemsComplete && !hasItems && (
          <p className="text-sm text-muted-foreground">
            Add at least one catalog item before previewing the total.
          </p>
        )}
        {errorMessage && (
          <p
            className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
            role="alert"
          >
            {errorMessage}
          </p>
        )}
      </section>
    </form>
  );
}

function PriceRow({
  label,
  amountBdt,
  negative = false,
  strong = false,
}: {
  label: string;
  amountBdt: number;
  negative?: boolean;
  strong?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-3 ${strong ? "text-base font-semibold" : "text-muted-foreground"}`}
    >
      <dt>{label}</dt>
      <dd>
        {negative ? "−" : ""}
        {formatBdtPrice({ amountBdt })}
      </dd>
    </div>
  );
}
