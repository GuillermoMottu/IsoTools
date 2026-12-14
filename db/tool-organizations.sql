CREATE TABLE IF NOT EXISTS tool_organization_records (
    organization_id TEXT NOT NULL CHECK (organization_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    tool_name TEXT NOT NULL CHECK (tool_name IN ('cpa', 'tpp')),
    record_id TEXT NOT NULL,
    input JSONB NOT NULL,
    evaluation JSONB NOT NULL,
    event_seq BIGINT NOT NULL,
    PRIMARY KEY (organization_id, tool_name, record_id)
);
