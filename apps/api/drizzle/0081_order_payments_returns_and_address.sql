CREATE TABLE "orders"."order_payment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_bdt" bigint NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_payment_kind_check" CHECK ("orders"."order_payment"."kind" in ('advance', 'refund', 'return_refund')),
	CONSTRAINT "order_payment_amount_check" CHECK ("orders"."order_payment"."amount_bdt" between 1 and 9007199254740991),
	CONSTRAINT "order_payment_method_check" CHECK ("orders"."order_payment"."method" in ('bkash', 'nagad', 'rocket', 'bank', 'cash', 'other', 'exchange')),
	CONSTRAINT "order_payment_reference_check" CHECK ("orders"."order_payment"."reference" is null or ("orders"."order_payment"."reference" = btrim("orders"."order_payment"."reference") and length("orders"."order_payment"."reference") between 1 and 64))
);
--> statement-breakpoint
CREATE TABLE "orders"."order_restock" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_restock_quantity_check" CHECK ("orders"."order_restock"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "orders"."order_header" DROP CONSTRAINT "order_amount_check";--> statement-breakpoint
ALTER TABLE "orders"."order_header" ADD COLUMN "advance_paid_bdt" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders"."order_payment" ADD CONSTRAINT "order_payment_order_id_order_header_id_fk" FOREIGN KEY ("order_id") REFERENCES "orders"."order_header"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders"."order_payment" ADD CONSTRAINT "order_payment_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "identity"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders"."order_restock" ADD CONSTRAINT "order_restock_order_id_order_header_id_fk" FOREIGN KEY ("order_id") REFERENCES "orders"."order_header"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders"."order_restock" ADD CONSTRAINT "order_restock_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "identity"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_payment_order_idx" ON "orders"."order_payment" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "order_payment_transaction_uidx" ON "orders"."order_payment" USING btree ("method",upper("reference")) WHERE "orders"."order_payment"."kind" = 'advance' and "orders"."order_payment"."method" <> 'exchange' and length("orders"."order_payment"."reference") >= 8;--> statement-breakpoint
CREATE INDEX "order_restock_order_idx" ON "orders"."order_restock" USING btree ("order_id","variant_id");--> statement-breakpoint
ALTER TABLE "orders"."order_header" ADD CONSTRAINT "order_advance_paid_check" CHECK ("orders"."order_header"."advance_paid_bdt" between 0 and 9007199254740991);--> statement-breakpoint
ALTER TABLE "orders"."order_header" ADD CONSTRAINT "order_amount_check" CHECK ("orders"."order_header"."merchandise_gross_bdt" between 0 and 9007199254740991 and "orders"."order_header"."manual_discount_bdt" between 0 and "orders"."order_header"."merchandise_gross_bdt" and "orders"."order_header"."delivery_amount_bdt" between 0 and 9007199254740991 and "orders"."order_header"."total_bdt" between 1 and 9007199254740991 and "orders"."order_header"."cod_amount_due_bdt" between 0 and 9007199254740991 and "orders"."order_header"."total_bdt" = "orders"."order_header"."merchandise_gross_bdt" + "orders"."order_header"."delivery_amount_bdt" - "orders"."order_header"."manual_discount_bdt");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "orders"."protect_order_header_initial_cod"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."advance_paid_bdt" <> 0
     OR NEW."cod_amount_due_bdt" IS DISTINCT FROM NEW."total_bdt" THEN
    RAISE EXCEPTION 'A new Order COD amount must match its saved total';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  function_definition text;
  cod_marker text := $marker$  IF NEW."cod_amount_due_bdt" IS DISTINCT FROM OLD."cod_amount_due_bdt"
     AND (to_jsonb(NEW) - ARRAY['cod_amount_due_bdt', 'updated_at'])$marker$;
  outcome_marker text := $marker$       OR NEW."cod_amount_due_bdt"::numeric IS DISTINCT FROM expected_cod_amount_bdt$marker$;
  total_marker text := $marker$       OR NEW."cod_amount_due_bdt" IS DISTINCT FROM NEW."total_bdt" THEN$marker$;
  advance_change text := $advance$  IF NEW."advance_paid_bdt" IS DISTINCT FROM OLD."advance_paid_bdt" THEN
    transition_fields := ARRAY['advance_paid_bdt', 'cod_amount_due_bdt', 'updated_at'];
    IF (to_jsonb(NEW) - transition_fields)
       IS DISTINCT FROM (to_jsonb(OLD) - transition_fields) THEN
      RAISE EXCEPTION 'An advance payment cannot change other Order details';
    END IF;
    IF NEW."advance_paid_bdt"::numeric IS DISTINCT FROM (
      SELECT COALESCE(SUM(
        CASE payment."kind" WHEN 'advance' THEN payment."amount_bdt" WHEN 'refund' THEN -payment."amount_bdt" ELSE 0 END
      ), 0)
      FROM "orders"."order_payment" AS payment
      WHERE payment."order_id" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'The Order advance must match its recorded payments';
    END IF;
    IF OLD."fulfillment_status" IN ('not_started', 'awaiting_dispatch', 'cancelled') THEN
      IF EXISTS (
        SELECT 1 FROM "orders"."pathao_booking_claim" AS claim
        WHERE claim."order_id" = OLD."id"
      ) THEN
        RAISE EXCEPTION 'A Pathao booking claim must be resolved before changing the advance';
      END IF;
      IF NEW."cod_amount_due_bdt" IS DISTINCT FROM GREATEST(NEW."total_bdt" - NEW."advance_paid_bdt", 0) THEN
        RAISE EXCEPTION 'The COD amount must be the Order total less its advance';
      END IF;
    ELSIF NEW."advance_paid_bdt" > OLD."advance_paid_bdt"
       OR NEW."cod_amount_due_bdt" IS DISTINCT FROM OLD."cod_amount_due_bdt" THEN
      RAISE EXCEPTION 'After dispatch an advance can only be refunded';
    END IF;
    RETURN NEW;
  END IF;

$advance$;
BEGIN
  SELECT pg_get_functiondef('orders.protect_order_header_update()'::regprocedure)
    INTO function_definition;

  IF position(cod_marker IN function_definition) = 0
     OR position(outcome_marker IN function_definition) = 0
     OR position(total_marker IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected COD definition';
  END IF;

  function_definition := replace(function_definition, cod_marker, advance_change || cod_marker);
  function_definition := replace(
    function_definition,
    outcome_marker,
    $new$       OR NEW."cod_amount_due_bdt"::numeric IS DISTINCT FROM GREATEST(expected_cod_amount_bdt - NEW."advance_paid_bdt"::numeric, 0)$new$
  );
  function_definition := replace(
    function_definition,
    total_marker,
    $new$       OR NEW."cod_amount_due_bdt" IS DISTINCT FROM GREATEST(NEW."total_bdt" - NEW."advance_paid_bdt", 0) THEN$new$
  );
  EXECUTE function_definition;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "orders"."protect_order_address_search_tokens"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."address_search_tokens" IS DISTINCT FROM OLD."address_search_tokens"
     AND NEW."address_snapshot" IS NOT DISTINCT FROM OLD."address_snapshot" THEN
    RAISE EXCEPTION 'Order address search tokens can only change with the address' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  function_definition text;
  snapshot_marker text := $marker$  IF ROW(
    NEW."id", NEW."reference", NEW."customer_id", NEW."guest_cart_hash",$marker$;
  delivery_change text := $delivery$  IF NEW."address_snapshot" IS DISTINCT FROM OLD."address_snapshot"
     OR NEW."delivery_snapshot" IS DISTINCT FROM OLD."delivery_snapshot" THEN
    transition_fields := ARRAY[
      'address_snapshot', 'address_search_tokens', 'delivery_snapshot', 'delivery_amount_bdt',
      'total_bdt', 'cod_amount_due_bdt', 'updated_at'
    ];
    IF (to_jsonb(NEW) - transition_fields)
       IS DISTINCT FROM (to_jsonb(OLD) - transition_fields) THEN
      RAISE EXCEPTION 'A delivery change cannot change other Order details';
    END IF;
    IF OLD."status" = 'cancelled'
       OR OLD."fulfillment_status" NOT IN ('not_started', 'awaiting_dispatch') THEN
      RAISE EXCEPTION 'Order delivery details can only change before courier pickup';
    END IF;
    IF EXISTS (
      SELECT 1 FROM "orders"."pathao_booking_claim" AS claim
      WHERE claim."order_id" = OLD."id"
    ) THEN
      RAISE EXCEPTION 'A Pathao booking claim must be resolved before changing delivery details';
    END IF;
    IF (NEW."delivery_snapshot" IS NOT DISTINCT FROM OLD."delivery_snapshot"
        AND NEW."delivery_amount_bdt" IS DISTINCT FROM OLD."delivery_amount_bdt")
       OR NEW."total_bdt"::numeric IS DISTINCT FROM NEW."merchandise_gross_bdt"::numeric + NEW."delivery_amount_bdt"::numeric - NEW."manual_discount_bdt"::numeric
       OR NEW."cod_amount_due_bdt" IS DISTINCT FROM GREATEST(NEW."total_bdt" - NEW."advance_paid_bdt", 0) THEN
      RAISE EXCEPTION 'Order amounts must match the saved delivery charge';
    END IF;
    RETURN NEW;
  END IF;

$delivery$;
BEGIN
  SELECT pg_get_functiondef('orders.protect_order_header_update()'::regprocedure)
    INTO function_definition;
  IF position(snapshot_marker IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected snapshot definition';
  END IF;
  EXECUTE replace(function_definition, snapshot_marker, delivery_change || snapshot_marker);
END
$$;
