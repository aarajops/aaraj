-- Align Combo COD reconciliation with the API:
-- 1. Regular items count their recorded accepted quantity for every outcome,
--    falling back to the full quantity only for a delivered or partially
--    delivered Order, rather than their full ordered amount.
-- 2. A Combo whose received items are not yet recorded keeps its saved amount,
--    except after a failed delivery, so a partial delivery of regular items
--    can be saved before the Combo is reconciled.
-- 3. Combo Orders can carry a manual discount. After a partial delivery the
--    discount is scaled to the accepted merchandise, rounded half up, as
--    regular Orders do. A zero discount keeps the previous result.
DO $$
DECLARE
  function_definition text;
BEGIN
  SELECT pg_get_functiondef('orders.protect_order_header_update()'::regprocedure)
  INTO function_definition;

  IF position(
    $old$      ELSE accepted_merchandise_bdt + NEW."delivery_amount_bdt"::numeric
        - NEW."manual_discount_bdt"::numeric$old$
    IN function_definition
  ) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected combo COD discount definition';
  END IF;
  IF position($old$      CASE
        WHEN NEW."fulfillment_status" IN ('partially_delivered', 'delivered')
          THEN COALESCE((
            SELECT SUM(line."gross_amount_bdt")::numeric
            FROM "orders"."order_line" AS line
            WHERE line."order_id" = NEW."id"
              AND line."combo_group_id" IS NULL
          ), 0)
        ELSE 0
      END$old$ IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected combo COD item definition';
  END IF;

  IF position(
    $old$            WHEN combo."delivery_outcome" IN ('incomplete', 'declined')$old$
    IN function_definition
  ) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected combo COD outcome definition';
  END IF;

  function_definition := replace(
    function_definition,
    $old$            WHEN combo."delivery_outcome" IN ('incomplete', 'declined')$old$,
    $new$            WHEN combo."delivery_outcome" = 'pending'
              AND NEW."fulfillment_status" <> 'delivery_failed'
              THEN combo."gross_amount_bdt"::numeric
            WHEN combo."delivery_outcome" IN ('incomplete', 'declined')$new$
  );

  function_definition := replace(
    function_definition,
    $old$      CASE
        WHEN NEW."fulfillment_status" IN ('partially_delivered', 'delivered')
          THEN COALESCE((
            SELECT SUM(line."gross_amount_bdt")::numeric
            FROM "orders"."order_line" AS line
            WHERE line."order_id" = NEW."id"
              AND line."combo_group_id" IS NULL
          ), 0)
        ELSE 0
      END$old$,
    $new$      COALESCE((
        SELECT SUM(
          COALESCE(
            line."accepted_quantity",
            CASE
              WHEN NEW."fulfillment_status" IN ('partially_delivered', 'delivered')
                THEN line."quantity"
              ELSE 0
            END
          )::numeric * line."unit_price_bdt"::numeric
        )
        FROM "orders"."order_line" AS line
        WHERE line."order_id" = NEW."id"
          AND line."combo_group_id" IS NULL
      ), 0)$new$
  );

  function_definition := replace(
    function_definition,
    $old$      ELSE accepted_merchandise_bdt + NEW."delivery_amount_bdt"::numeric
        - NEW."manual_discount_bdt"::numeric$old$,
    $new$      ELSE accepted_merchandise_bdt + NEW."delivery_amount_bdt"::numeric
        - CASE
            WHEN NEW."merchandise_gross_bdt" = 0 THEN 0
            ELSE floor(
              (NEW."manual_discount_bdt"::numeric
                * LEAST(accepted_merchandise_bdt, NEW."merchandise_gross_bdt"::numeric)
                + floor(NEW."merchandise_gross_bdt"::numeric / 2))
              / NEW."merchandise_gross_bdt"::numeric
            )
          END$new$
  );

  EXECUTE function_definition;
END
$$;
