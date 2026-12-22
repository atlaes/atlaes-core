-- Sign-in links work once (tester run 21 Dec 2026, 3.4): the server keeps
-- the id of each link token it has accepted until the token expires.
CREATE TABLE IF NOT EXISTS "shared"."used_link_tokens" (
	"jti" varchar(64) PRIMARY KEY NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
