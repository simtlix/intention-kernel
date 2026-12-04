CREATE TABLE IF NOT EXISTS showcase_media_attachments (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES showcase_sessions(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 180),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS showcase_media_attachments_session_id
  ON showcase_media_attachments (session_id);
