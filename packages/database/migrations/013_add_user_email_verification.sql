-- Up Migration

ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ DEFAULT NULL;

CREATE FUNCTION reset_user_email_verification() RETURNS trigger AS $$
BEGIN
    NEW.email_verified_at := NULL;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER users_reset_email_verification
BEFORE UPDATE OF email ON users
FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email)
EXECUTE FUNCTION reset_user_email_verification();

-- Down Migration

DROP TRIGGER users_reset_email_verification ON users;
DROP FUNCTION reset_user_email_verification();
ALTER TABLE users DROP COLUMN email_verified_at;
