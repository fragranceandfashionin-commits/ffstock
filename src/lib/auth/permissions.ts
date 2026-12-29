import type { UserRole, AuthAction } from '@/lib/supabase';
import type { View } from '@/lib/types';

export function isOperatorTransitionAllowed(
  role: UserRole,
  fromSeq: number,
  toSeq: number
): boolean {
  if (role === 'admin' || role === 'stock_manager') return true;

  switch (role) {
    case 'coloring_operator':
      // Raw(1)->Coloring(2), Coloring(2)->Printing(3), Coloring(2)->Filling(4), Coloring(2)->Scrap(8), Coloring(2)->Raw(1) [Reversal]
      return (fromSeq === 1 && toSeq === 2) || (fromSeq === 2 && [1, 3, 4, 8].includes(toSeq));

    case 'printing_operator':
      // Pull Raw(1)->Printing(3), Coloring(2)->Printing(3), Printing(3)->Filling(4), Printing(3)->Scrap(8), Printing(3)->Coloring(2), Printing(3)->Raw(1)
      return ([1, 2].includes(fromSeq) && toSeq === 3) || (fromSeq === 3 && [1, 2, 4, 8].includes(toSeq));

    case 'filling_operator':
      // Pull Raw(1)->Filling(4), Coloring(2)->Filling(4), Printing(3)->Filling(4), Filling(4)->Packaging(5), Filling(4)->Scrap(8), Filling(4)->Reversals(1,2,3)
      return ([1, 2, 3].includes(fromSeq) && toSeq === 4) || (fromSeq === 4 && [1, 2, 3, 5, 8].includes(toSeq));

    case 'packaging_operator':
      // Filling(4)->Packaging(5), Packaging(5)->Ready(6), Packaging(5)->Scrap(8), Packaging(5)->Filling(4) [Reversal]
      return (fromSeq === 4 && toSeq === 5) || (fromSeq === 5 && [4, 6, 8].includes(toSeq));

    default:
      return false;
  }
}

export function canAccessView(role: UserRole, view: View): boolean {
  if (role === 'admin' || role === 'viewer') return true;

  switch (role) {
    case 'inward_manager':
      return ['dashboard', 'items', 'suppliers'].includes(view);
    case 'coloring_operator':
    case 'printing_operator':
    case 'filling_operator':
    case 'packaging_operator':
      return ['dashboard', 'outward'].includes(view);
    case 'stock_manager':
      return ['dashboard', 'items', 'outward', 'orders', 'order-history'].includes(view);
    case 'dispatch_manager':
      return ['dashboard', 'outward', 'orders', 'order-history'].includes(view);
    case 'vendor_manager':
      return ['dashboard', 'orders', 'suppliers', 'clients', 'order-history'].includes(view);
    default:
      return false;
  }
}

export function canPerformAction(role: UserRole, action: AuthAction): boolean {
  if (role === 'admin') return true;
  if (role === 'viewer') return false;

  switch (action) {
    case 'inward':
      return ['admin', 'inward_manager'].includes(role);
    case 'stage_move':
      return ['admin', 'stock_manager', 'coloring_operator', 'printing_operator', 'filling_operator', 'packaging_operator'].includes(role);
    case 'dispatch':
      return ['admin', 'dispatch_manager'].includes(role);
    case 'manage_orders':
      return ['admin', 'vendor_manager'].includes(role);
    case 'manage_follow_ups':
      return ['admin', 'vendor_manager'].includes(role);
    case 'manage_items':
      return ['admin', 'stock_manager'].includes(role);
    case 'create_inline_sku':
      return ['admin', 'stock_manager', 'inward_manager', 'vendor_manager'].includes(role);
    case 'allocate_stock_bom':
      return ['admin', 'vendor_manager', 'stock_manager'].includes(role);
    case 'revert_bom_allocation':
      return ['admin', 'stock_manager', 'vendor_manager'].includes(role);
    case 'manage_suppliers':
      return ['admin', 'vendor_manager', 'inward_manager'].includes(role);
    case 'manage_clients':
      return ['admin', 'vendor_manager'].includes(role);
    case 'reverse_allocation':
      return ['admin', 'stock_manager'].includes(role);
    case 'send_order_coating':
      return ['admin', 'stock_manager', 'vendor_manager'].includes(role);
    case 'receive_order_coating':
      return ['admin', 'stock_manager', 'vendor_manager'].includes(role);
    case 'revert_finishing_event':
      return ['admin', 'stock_manager'].includes(role);
    default:
      return false;
  }
}

