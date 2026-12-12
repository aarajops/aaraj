DO $$
DECLARE
  function_definition text;
BEGIN
  SELECT pg_get_functiondef('orders.protect_order_line_update()'::regprocedure)
    INTO function_definition;

  IF position('NEW."quantity" <= OLD."quantity"' IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Order line guard does not match the expected quantity definition';
  END IF;

  function_definition := replace(
    function_definition,
    'NEW."quantity" <= OLD."quantity"',
    'NEW."quantity" = OLD."quantity"'
  );
  function_definition := replace(
    function_definition,
    'An Order item can only increase its quantity without changing its saved price or product details',
    'An Order item can only change its quantity without changing its saved price or product details'
  );
  function_definition := replace(
    function_definition,
    'Order quantities can only increase while pending or confirmed, before dispatch or collection',
    'Order quantities can only change while pending or confirmed, before dispatch or collection'
  );
  function_definition := replace(
    function_definition,
    'An Order quantity can only increase while its stock reservation is held',
    'An Order quantity can only change while its stock reservation is held'
  );

  EXECUTE function_definition;
END
$$;
