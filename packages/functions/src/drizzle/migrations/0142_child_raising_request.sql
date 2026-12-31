-- A request in the client's account can be the child-raising questionnaire
-- (launch task 89): accepts 'children'. The full list of every launch lane:
-- 'questions' comes from the clarification requests (0138). It is written
-- out here, so the result is the same with and without that migration, and
-- when this one runs twice. A later migration has to write all six.
ALTER TABLE "claims"."client_requests" DROP CONSTRAINT IF EXISTS "client_requests_accepts_check";
--> statement-breakpoint
ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_accepts_check" CHECK ("accepts" IN ('files', 'text', 'both', 'signature', 'questions', 'children'));
