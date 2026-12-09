-- ============================================================
-- Migration: 20261209120000_harden_batch_images_storage_rls.sql
-- Purpose:
--   1. Revoke anonymous INSERT / DELETE / listing on storage.objects
--      for the `batch-images` bucket (closing unauthenticated wipe/upload).
--   2. Restrict uploads to active authenticated operational roles, enforce
--      the 10 MB size cap, and block `image/svg+xml` (stored XSS vector).
--   3. Restrict deletions to active `admin`, `inward_manager`, or `stock_manager`.
-- ============================================================

DROP POLICY IF EXISTS "batch_images_public_read" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_anon_insert" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_anon_delete" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_read" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_insert" ON storage.objects;
DROP POLICY IF EXISTS "batch_images_authenticated_delete" ON storage.objects;

CREATE POLICY "batch_images_authenticated_read"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'batch-images');

CREATE POLICY "batch_images_authenticated_insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'batch-images'
    AND COALESCE(public.get_my_user_role() IN (
      'admin',
      'inward_manager',
      'stock_manager',
      'vendor_manager',
      'coloring_operator',
      'printing_operator',
      'filling_operator',
      'packaging_operator'
    ), false)
    AND COALESCE((metadata->>'size')::bigint, 0) <= 10485760
    AND lower(COALESCE((metadata->>'mimetype'), '')) LIKE 'image/%'
    AND lower(COALESCE((metadata->>'mimetype'), '')) <> 'image/svg+xml'
  );

CREATE POLICY "batch_images_authenticated_delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'batch-images'
    AND COALESCE(public.get_my_user_role() IN ('admin', 'inward_manager', 'stock_manager'), false)
  );
