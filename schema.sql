CREATE TABLE IF NOT EXISTS parties (
    id              SERIAL PRIMARY KEY,
    title           TEXT        NOT NULL,
    date            DATE,
    time            TEXT,
    location        TEXT,
    url             TEXT        UNIQUE NOT NULL,
    host            TEXT,
    listed_date     TEXT,
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lat             NUMERIC(9,6),
    lng             NUMERIC(9,6)
);

CREATE INDEX IF NOT EXISTS idx_parties_first_seen ON parties (first_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_parties_date ON parties (date ASC NULLS LAST);

CREATE TABLE IF NOT EXISTS push_subscriptions (
    id          SERIAL PRIMARY KEY,
    endpoint    TEXT        UNIQUE NOT NULL,
    p256dh      TEXT        NOT NULL,
    auth        TEXT        NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
