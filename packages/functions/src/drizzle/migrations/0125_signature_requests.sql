-- A request in the client's account can ask for a signature (launch task
-- 58), next to files and a written answer. Only the check gets wider.
ALTER TABLE "claims"."client_requests" DROP CONSTRAINT IF EXISTS "client_requests_accepts_check";
--> statement-breakpoint
ALTER TABLE "claims"."client_requests" ADD CONSTRAINT "client_requests_accepts_check" CHECK ("accepts" IN ('files', 'text', 'both', 'signature'));
