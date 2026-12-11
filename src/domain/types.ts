import { z } from 'zod';

const DataQualitySchema = z.enum(['mesure', 'estime']).nullable();
export type DataQuality = z.infer<typeof DataQualitySchema>;

const ItemStatusSchema = z.enum(['active', 'archived']);
type ItemStatus = z.infer<typeof ItemStatusSchema>;

const DomainItemSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(64),
  status: ItemStatusSchema,
  amount: z.number().finite().nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().max(1000),
  quality: DataQualitySchema,
  updatedAt: z.string().min(1),
});
export type DomainItem = z.infer<typeof DomainItemSchema>;

const WorkspaceStateSchema = z.object({
  schemaVersion: z.number().int().min(1).max(100),
  revision: z.number().int().min(0),
  items: z.array(DomainItemSchema),
  dataAsOf: z.string().nullable(),
  quality: DataQualitySchema,
  updatedAt: z.string().nullable(),
});
export type WorkspaceState = z.infer<typeof WorkspaceStateSchema>;

export const CreateItemInputSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  title: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(64).default('general'),
  status: ItemStatusSchema.default('active'),
  amount: z.number().finite().nullable().default(null),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().max(1000).default(''),
  quality: DataQualitySchema.default('mesure'),
});
export type CreateItemInput = z.input<typeof CreateItemInputSchema>;

export const UpdateItemPatchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  category: z.string().trim().min(1).max(64).optional(),
  status: ItemStatusSchema.optional(),
  amount: z.number().finite().nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().max(1000).optional(),
  quality: DataQualitySchema.optional(),
});
export type UpdateItemPatch = z.input<typeof UpdateItemPatchSchema>;

export interface DomainOverview {
  isEmpty: boolean;
  totalItems: number;
  activeItems: number;
  archivedItems: number;
  totalAmount: number | null;
  categories: Record<string, number>;
  dataAsOf: string | null;
  quality: DataQuality;
  stale: boolean;
  ageHours: number | null;
}

export interface QueryItemsFilter {
  status?: 'all' | ItemStatus;
  category?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface QueryItemsResult {
  total: number;
  items: DomainItem[];
}

export interface MutationResult {
  ok: boolean;
  state: WorkspaceState;
  item?: DomainItem;
  preview?: Record<string, unknown>;
  error?: string;
}

/**
 * Returns the initial empty workspace state (No Fake Data: null timestamps/quality, empty array).
 */
export function createEmptyWorkspaceState(): WorkspaceState {
  return {
    schemaVersion: 1,
    revision: 0,
    items: [],
    dataAsOf: null,
    quality: null,
    updatedAt: null,
  };
}

/**
 * Parses and normalizes an untrusted workspace state object, falling back to an empty state on null/undefined.
 */
export function parseWorkspaceState(raw: unknown): WorkspaceState {
  if (raw === null || raw === undefined) {
    return createEmptyWorkspaceState();
  }
  const parsed = WorkspaceStateSchema.safeParse(raw);
  if (!parsed.success) {
    return createEmptyWorkspaceState();
  }
  return parsed.data;
}
