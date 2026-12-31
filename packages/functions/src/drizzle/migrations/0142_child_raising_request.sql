-- A request in the client's account can be the child-raising questionnaire
-- (launch task 89). The check only gets wider: whatever it allows today,
-- also from another migration, stays allowed.
DO $$
DECLARE
  old_check text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO old_check
  FROM pg_constraint
  WHERE conname = 'client_requests_accepts_check'
    AND conrelid = '"claims"."client_requests"'::regclass;
  IF old_check IS NULL OR old_check LIKE '%''children''%' THEN
    RETURN;
  END IF;
  ALTER TABLE "claims"."client_requests" DROP CONSTRAINT "client_requests_accepts_check";
  EXECUTE format(
    'ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_accepts_check" CHECK ((%s) OR "accepts" = ''children'')',
    old_check
  );
END $$;
