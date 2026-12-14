-- Optional start and end dates for a trip, as YYYY-MM-DD. Null when not set.
ALTER TABLE trips ADD COLUMN start_date TEXT;
ALTER TABLE trips ADD COLUMN end_date TEXT;
