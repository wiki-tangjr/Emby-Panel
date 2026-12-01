/**
 * Wire types for the media-request (求片/追新/资源反馈) feature.
 *
 * Kept free of server imports so both the API routes (`lib/media-requests.ts`)
 * and the client components can share one definition of upstream's payloads.
 */

export const REQUEST_TYPES = ['missing', 'refresh', 'feedback'] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

export const REQUEST_STATUSES = ['pending', 'processing', 'succeeded', 'rejected'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** `succeeded` and `rejected` are terminal upstream: no further handling. */
export const TERMINAL_STATUSES: RequestStatus[] = ['succeeded', 'rejected'];

export type MediaPayload = {
  title: string;
  original_title: string | null;
  poster_path: string | null;
  media_type: string;
  year: number | null;
  tmdb_id: string;
  exists_in_library: boolean;
  library_media_id: string | null;
};

export type HandlingRecordPayload = {
  id: string;
  actor_name: string | null;
  to_status: string;
  reason: string;
  created_at: string;
};

export type ItemPayload = {
  id: string;
  request_type: string;
  status: string;
  content: string;
  created_at: string;
  created_by: string;
  auto_complete?: boolean;
  handling_records: HandlingRecordPayload[];
};

export type TopicPayload = {
  id: string;
  media: MediaPayload;
  total_item_count: number;
  open_item_count: number;
  missing_count: number;
  refresh_count: number;
  feedback_count: number;
  items?: ItemPayload[];
};

/** Flat row shape returned by `/api/media-requests/mine/list`. */
export type MineItemPayload = {
  id: string;
  topic_id: string;
  media: MediaPayload;
  request_type: string;
  status: string;
  content: string;
  created_at: string;
};

/** Row shape of upstream's `title-blocks/list` payload. */
export type TitleBlockPayload = {
  media_type: string;
  tmdb_id: string;
  title: string | null;
  original_title: string | null;
  reason: string;
  expires_at: string | null;
};

/** Row shape of upstream's `user-restrictions/list` payload. */
export type UserRestrictionPayload = {
  user_id: string;
  user_name: string;
  reason: string;
  expires_at: string | null;
};

export type PagedPayload<T> = {
  page: number;
  page_size: number;
  total: number;
  list: T[];
};

export type SearchResult = {
  title: string;
  original_title: string | null;
  year: number | null;
  media_type: string;
  tmdb_id: string;
  poster_path: string | null;
  exists_in_library: boolean;
  topic_id: string | null;
  existing_item?: { status: string } | null;
  blocked_reason?: 'already_exists' | 'not_in_library' | 'request_exists' | 'title_blocked' | null;
  block_message?: string | null;
  block_expires_at?: string | null;
  allowed_to_create: boolean;
};

export function isRequestType(value: unknown): value is RequestType {
  return typeof value === 'string' && (REQUEST_TYPES as readonly string[]).includes(value);
}

export function isRequestStatus(value: unknown): value is RequestStatus {
  return typeof value === 'string' && (REQUEST_STATUSES as readonly string[]).includes(value);
}
