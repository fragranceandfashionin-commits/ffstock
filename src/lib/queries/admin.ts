import { invalidateCache } from '@/lib/cache';
import { supabase } from '@/lib/supabase';

export type ForceDeleteTable =
  | 'batch_allocations'
  | 'bom_categories'
  | 'clients'
  | 'dispatches'
  | 'finishing_receipts'
  | 'follow_up_stages'
  | 'inward_batches'
  | 'item_stock_receipts'
  | 'items'
  | 'material_allocations'
  | 'order_batch_details'
  | 'order_follow_up_steps'
  | 'production_orders'
  | 'stage_movements'
  | 'stages'
  | 'suppliers'
  | 'user_profiles';

export type ForceDeleteResult = {
  success: boolean;
  table: ForceDeleteTable;
  id: string;
  deleted: number;
  cascaded: Record<string, number>;
};

export async function forceDeleteRecord(
  tableName: ForceDeleteTable,
  id: string
): Promise<ForceDeleteResult> {
  const { data, error } = await supabase.rpc('admin_force_delete_record', {
    p_table_name: tableName,
    p_id: id,
  });
  if (error) throw error;
  invalidateCache();
  return data as ForceDeleteResult;
}

export function formatForceDeleteCascadeNote(result: ForceDeleteResult): string {
  const entries = Object.entries(result.cascaded ?? {}).filter(([, count]) => count > 0);
  if (entries.length === 0) return '';
  const summary = entries.map(([table, count]) => `${count} ${table.replace(/_/g, ' ')}`).join(', ');
  return ` (also removed ${summary})`;
}
