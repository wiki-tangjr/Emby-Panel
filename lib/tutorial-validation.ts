import type { Prisma } from '@prisma/client';

/** Keep tutorial writes predictable before they reach Prisma or the public feed. */
export const TUTORIAL_LIMITS = {
  title: 200,
  category: 80,
  content: 200_000,
  icon: 64,
  baseViews: 2_147_483_647,
  sortOrder: 2_147_483_647,
} as const;

type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

type DocumentCreateData = Prisma.DocumentCreateInput;
type DocumentUpdateData = Prisma.DocumentUpdateInput;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stringField(
  value: unknown,
  label: string,
  max: number,
  { allowEmpty = false } = {},
): ValidationResult<string> {
  if (typeof value !== 'string') return { ok: false, error: `${label}必须是文本` };
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) return { ok: false, error: `${label}不能为空` };
  if (Array.from(value).length > max) return { ok: false, error: `${label}不能超过 ${max} 个字符` };
  return { ok: true, value };
}

function integerField(
  value: unknown,
  label: string,
  min: number,
  max: number,
): ValidationResult<number> {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    return { ok: false, error: `${label}必须是整数` };
  }
  if (value < min || value > max) {
    return { ok: false, error: `${label}必须在 ${min} 至 ${max} 之间` };
  }
  return { ok: true, value };
}

function dateField(value: unknown): ValidationResult<Date> {
  if (typeof value !== 'string' || value.trim() === '') {
    return { ok: false, error: '创建时间必须是有效日期' };
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { ok: false, error: '创建时间必须是有效日期' };
  return { ok: true, value: date };
}

function boolField(value: unknown, label: string): ValidationResult<boolean> {
  if (typeof value !== 'boolean') return { ok: false, error: `${label}必须是布尔值` };
  return { ok: true, value };
}

function iconField(value: unknown): ValidationResult<string | null> {
  if (value === null) return { ok: true, value: null };
  return stringField(value, '图标', TUTORIAL_LIMITS.icon, { allowEmpty: false });
}

const WRITABLE_FIELDS = new Set([
  'title', 'category', 'content', 'icon', 'baseViews', 'sortOrder', 'createdAt', 'isVisible',
]);

function rejectUnknownFields(body: Record<string, unknown>, allowed: Set<string>): string | null {
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  return unknown ? `不支持的字段: ${unknown}` : null;
}

export function parseDocumentId(value: unknown): ValidationResult<number> {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return { ok: false, error: '教程 ID 必须是正整数' };
    if (value < 1) return { ok: false, error: '教程 ID 必须是正整数' };
    return { ok: true, value };
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return { ok: false, error: '教程 ID 必须是正整数' };
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) return { ok: false, error: '教程 ID 必须是正整数' };
  return { ok: true, value: id };
}

export function parseDocumentCreate(value: unknown): ValidationResult<DocumentCreateData> {
  if (!isRecord(value)) return { ok: false, error: '请求体格式错误' };
  const unknown = rejectUnknownFields(value, WRITABLE_FIELDS);
  if (unknown) return { ok: false, error: unknown };

  const title = stringField(value.title, '标题', TUTORIAL_LIMITS.title);
  if (!title.ok) return title;
  const category = stringField(value.category, '分类', TUTORIAL_LIMITS.category);
  if (!category.ok) return category;
  const content = stringField(value.content, '正文', TUTORIAL_LIMITS.content);
  if (!content.ok) return content;

  const icon = value.icon === undefined ? { ok: true as const, value: null } : iconField(value.icon);
  if (!icon.ok) return icon;
  const baseViews = value.baseViews === undefined
    ? { ok: true as const, value: 0 }
    : integerField(value.baseViews, '基础阅读量', 0, TUTORIAL_LIMITS.baseViews);
  if (!baseViews.ok) return baseViews;
  const sortOrder = value.sortOrder === undefined
    ? { ok: true as const, value: 0 }
    : integerField(value.sortOrder, '排序权重', -TUTORIAL_LIMITS.sortOrder, TUTORIAL_LIMITS.sortOrder);
  if (!sortOrder.ok) return sortOrder;
  const isVisible = value.isVisible === undefined
    ? { ok: true as const, value: true }
    : boolField(value.isVisible, '显示状态');
  if (!isVisible.ok) return isVisible;
  const createdAt = value.createdAt === undefined
    ? null
    : dateField(value.createdAt);
  if (createdAt && !createdAt.ok) return createdAt;

  return {
    ok: true,
    value: {
      title: title.value,
      category: category.value,
      content: content.value,
      icon: icon.value,
      baseViews: baseViews.value,
      sortOrder: sortOrder.value,
      isVisible: isVisible.value,
      ...(createdAt ? { createdAt: createdAt.value } : {}),
    },
  };
}

export function parseDocumentUpdate(value: unknown): ValidationResult<{ id: number; data: DocumentUpdateData }> {
  if (!isRecord(value)) return { ok: false, error: '请求体格式错误' };
  const id = parseDocumentId(value.id);
  if (!id.ok) return id;
  const allowed = new Set(WRITABLE_FIELDS);
  allowed.add('id');
  const unknown = rejectUnknownFields(value, allowed);
  if (unknown) return { ok: false, error: unknown };
  const data: DocumentUpdateData = {};

  if (value.title !== undefined) {
    const parsed = stringField(value.title, '标题', TUTORIAL_LIMITS.title);
    if (!parsed.ok) return parsed;
    data.title = parsed.value;
  }
  if (value.category !== undefined) {
    const parsed = stringField(value.category, '分类', TUTORIAL_LIMITS.category);
    if (!parsed.ok) return parsed;
    data.category = parsed.value;
  }
  if (value.content !== undefined) {
    const parsed = stringField(value.content, '正文', TUTORIAL_LIMITS.content);
    if (!parsed.ok) return parsed;
    data.content = parsed.value;
  }
  if (value.icon !== undefined) {
    const parsed = iconField(value.icon);
    if (!parsed.ok) return parsed;
    data.icon = parsed.value;
  }
  if (value.baseViews !== undefined) {
    const parsed = integerField(value.baseViews, '基础阅读量', 0, TUTORIAL_LIMITS.baseViews);
    if (!parsed.ok) return parsed;
    data.baseViews = parsed.value;
  }
  if (value.sortOrder !== undefined) {
    const parsed = integerField(value.sortOrder, '排序权重', -TUTORIAL_LIMITS.sortOrder, TUTORIAL_LIMITS.sortOrder);
    if (!parsed.ok) return parsed;
    data.sortOrder = parsed.value;
  }
  if (value.createdAt !== undefined) {
    const parsed = dateField(value.createdAt);
    if (!parsed.ok) return parsed;
    data.createdAt = parsed.value;
  }
  if (value.isVisible !== undefined) {
    const parsed = boolField(value.isVisible, '显示状态');
    if (!parsed.ok) return parsed;
    data.isVisible = parsed.value;
  }
  if (Object.keys(data).length === 0) return { ok: false, error: '至少提供一个要更新的字段' };
  return { ok: true, value: { id: id.value, data } };
}
