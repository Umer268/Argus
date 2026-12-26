\getenv database POSTGRES_DB
\getenv migrator_password MIGRATION_DB_PASSWORD
\getenv app_password APP_DB_PASSWORD

CREATE ROLE argus_migrator LOGIN PASSWORD :'migrator_password';
CREATE ROLE argus_app LOGIN PASSWORD :'app_password';
REVOKE CONNECT, TEMPORARY ON DATABASE :"database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database" TO argus_migrator, argus_app;
GRANT USAGE, CREATE ON SCHEMA public TO argus_migrator;
GRANT USAGE ON SCHEMA public TO argus_app;
ALTER DEFAULT PRIVILEGES FOR ROLE argus_migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO argus_app;
ALTER DEFAULT PRIVILEGES FOR ROLE argus_migrator IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO argus_app;
