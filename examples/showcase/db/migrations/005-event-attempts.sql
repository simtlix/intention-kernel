-- Each execution starts its sequence at one, including retries of the same turn.
ALTER TABLE ik_events
  ADD COLUMN correlation_id text GENERATED ALWAYS AS (COALESCE(event->>'correlationId', '')) STORED,
  ADD COLUMN insertion_order bigint GENERATED ALWAYS AS IDENTITY,
  DROP CONSTRAINT ik_events_pkey,
  ADD PRIMARY KEY (thread_id, turn_id, correlation_id, sequence);
