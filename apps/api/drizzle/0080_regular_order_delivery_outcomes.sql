DO $$
DECLARE
  function_definition text;
  combo_only text := $old$
       OR NOT EXISTS (
         SELECT 1 FROM "orders"."combo_group" AS combo
         WHERE combo."order_id" = OLD."id"
       ) THEN
      RAISE EXCEPTION 'Combo COD can only be reconciled for an uncollected dispatched Order';$old$;
  any_order text := $new$ THEN
      RAISE EXCEPTION 'COD can only be reconciled for an uncollected dispatched Order';$new$;
BEGIN
  SELECT pg_get_functiondef('orders.protect_order_header_update()'::regprocedure)
    INTO function_definition;

  IF position(combo_only IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected COD reconciliation definition';
  END IF;

  EXECUTE replace(function_definition, combo_only, any_order);
END
$$;
