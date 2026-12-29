export type Supplier = {
  id: string;
  name: string;
  contact: string | null;
  phone?: string | null;
  email?: string | null;
  contact_person?: string | null;
  categories_supplied?: string[] | null;
  specific_materials?: string | null;
  created_at: string;
};

export type ExtendedSupplier = Supplier;

export type Client = {
  id: string;
  name: string;
  company_name: string | null;
  email: string | null;
  phone: string | null;
  preferences: string | null;
  status: 'active' | 'inactive';
  created_at: string;
};

export type ProductionOrder = {
  id: string;
  order_no: string;
  client_id: string;
  product_name: string;
  variants: string[] | unknown[];
  total_qty: number;
  order_date?: string | null;
  due_date: string | null;
  status: 'planning' | 'in_progress' | 'completed' | 'cancelled';
  notes: string | null;
  completed_at: string | null;
  created_at: string;
};

export type BomCategory = {
  id: string;
  name: string;
  sort_order: number;
  created_at: string;
};

export type InwardBatchSummary = Pick<InwardBatch, 'id' | 'batch_no' | 'location'>;

export type PrintingVariantEntry = {
  variant_name: string;
  process: string;
  qty: number;
};

export type PrintingBottleEntry = {
  bottle_name: string;
  variants: PrintingVariantEntry[];
};

export type MaterialAllocation = {
  id: string;
  order_id: string;
  component_name: string;
  sort_order: number;
  source: 'vendor' | 'stock';
  description: string | null;
  printing_details?: PrintingBottleEntry[] | null;
  vendor_id: string | null;
  stock_item_id: string | null;
  timeline: string | null;
  status: 'pending' | 'received' | 'not_applicable';
  received_at: string | null;
  remarks: string | null;
  created_at: string;
  updated_at?: string;
  // Extended fields
  qty?: number;
  qty_received?: number | null;
  inward_batch_id?: string | null;
  receipt_id?: string | null;
  location?: string | null;
  inward_batch?: InwardBatchSummary | null;
  stock_item?: Item | null;
  vendor?: Supplier | null;
};

export type Item = {
  id: string;
  name: string;
  category?: string | null;
  unit?: string | null;
  description?: string | null;
  color?: string | null;
  created_at: string;
};

export type ProductionOrderWithRelations = ProductionOrder & {
  client: Client | null;
  material_allocations?: MaterialAllocation[];
};

export type MaterialAllocationWithVendorRelations = MaterialAllocation & {
  order?: (ProductionOrder & { client?: Client | null }) | null;
  client?: Client | null;
  vendor?: Supplier | null;
  stock_item?: Item | null;
  inward_batch?: InwardBatchSummary | null;
  receipt?: ItemStockReceipt | null;
};

export type Stage = {
  id: string;
  name: string;
  sequence_no: number;
  created_at: string;
};

export type InwardBatch = {
  id: string;
  batch_no: string;
  brand_name?: string | null;
  supplier_id: string;
  item_id: string;
  received_on: string;
  qty_received: number;
  location: string;
  image_url: string | null;
  color?: string | null;
  cap_item_id?: string | null;
  atomizer_item_id?: string | null;
  box_item_id?: string | null;
  cap_qty?: number | null;
  atomizer_qty?: number | null;
  box_qty?: number | null;
  created_at: string;
  // Extended fields
  order_id?: string | null;
  allocation_id?: string | null;
};

export type StageMovement = {
  id: string;
  batch_id: string;
  from_stage_id: string;
  to_stage_id: string;
  qty_moved: number;
  moved_on: string;
  variant_name?: string | null;
  cap_name?: string | null;
  atomizer_name?: string | null;
  box_name?: string | null;
  color?: string | null;
  printing_design?: string | null;
  cap_item_id?: string | null;
  atomizer_item_id?: string | null;
  box_item_id?: string | null;
  cap_qty_used?: number | null;
  atomizer_qty_used?: number | null;
  box_qty_used?: number | null;
  coloring_vendor_id?: string | null;
  coloring_vendor_name?: string | null;
  order_id?: string | null;
  allocation_id?: string | null;
  movement_source?: MovementSource;
  location: string | null;
  image_url: string | null;
  remarks: string | null;
  done_by: string | null;
  created_at: string;
};

export type MovementSource =
  | 'manual'
  | 'order_coating_send'
  | 'outward_coating_send'
  | 'order_coating_receive_print'
  | 'outward_coating_forward'
  | 'order_coating_scrap'
  | 'order_coating_reversal';

export type FinishingProcessType = 'coating' | 'printing';

export type FinishingEventType =
  | 'sent'
  | 'received_stored'
  | 'stored_forwarded'
  | 'received_forwarded'
  | 'scrapped'
  | 'reversed';

export type FinishingReceipt = {
  id: string;
  order_id: string;
  allocation_id: string;
  batch_id: string;
  stage_id: string;
  process_type: FinishingProcessType;
  event_type: FinishingEventType;
  qty: number;
  color: string | null;
  vendor_id: string | null;
  vendor_name: string | null;
  location: string | null;
  stage_movement_id: string | null;
  reversal_of_id: string | null;
  remarks: string | null;
  recorded_by: string | null;
  recorded_on: string;
  created_at: string;
};

export type StoredLocationEntry = {
  location: string;
  color: string | null;
  vendor_name: string | null;
  qty: number;
};

