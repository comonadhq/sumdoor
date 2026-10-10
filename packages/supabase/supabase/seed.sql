-- Local seed. The two runtime roles get their local passwords here and never in a migration
-- (B02 contract; docs/DEPLOYMENT.md §5.5). Hosted passwords come from the migrate job (B04/S4).
alter role nech_api password 'nech_api';
alter role nech_jobs password 'nech_jobs';
