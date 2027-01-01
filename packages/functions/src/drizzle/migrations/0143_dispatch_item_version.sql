-- Which version of the child-raising answers or of a signed form went to the
-- pension office (launch task 89). Empty for everything recorded before and
-- for all other documents. Safe to run twice.
ALTER TABLE "claims"."document_dispatch_items" ADD COLUMN IF NOT EXISTS "version" integer;
