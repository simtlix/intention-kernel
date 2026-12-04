CREATE TABLE IF NOT EXISTS ik_checkpoints (
  thread_id text PRIMARY KEY,
  revision integer NOT NULL CHECK (revision >= 1),
  agent_fingerprint text NOT NULL,
  checkpoint jsonb NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ik_turn_results (
  thread_id text NOT NULL,
  turn_id text NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  checkpoint jsonb NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
  committed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, turn_id)
);

CREATE TABLE IF NOT EXISTS ik_effects (
  thread_id text NOT NULL,
  idempotency_key text NOT NULL,
  capability_id text NOT NULL,
  turn_id text NOT NULL,
  step_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('prepared', 'completed', 'failed', 'uncertain')),
  value jsonb,
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS ik_events (
  thread_id text NOT NULL,
  turn_id text NOT NULL,
  sequence integer NOT NULL CHECK (sequence >= 1),
  event jsonb NOT NULL CHECK (jsonb_typeof(event) = 'object'),
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (thread_id, turn_id, sequence)
);

CREATE TABLE IF NOT EXISTS showcase_sessions (
  id uuid PRIMARY KEY,
  domain text NOT NULL CHECK (domain IN ('commerce', 'travel', 'support')),
  thread_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
