ALTER TABLE "activity_locations" DROP CONSTRAINT "activity_locations_activity_id_activities_id_fk";
--> statement-breakpoint
ALTER TABLE "anomaly_events" DROP CONSTRAINT "anomaly_events_activity_id_activities_id_fk";
--> statement-breakpoint
ALTER TABLE "activities" DROP CONSTRAINT "activities_pkey";--> statement-breakpoint
ALTER TABLE "activities" ADD CONSTRAINT "activities_server_id_id_pk" PRIMARY KEY("server_id","id");--> statement-breakpoint
-- A location belongs to the server of the activity it points at. Adding a column
-- with a constant default doesn't rewrite the table, so start every row off with
-- the server that has most activities and update only the others: none at all on
-- an install with one server.
DO $$ BEGIN
  EXECUTE format(
    'ALTER TABLE "activity_locations" ADD COLUMN "server_id" integer NOT NULL DEFAULT %s',
    COALESCE((SELECT server_id FROM activities GROUP BY server_id ORDER BY count(*) DESC LIMIT 1), 0)
  );
END $$;
--> statement-breakpoint
ALTER TABLE "activity_locations" ALTER COLUMN "server_id" DROP DEFAULT;--> statement-breakpoint
UPDATE activity_locations l SET server_id = a.server_id
FROM activities a WHERE a.id = l.activity_id AND a.server_id <> l.server_id;
--> statement-breakpoint
-- An anomaly has its own server. Where another server has since taken over the
-- activity's id, the link leads to that server's activity: keep the anomaly, drop the link.
UPDATE anomaly_events e SET activity_id = NULL
WHERE e.activity_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM activities a WHERE a.server_id = e.server_id AND a.id = e.activity_id
);
--> statement-breakpoint
ALTER TABLE "activity_locations" ADD CONSTRAINT "activity_locations_activities_server_fk" FOREIGN KEY ("server_id","activity_id") REFERENCES "public"."activities"("server_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anomaly_events" ADD CONSTRAINT "anomaly_events_activities_server_fk" FOREIGN KEY ("server_id","activity_id") REFERENCES "public"."activities"("server_id","id") ON DELETE SET NULL ("activity_id") ON UPDATE no action;
--> statement-breakpoint
-- The new column has no statistics, and with few rows changed autovacuum wouldn't
-- gather any: joins on it would be planned badly for months.
ANALYZE "activity_locations";
