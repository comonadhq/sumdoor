-- stack lane: c
-- Context: Enrichment · Block: B18/S5 · Band: 35–39 · Hand-written from schemas/38_space_merchant_overrides_logo_versions.sql

alter table public.space_merchant_overrides
  drop constraint space_merchant_overrides_path_check,
  add constraint space_merchant_overrides_path_check check (
    logo_path ~ ('^' || space_id::text || '/merchant-logos/' || merchant_id::text ||
      '(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})?\.webp$')
  );
