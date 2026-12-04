ALTER TABLE ik_turn_results
  ADD COLUMN requested_strategy text NOT NULL DEFAULT 'traditional' CHECK (requested_strategy IN ('traditional', 'decision')),
  ADD COLUMN user_text text,
  ADD COLUMN attachments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachments) = 'array');
