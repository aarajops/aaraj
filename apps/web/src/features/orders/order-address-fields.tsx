"use client";

import { useEffect, useId, useState } from "react";
import {
  BANGLADESH_GEOGRAPHY_VERSION,
  CheckoutAddressInputSchema,
  type BangladeshGeography,
  type CheckoutAddressInput,
  type OrderAddress,
} from "@aaraj/contracts";
import { z } from "zod";
import { SearchableSelect } from "@/components/searchable-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fetchBangladeshGeography } from "@/features/cart/quote-client";

export const orderAddressDraftSchema = z.object({
  recipientName: CheckoutAddressInputSchema.shape.recipientName,
  phone: CheckoutAddressInputSchema.shape.phone,
  divisionId: z.string().min(1, "Choose a division.").pipe(z.uuid()),
  districtId: z.string().min(1, "Choose a district.").pipe(z.uuid()),
  upazilaId: z.union([z.literal(""), z.uuid()]),
  doorstepDetails: CheckoutAddressInputSchema.shape.doorstepDetails,
});

export type OrderAddressDraft = z.infer<typeof orderAddressDraftSchema>;

export function toOrderAddressDraft(address: OrderAddress): OrderAddressDraft {
  return {
    recipientName: address.recipientName,
    phone: address.phone.replace(/^\+88/, ""),
    divisionId: address.divisionId,
    districtId: address.districtId,
    upazilaId: address.upazilaId ?? "",
    doorstepDetails: [address.house, address.street, address.doorstepDetails]
      .filter(Boolean)
      .join(", "),
  };
}

export function toCheckoutAddressInput(
  draft: OrderAddressDraft,
  geography: BangladeshGeography,
): CheckoutAddressInput {
  return {
    recipientName: draft.recipientName,
    phone: draft.phone,
    geographyVersion: geography.datasetVersion || BANGLADESH_GEOGRAPHY_VERSION,
    divisionId: draft.divisionId,
    districtId: draft.districtId,
    ...(draft.upazilaId ? { upazilaId: draft.upazilaId } : {}),
    doorstepDetails: draft.doorstepDetails,
  };
}

export function useBangladeshGeography() {
  const [geography, setGeography] = useState<BangladeshGeography | null>(null);
  const [geographyError, setGeographyError] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchBangladeshGeography()
      .then((value) => {
        if (active) setGeography(value);
      })
      .catch(() => {
        if (active) setGeographyError(true);
      });
    return () => {
      active = false;
    };
  }, []);

  return { geography, geographyError };
}

export function OrderAddressFields({
  errors = {},
  geography,
  geographyError,
  onChange,
  value,
}: {
  errors?: Partial<Record<keyof OrderAddressDraft, string>>;
  geography: BangladeshGeography | null;
  geographyError: boolean;
  onChange: (changes: Partial<OrderAddressDraft>) => void;
  value: OrderAddressDraft;
}) {
  const id = useId();
  const locationOptions = (
    level: "division" | "district" | "upazila",
    parentId?: string,
  ) =>
    (geography?.locations ?? [])
      .filter(
        (location) =>
          location.level === level &&
          (parentId === undefined || location.parentId === parentId),
      )
      .map((location) => ({ value: location.id, label: location.name }));
  const upazilaOptions = locationOptions("upazila", value.districtId);

  function errorProps(field: keyof OrderAddressDraft) {
    return {
      "aria-invalid": Boolean(errors[field]),
      "aria-describedby": errors[field] ? `${id}-${field}-error` : undefined,
      id: `${id}-${field}`,
    };
  }

  function renderError(field: keyof OrderAddressDraft) {
    return (
      errors[field] && (
        <p
          className="text-sm text-destructive"
          id={`${id}-${field}-error`}
          role="alert"
        >
          {errors[field]}
        </p>
      )
    );
  }

  return (
    <div className="@container grid gap-4">
      <div className="grid gap-4 @md:grid-cols-2">
        <div className="grid gap-2 text-sm font-medium">
          <label htmlFor={`${id}-recipientName`}>Recipient name</label>
          <Input
            {...errorProps("recipientName")}
            autoComplete="off"
            maxLength={120}
            onChange={(event) =>
              onChange({ recipientName: event.target.value })
            }
            value={value.recipientName}
          />
          {renderError("recipientName")}
        </div>
        <div className="grid gap-2 text-sm font-medium">
          <label htmlFor={`${id}-phone`}>Bangladesh mobile number</label>
          <Input
            {...errorProps("phone")}
            autoComplete="off"
            maxLength={32}
            onChange={(event) => onChange({ phone: event.target.value })}
            placeholder="01XXXXXXXXX"
            type="tel"
            value={value.phone}
          />
          {renderError("phone")}
        </div>
        <div className="grid gap-2 text-sm font-medium">
          <label htmlFor={`${id}-divisionId`}>Division</label>
          <SearchableSelect
            {...errorProps("divisionId")}
            disabled={!geography}
            onValueChange={(divisionId) =>
              onChange({
                divisionId: divisionId ?? "",
                districtId: "",
                upazilaId: "",
              })
            }
            options={locationOptions("division")}
            placeholder="Choose division"
            searchPlaceholder="Search divisions..."
            value={value.divisionId || null}
          />
          {renderError("divisionId")}
        </div>
        <div className="grid gap-2 text-sm font-medium">
          <label htmlFor={`${id}-districtId`}>District</label>
          <SearchableSelect
            {...errorProps("districtId")}
            disabled={!geography || !value.divisionId}
            onValueChange={(districtId) =>
              onChange({ districtId: districtId ?? "", upazilaId: "" })
            }
            options={locationOptions("district", value.divisionId)}
            placeholder="Choose district"
            searchPlaceholder="Search districts..."
            value={value.districtId || null}
          />
          {renderError("districtId")}
        </div>
        <div className="grid gap-2 text-sm font-medium">
          <label htmlFor={`${id}-upazilaId`}>Upazila (optional)</label>
          <SearchableSelect
            disabled={!value.districtId || upazilaOptions.length === 0}
            id={`${id}-upazilaId`}
            noneLabel="No upazila"
            onValueChange={(upazilaId) =>
              onChange({ upazilaId: upazilaId ?? "" })
            }
            options={upazilaOptions}
            placeholder="Choose upazila"
            searchPlaceholder="Search upazilas..."
            value={value.upazilaId || null}
          />
        </div>
        <div className="grid gap-2 text-sm font-medium @md:col-span-2">
          <label htmlFor={`${id}-doorstepDetails`}>
            Street address and delivery instructions
          </label>
          <Textarea
            {...errorProps("doorstepDetails")}
            autoComplete="off"
            maxLength={400}
            onChange={(event) =>
              onChange({ doorstepDetails: event.target.value })
            }
            placeholder="House, road, area, landmark"
            value={value.doorstepDetails}
          />
          {renderError("doorstepDetails")}
        </div>
      </div>
      {geographyError && (
        <p className="text-sm text-destructive" role="alert">
          Delivery areas could not be loaded. Refresh this page and try again.
        </p>
      )}
    </div>
  );
}
