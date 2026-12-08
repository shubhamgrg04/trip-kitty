-- Optional UPI ID on each account, so people on the same trips can pay them back
-- from a UPI app. Lower-case; null when not added.
ALTER TABLE users ADD COLUMN upi_id TEXT;