export type FinishingLotStatus = {
  order_id: string;
  allocation_id: string;
  batch_id: string;
  stage_id: string;
  process_type: FinishingProcessType;
  qty_sent: number;
  qty_received_stored_gross: number;
  qty_stored_forwarded: number;
  qty_received_stored: number;
  qty_received_forwarded: number;
  qty_scrapped: number;
  qty_at_vendor: number;
  vendor_id: string | null;
  vendor_name: string | null;
  color: string | null;
  stored_locations: StoredLocationEntry[];
  order_no: string;
  product_name: string;
  client_name: string | null;
  batch_no: string;
  item_name: string | null;
  last_event_on: string;
  last_event_at: string;
};

export type LinkedOrderSummary = {
  id: string;
  order_no: string;
  product_name: string;
  status?: ProductionOrder['status'];
  client?: Pick<Client, 'id' | 'name' | 'company_name'> | null;
};

export type Dispatch = {
  id: string;
  batch_id: string;
  qty: number;
  customer_name: string;
  invoice_no: string;
  dispatched_on: string;
  variant_name?: string | null;
  color?: string | null;
  printing_design?: string | null;
  cap_name?: string | null;
  atomizer_name?: string | null;
  box_name?: string | null;
  box_item_id?: string | null;
  product_specs?: string | null;
  created_at: string;
};

export type BatchWithRelations = InwardBatch & {
  supplier: Supplier | null;
  item: Item | null;
  cap_item?: Item | null;
  atomizer_item?: Item | null;
  box_item?: Item | null;
  order?: LinkedOrderSummary | null;
};

export type MovementWithRelations = StageMovement & {
  from_stage: Stage | null;
  to_stage: Stage | null;
  cap_item?: Item | null;
  atomizer_item?: Item | null;
  box_item?: Item | null;
  coloring_vendor?: Supplier | null;
  order?: LinkedOrderSummary | null;
};

export type ComponentOrderUsage = {
  dispatchId: string;
  invoiceNo: string;
  customerName: string;
  batchId: string;
  batchNo: string;
  itemName: string;
  dispatchedOn: string;
  qtyUsed: number;
};

export type ComponentBatchUsage = {
  batchId: string;
  batchNo: string;
  itemName: string;
  qtyUsed: number;
  latestStage?: string;
  movedOn?: string;
};

export type ItemStockReceipt = {
  id: string;
  item_id: string;
  supplier_id?: string | null;
  qty: number;
  received_on: string;
  invoice_no?: string | null;
  location?: string | null;
  remarks?: string | null;
  created_at: string;
  item?: Item | null;
  supplier?: Supplier | null;
  // Extended fields
  order_id?: string | null;
  allocation_id?: string | null;
};

export type BatchAllocation = {
  id: string;
  source_batch_id: string;
  destination_batch_id: string;
  qty: number;
  allocation_type: string;
  item_id?: string | null;
  allocated_on: string;
  remarks: string | null;
  allocated_by: string | null;
  created_at: string;
};

export type BatchAllocationWithRelations = BatchAllocation & {
  source_batch?: BatchWithRelations | null;
  destination_batch?: BatchWithRelations | null;
  item?: Item | null;
};

export type ComponentStockSummary = {
  item: Item;
  category: string;
  totalInwarded: number;
  unallocatedWarehouseStock: number;
  totalUsedInBatches: number;
  totalInFactoryAssembled: number;
  totalDispatchedInOrders: number;
  totalScrapped: number;
  availableStock: number;
  stockDeficit: number;
  inwardBatchCount: number;
  usedInBatchCount: number;
  latestUsedDate: string | null;
  orderUsageList: ComponentOrderUsage[];
  batchUsageList: ComponentBatchUsage[];
};

export type FollowUpStatus = 'yes' | 'no' | 'pending';

export type FollowUpPartyType = 'client' | 'vendor' | 'internal';

export type FollowUpStage = {
  id: string;
  step_key: string;
  label: string;
  group_name: string;
  sort_order: number;
  party_type: FollowUpPartyType;
  is_active: boolean;
  created_at: string;
};

export type OrderFollowUpStep = {
  id: string;
  order_id: string;
  step_key: string;
  label: string;
  group_name: string;
  sort_order: number;
  party_type: FollowUpPartyType;
  status: FollowUpStatus;
  custom_message: string | null;
  updated_by: string | null;
  updated_by_user_id: string | null;
  updated_at: string;
  created_at: string;
};

export type ProductionOrderWithFollowUp = ProductionOrder & {
  client: Client | null;
  follow_up_steps?: OrderFollowUpStep[];
};

export type OrderReservedStockRow = {
  item_id: string;
  order_reserved_qty: number;
  reserved_order_count: number;
};

export type OrderBatchDetailVariant = {
  variant: string;
  qty: number;
};

export type OrderBatchDetail = {
  id: string;
  order_id: string;
  sort_order: number;
  fragrance_name: string;
  /** Stored in DB as `party_name` for backward compatibility; displayed in UI/exports as "Variants Name". */
  party_name: string | null;
  variants: OrderBatchDetailVariant[];
  total_qty: number;
  updated_by: string | null;
  updated_by_user_id: string | null;
  updated_at: string;
  created_at: string;
};

export type UnifiedProductionOrder = ProductionOrder & {
  client: Client | null;
  material_allocations: MaterialAllocation[];
  follow_up_steps: OrderFollowUpStep[];
  batch_details?: OrderBatchDetail[];
};
