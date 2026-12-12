DO $$
DECLARE
  function_definition text;
  marker text := $marker$  IF OLD."status" = 'confirmed'
     AND OLD."fulfillment_status" IN ('dispatched', 'partially_delivered', 'delivery_failed')$marker$;
  undo_handoff text := $transition$  IF OLD."status" = 'confirmed'
     AND OLD."fulfillment_status" = 'dispatched'
     AND NEW."fulfillment_status" = 'awaiting_dispatch' THEN
    transition_fields := ARRAY[
      'fulfillment_status', 'dispatch_command_id', 'dispatch_request_fingerprint',
      'delivery_provider', 'delivery_operator', 'handoff_reference',
      'dispatched_by', 'dispatched_at', 'updated_at'
    ];
    IF OLD."delivery_provider" IS DISTINCT FROM 'pathao'
       OR OLD."collection_status" <> 'uncollected'
       OR NEW."dispatch_command_id" IS NOT NULL
       OR NEW."dispatched_at" IS NOT NULL
       OR (to_jsonb(NEW) - transition_fields)
          IS DISTINCT FROM (to_jsonb(OLD) - transition_fields) THEN
      RAISE EXCEPTION 'Only an uncollected Pathao handoff can be undone';
    END IF;
    SELECT "status" INTO reservation_status
    FROM "inventory"."stock_reservation"
    WHERE "id" = OLD."reservation_id"
    FOR UPDATE;
    IF reservation_status IS DISTINCT FROM 'held' THEN
      RAISE EXCEPTION 'The Order stock must be held again before its handoff is undone';
    END IF;
    RETURN NEW;
  END IF;

$transition$;
BEGIN
  SELECT pg_get_functiondef('orders.protect_order_header_update()'::regprocedure)
    INTO function_definition;

  IF position(marker IN function_definition) = 0 THEN
    RAISE EXCEPTION 'Order update guard does not match the expected delivery outcome transition';
  END IF;

  EXECUTE replace(function_definition, marker, undo_handoff || marker);
END
$$;
