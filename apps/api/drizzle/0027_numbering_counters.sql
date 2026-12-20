CREATE TABLE "numbering_counters" (
	"tenant_id" uuid NOT NULL,
	"office_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"period_key" text NOT NULL,
	"last_number" bigint NOT NULL,
	CONSTRAINT "numbering_counters_pk" PRIMARY KEY("office_id","scope","period_key")
);
--> statement-breakpoint
ALTER TABLE "numbering_counters" ADD CONSTRAINT "numbering_counters_tenant_office_fk" FOREIGN KEY ("tenant_id","office_id") REFERENCES "public"."offices"("tenant_id","id") ON DELETE cascade ON UPDATE no action;