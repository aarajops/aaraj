"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import useSWRImmutable from "swr/immutable";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  type AuthoritativeQuote,
  type QuoteDestinationRef,
  type QuoteLookup,
} from "@aaraj/contracts";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DeliveryLocationLoadingSkeleton } from "./cart-page-skeleton";
import { formatBdtPrice } from "@/lib/currency";
import { formatDateTime } from "@/lib/date-time";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  fetchBangladeshGeography,
  fetchCurrentQuote,
  lookupQuote,
  QuoteRequestError,
  requestQuote,
} from "./quote-client";
import type { Cart } from "@aaraj/contracts";

type LookupState = QuoteLookup["status"] | "unchecked";

const quoteLocationFormSchema = z.object({
  // Filled from the chosen district; shoppers never pick a division.
  divisionId: z.string().min(1, "Choose a district."),
  districtId: z.string().min(1, "Choose a district."),
  upazilaId: z.string(),
});

type QuoteLocationFormValues = z.infer<typeof quoteLocationFormSchema>;

export function CartQuote({
  cart,
  mode = "cart",
  initialQuoteId = null,
  onCurrentQuoteChange,
  onQuotePendingChange,
}: {
  cart: Cart;
  mode?: "cart" | "checkout";
  initialQuoteId?: string | null;
  onCurrentQuoteChange?: (quote: AuthoritativeQuote | null) => void;
  onQuotePendingChange?: (pending: boolean) => void;
}) {
  // The checkout URL is rewritten with each new quote id, so read it once.
  const [bootstrapQuoteId] = useState(initialQuoteId);
  const geographyQuery = useSWRImmutable(
    "bangladesh-geography",
    fetchBangladeshGeography,
  );
  const geography = geographyQuery.data ?? null;
  // A quote passed from the cart page restores its delivery location.
  const initialQuoteQuery = useSWRImmutable(
    bootstrapQuoteId ? ["current-quote", bootstrapQuoteId] : null,
    ([, id]: [string, string]) => fetchCurrentQuote(id),
    { shouldRetryOnError: false },
  );
  const initialQuote = initialQuoteQuery.data;
  const [requestedQuote, setRequestedQuote] =
    useState<AuthoritativeQuote | null>(null);
  const [requestError, setRequestError] = useState<unknown>(null);
  const {
    clearErrors,
    control,
    handleSubmit,
    setValue,
    formState: { errors: locationErrors, isSubmitting },
  } = useForm<QuoteLocationFormValues>({
    resolver: zodResolver(quoteLocationFormSchema),
    defaultValues: { divisionId: "", districtId: "", upazilaId: "" },
    values: initialQuote
      ? {
          divisionId: initialQuote.destination.divisionId,
          districtId: initialQuote.destination.districtId,
          upazilaId: initialQuote.destination.upazilaId ?? "",
        }
      : undefined,
  });
  const divisionId = useWatch({ control, name: "divisionId" });
  const districtId = useWatch({ control, name: "districtId" });
  const upazilaId = useWatch({ control, name: "upazilaId" });
  const destination: QuoteDestinationRef | null =
    geography && divisionId && districtId
      ? {
          geographyVersion: geography.datasetVersion,
          divisionId,
          districtId,
          ...(upazilaId ? { upazilaId } : {}),
        }
      : null;

  // Checkout quotes the chosen location automatically. Each cart revision and
  // location is its own key, so an answer for an older one is never shown.
  // The quote passed from the cart page is reused while it still matches.
  const automaticQuote = useSWRImmutable(
    mode === "checkout" && destination
      ? ["quote", cart.revision, destination]
      : null,
    ([, , input]: [string, number, QuoteDestinationRef]) => requestQuote(input),
    {
      fallbackData:
        initialQuote &&
        initialQuote.cartRevision === cart.revision &&
        sameDestination(initialQuote, destination)
          ? initialQuote
          : undefined,
      shouldRetryOnError: false,
    },
  );
  const quote =
    mode === "checkout" ? (automaticQuote.data ?? null) : requestedQuote;

  // A quote is current when it arrives. Re-check it when the shopper returns
  // to the tab (SWR revalidates on focus) and once it expires.
  const statusQuery = useSWR(
    quote ? ["quote-status", quote.id, quoteDestinationRef(quote)] : null,
    ([, id, ref]: [string, string, QuoteDestinationRef]) =>
      lookupQuote(id, ref),
    {
      revalidateOnMount: false,
      refreshInterval: (latest) =>
        !quote || (latest && latest.status !== "current")
          ? 0
          : Math.max(1_000, Date.parse(quote.expiresAt) - Date.now() + 1_000),
      onSuccess: (lookup) => {
        if (mode === "checkout" && lookup.status !== "current") {
          void automaticQuote.mutate();
        }
      },
    },
  );

  const quoteStatus: LookupState = !quote
    ? "unchecked"
    : quote.cartRevision !== cart.revision ||
        !sameDestination(quote, destination)
      ? "stale"
      : statusQuery.error
        ? "unchecked"
        : (statusQuery.data?.status ?? "current");
  const checking = statusQuery.isValidating;
  const quoteError = mode === "checkout" ? automaticQuote.error : requestError;
  const upazilaRequired =
    quoteError instanceof QuoteRequestError &&
    quoteError.errorCode === "DELIVERY_UPAZILA_REQUIRED";
  const failure =
    geographyQuery.error ??
    initialQuoteQuery.error ??
    (upazilaRequired ? null : quoteError) ??
    statusQuery.error;
  const error = failure
    ? failure instanceof Error
      ? failure.message
      : "Delivery could not be calculated. Try again."
    : null;
  const quotePending =
    initialQuoteQuery.isLoading ||
    automaticQuote.isValidating ||
    isSubmitting ||
    (Boolean(quote) && checking);
  const currentQuote =
    quote && quoteStatus === "current" && !quotePending ? quote : null;
  useEffect(() => {
    if (mode === "checkout") onCurrentQuoteChange?.(currentQuote);
  }, [currentQuote, mode, onCurrentQuoteChange]);
  useEffect(() => {
    if (mode === "checkout") onQuotePendingChange?.(quotePending);
  }, [mode, onQuotePendingChange, quotePending]);

  const districts = useMemo(
    () =>
      (
        geography?.locations.filter(
          (location) => location.level === "district",
        ) ?? []
      ).sort((left, right) => left.name.localeCompare(right.name, "bn")),
    [geography],
  );
  const upazilas = useMemo(
    () =>
      geography?.locations.filter(
        (location) =>
          location.level === "upazila" && location.parentId === districtId,
      ) ?? [],
    [geography, districtId],
  );

  async function submitQuote() {
    if (mode === "checkout") {
      await automaticQuote.mutate();
      return;
    }
    if (!destination) return;
    setRequestError(null);
    try {
      setRequestedQuote(await requestQuote(destination));
    } catch (reason) {
      setRequestError(reason);
    }
  }

  function clearQuoteForNewLocation() {
    setRequestedQuote(null);
    setRequestError(null);
    clearErrors("upazilaId");
  }

  const hasUnavailableLines =
    cart.lines.some((line) => line.availability !== "available") ||
    cart.combos.some((combo) => combo.availability !== "available");

  const deliveryLocation = (
    <section
      aria-label={
        mode === "checkout" ? "Delivery location" : "Delivery and quote"
      }
      className={
        mode === "checkout"
          ? "min-w-0 space-y-4"
          : "mt-8 rounded-2xl border border-border p-5 sm:p-7"
      }
      id="delivery-and-order-total"
    >
      {/* Checkout puts this inside its own "Delivery address" step. */}
      {mode === "cart" && (
        <h2 className="text-xl font-semibold">Delivery and order total</h2>
      )}
      {hasUnavailableLines && (
        <p className="mt-4 text-sm text-destructive" role="status">
          Remove unavailable or out-of-stock items from your cart before
          continuing.
        </p>
      )}
      {error && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm">
          <p className="text-destructive" role="alert">
            {error}
          </p>
          {mode === "checkout" && divisionId && districtId && (
            <Button
              disabled={quotePending}
              onClick={() => void handleSubmit(submitQuote)()}
              size="sm"
              type="button"
              variant="outline"
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {geographyQuery.isLoading || initialQuoteQuery.isLoading ? (
        <DeliveryLocationLoadingSkeleton mode={mode} />
      ) : geography ? (
        <form
          className={`grid gap-4 sm:grid-cols-2 ${mode === "cart" ? "mt-5" : ""}`}
          noValidate
          onSubmit={handleSubmit(submitQuote)}
        >
          <Field>
            <FieldLabel id="quote-district-label" htmlFor="quote-district">
              District
            </FieldLabel>
            <Controller
              control={control}
              name="districtId"
              render={({ field }) => (
                <Select
                  items={[
                    { label: "Choose district", value: null },
                    ...districts.map((location) => ({
                      label: location.name,
                      value: location.id,
                    })),
                  ]}
                  value={field.value || null}
                  onValueChange={(value) => {
                    const nextDistrictId =
                      typeof value === "string" ? value : "";
                    const nextDivisionId =
                      districts.find(({ id }) => id === nextDistrictId)
                        ?.parentId ?? "";
                    field.onChange(nextDistrictId);
                    setValue("divisionId", nextDivisionId);
                    setValue("upazilaId", "");
                    clearQuoteForNewLocation();
                  }}
                >
                  <SelectTrigger
                    id="quote-district"
                    aria-labelledby="quote-district-label"
                    aria-invalid={Boolean(locationErrors.districtId)}
                    aria-describedby={
                      locationErrors.districtId
                        ? "quote-district-error"
                        : undefined
                    }
                    aria-required="true"
                    ref={field.ref}
                    onBlur={field.onBlur}
                  >
                    <SelectValue placeholder="Choose district" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={null}>Choose district</SelectItem>
                    {districts.map((location) => (
                      <SelectItem key={location.id} value={location.id}>
                        {location.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
            {locationErrors.districtId?.message && (
              <FieldError id="quote-district-error">
                {locationErrors.districtId.message}
              </FieldError>
            )}
          </Field>
          {districtId && upazilas.length > 0 && (
            <Field>
              <FieldLabel id="quote-upazila-label" htmlFor="quote-upazila">
                Upazila{upazilaRequired ? " *" : " (optional)"}
              </FieldLabel>
              <Controller
                control={control}
                name="upazilaId"
                render={({ field }) => (
                  <Select
                    items={[
                      { label: "Choose upazila", value: null },
                      ...upazilas.map((location) => ({
                        label: location.name,
                        value: location.id,
                      })),
                    ]}
                    value={field.value || null}
                    onValueChange={(value) => {
                      field.onChange(typeof value === "string" ? value : "");
                      clearQuoteForNewLocation();
                    }}
                  >
                    <SelectTrigger
                      id="quote-upazila"
                      aria-labelledby="quote-upazila-label"
                      aria-invalid={
                        Boolean(locationErrors.upazilaId) ||
                        (upazilaRequired && !upazilaId)
                      }
                      aria-describedby={
                        [
                          upazilaRequired ? "quote-upazila-description" : null,
                          locationErrors.upazilaId
                            ? "quote-upazila-error"
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                      aria-required={upazilaRequired}
                      ref={field.ref}
                      onBlur={field.onBlur}
                    >
                      <SelectValue placeholder="Choose upazila" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={null}>Choose upazila</SelectItem>
                      {upazilas.map((location) => (
                        <SelectItem key={location.id} value={location.id}>
                          {location.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              {upazilaRequired && (
                <FieldDescription id="quote-upazila-description">
                  Choose an upazila to calculate delivery for this district.
                </FieldDescription>
              )}
              {locationErrors.upazilaId?.message && (
                <FieldError id="quote-upazila-error">
                  {locationErrors.upazilaId.message}
                </FieldError>
              )}
            </Field>
          )}
          {mode === "cart" && (
            <div className="sm:col-span-2">
              <Button
                disabled={isSubmitting || hasUnavailableLines}
                type="submit"
              >
                {isSubmitting
                  ? "Calculating…"
                  : quoteStatus === "stale" || quoteStatus === "expired"
                    ? "Request updated quote"
                    : "Get delivery quote"}
              </Button>
            </div>
          )}
        </form>
      ) : null}

      {quote && mode === "cart" && (
        <div
          aria-live="polite"
          className="mt-7 rounded-xl border border-border p-4"
        >
          {quoteStatus === "stale" ? (
            <p className="text-sm text-destructive" role="status">
              This quote is no longer current. Request an updated quote before
              continuing.
            </p>
          ) : quoteStatus === "expired" ? (
            <p className="text-sm text-destructive" role="status">
              This quote has expired. Request an updated quote before
              continuing.
            </p>
          ) : quoteStatus === "unchecked" ? (
            <p className="text-sm text-destructive" role="status">
              Quote status could not be verified. Request a new quote before
              continuing.
            </p>
          ) : checking ? (
            <p className="text-sm text-muted-foreground" role="status">
              Checking quote status…
            </p>
          ) : (
            <>
              <h3 className="font-semibold">Delivery quote</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {quote.destination.districtName}
                {quote.destination.upazilaName
                  ? ` · ${quote.destination.upazilaName}`
                  : ""}{" "}
                · valid until {formatDateTime(quote.expiresAt)}
              </p>
              <dl className="mt-4 grid gap-2 text-sm">
                <QuoteRow
                  label="Merchandise"
                  amount={quote.merchandiseGrossBdt}
                />
                <QuoteRow
                  label="Delivery"
                  amount={quote.delivery.grossAmountBdt}
                />
              </dl>
              <div className="mt-4 flex items-center justify-between border-t border-border pt-4 text-base font-semibold">
                <span>Total</span>
                <span>{formatBdtPrice({ amountBdt: quote.totalBdt })}</span>
              </div>
              <Link
                className={buttonVariants({
                  className: "mt-5",
                  size: "lg",
                })}
                href={`/checkout?quote=${encodeURIComponent(quote.id)}`}
              >
                Continue to checkout
              </Link>
            </>
          )}
        </div>
      )}
    </section>
  );

  return deliveryLocation;
}

function quoteDestinationRef(quote: AuthoritativeQuote): QuoteDestinationRef {
  const { geographyVersion, divisionId, districtId, upazilaId } =
    quote.destination;
  return {
    geographyVersion,
    divisionId,
    districtId,
    ...(upazilaId ? { upazilaId } : {}),
  };
}

function sameDestination(
  quote: AuthoritativeQuote,
  destination: QuoteDestinationRef | null,
): boolean {
  return (
    destination !== null &&
    quote.destination.geographyVersion === destination.geographyVersion &&
    quote.destination.divisionId === destination.divisionId &&
    quote.destination.districtId === destination.districtId &&
    (quote.destination.upazilaId ?? undefined) === destination.upazilaId
  );
}

function QuoteRow({ label, amount }: { label: string; amount: number }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{formatBdtPrice({ amountBdt: amount })}</dd>
    </div>
  );
}
