-- A request in the client's account can be the questions of a
-- Kontenklaerung (launch task 88): accepts 'questions'. The full list of
-- every launch lane: 'children' comes from the child-raising questionnaire
-- (0142). It is written out here, so the result is the same with and
-- without that migration, and when this one runs twice or after it. A later
-- migration has to write all six.
ALTER TABLE "claims"."client_requests" DROP CONSTRAINT IF EXISTS "client_requests_accepts_check";
--> statement-breakpoint
ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_accepts_check" CHECK ("accepts" IN ('files', 'text', 'both', 'signature', 'questions', 'children'));
