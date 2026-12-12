-- Run once in the Supabase SQL Editor, after schema.sql.
-- New Supabase projects do not give the API roles access to new tables.
-- This gives data access to service_role only. The anon and authenticated
-- roles stay locked out on purpose (n8n uses the service_role/secret key).

grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
