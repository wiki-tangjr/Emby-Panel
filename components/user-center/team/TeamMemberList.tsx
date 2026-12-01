'use client';

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Pencil,
  RefreshCcw,
  Search,
  Trash2,
  UserPlus,
} from 'lucide-react';

import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import { UpBadge } from '@/components/user-center/upstream/UpMediaPrimitives';
import UpSelect from '@/components/user-center/upstream/UpSelect';
import UpPagination from '@/components/user-center/upstream/UpPagination';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/client-copy';
import { useTeamCopy } from '@/context/useTeamCopy';
import type { TeamDictionary } from '@/locales/team';
import {
  formatDatePart,
  formatTimePart,
  formatTraffic,
  isMemberExpired,
  streamLabel,
  type TeamMember,
} from './team-shared';

/**
 * Upstream `Oa`: the 成员账号 table. Header + filter row, the desktop grid,
 * the mobile `dl` cards, the four empty/error states and the pagination footer
 * are all ported verbatim; the query itself is client-side because our
 * `/api/team/members` returns the whole team in one payload.
 */

type SearchField = 'name' | 'id';
type StatusFilter = 'all' | 'active' | 'expired';

const GRID_COLUMNS = 'grid-cols-[1.4fr_1.15fr_1.5fr_1fr_.65fr_auto]';
const TRIGGER_CLASS =
  'h-11 w-full rounded-lg border-foreground/10 bg-card text-xs sm:h-9';
const ROW_ACTION_CLASS =
  'h-8 w-8 rounded-lg text-foreground/50 transition-colors hover:bg-foreground/10 hover:text-foreground active:scale-[0.98]';
const ROW_DELETE_CLASS =
  'h-8 w-8 rounded-lg text-rose-600/60 transition-colors hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400/60 dark:hover:text-rose-300 active:scale-[0.98]';
const MOBILE_LABEL_CLASS = 'mb-1 text-micro text-muted-foreground';
const MOBILE_VALUE_CLASS = 'text-xs font-medium text-foreground/80 tabular-nums';

interface TeamMemberListProps {
  members: TeamMember[];
  /** Upstream `isTeamPlan`: gates the whole table behind a team subscription. */
  isTeamPlan: boolean;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  onCreate: () => void;
  onEdit: (member: TeamMember) => void;
  onRemove: (member: TeamMember) => void;
}

async function copyUsername(name: string, t: TeamDictionary) {
  const copied = await copyText(name);
  if (copied) toast.success(t.tm_copy_username_success);
  else toast.error(t.tm_copy_failed);
}

function statusBadge(expired: boolean, t: TeamDictionary, mobile = false) {
  return (
    <UpBadge
      variant="outline"
      className={cn(
        mobile ? 'mt-0.5 text-micro px-1.5 py-0' : 'shrink-0 px-1.5 py-0 text-micro font-normal',
        expired
          ? 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20'
          : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20',
      )}
    >
      {expired ? t.tm_expired : mobile ? t.tm_active : t.tm_valid}
    </UpBadge>
  );
}

export default function TeamMemberList({
  members,
  isTeamPlan,
  loading,
  error,
  onRetry,
  onCreate,
  onEdit,
  onRemove,
}: TeamMemberListProps) {
  const t = useTeamCopy();
  // Upstream keeps a "draft" pair (`d`/`f`) that only lands on 搜索 or Enter,
  // plus the applied pair (`h`/`p`) that actually drives the query.
  const [draftField, setDraftField] = useState<SearchField>('name');
  const [draftKeyword, setDraftKeyword] = useState('');
  const [field, setField] = useState<SearchField>('name');
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  function applySearch() {
    setField(draftField);
    setKeyword(draftKeyword);
    setPage(1);
  }

  function clearFilters() {
    setDraftKeyword('');
    setKeyword('');
    setStatus('all');
    setPage(1);
  }

  const filtered = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    return members.filter((member) => {
      const expired = isMemberExpired(member.expireDate);
      if (status === 'active' && expired) return false;
      if (status === 'expired' && !expired) return false;
      if (!needle) return true;
      // Search by our local opaque-to-upstream member id. The upstream member
      // identifier never crosses the customer-facing API boundary.
      const id = String(member.id).toLowerCase();
      return field === 'id'
        ? id.includes(needle)
        : member.username.toLowerCase().includes(needle);
    });
  }, [members, field, keyword, status]);

  const total = filtered.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.max(1, Math.min(page, pageCount));
  // Deleting the last row on a page also changes the stored page, so a later
  // addition cannot revive the obsolete page and jump away from these rows.
  if (page !== currentPage) setPage(currentPage);
  const current = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const hasFilters = keyword.trim() !== '' || status !== 'all';
  const showPagination = total > 0;

  const emptyState = (mobile: boolean) => (
    <div className={mobile ? 'px-4 py-14 text-center' : 'px-6 py-16 text-center text-sm text-muted-foreground'}>
      <p className={mobile ? 'text-sm font-medium text-foreground' : 'font-medium text-foreground'}>
        {hasFilters ? t.tm_no_matching_members : t.tm_no_members}
      </p>
      <UpButton
        variant="outline"
        size="sm"
        className="mt-4 rounded-lg active:scale-[0.98]"
        onClick={hasFilters ? clearFilters : onCreate}
      >
        {hasFilters ? t.tm_clear_filters : t.tm_add_member}
      </UpButton>
    </div>
  );

  const errorState = (mobile: boolean) => (
    <div role="alert" className={mobile ? 'px-4 py-14' : 'px-6 py-16'}>
      <div className="mx-auto flex max-w-sm flex-col items-center text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
          <RefreshCcw className="h-5 w-5" />
        </div>
        <p className="mt-3 font-medium text-foreground">{t.tm_member_list_load_failed}</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{t.tm_check_network_retry}</p>
        <UpButton
          variant="outline"
          size="sm"
          className="mt-4 rounded-lg active:scale-[0.98]"
          onClick={onRetry}
        >
          {t.tm_reload}
        </UpButton>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="flex items-baseline gap-2">
            <h2 className="font-display text-xl font-semibold tracking-tight text-foreground">
              {t.tm_members_title}
            </h2>
            {isTeamPlan ? (
              <span className="text-sm tabular-nums text-muted-foreground">
                {t.tm_member_count.replace('{count}', String(total))}
              </span>
            ) : null}
          </div>
        </div>
        <UpButton
          onClick={onCreate}
          className="h-9 shrink-0 gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs active:scale-[0.98]"
          disabled={!isTeamPlan}
        >
          <UserPlus className="h-3.5 w-3.5" />
          {t.tm_add_member}
        </UpButton>
      </div>

      <div className="grid gap-2 sm:grid-cols-[104px_minmax(0,1fr)_112px_auto]">
        <div className="order-2 grid grid-cols-2 gap-2 sm:contents">
          <UpSelect
            value={draftField}
            onValueChange={(value) => setDraftField(value as SearchField)}
            disabled={!isTeamPlan}
            ariaLabel={t.tm_search_by}
            className="sm:col-start-1 sm:row-start-1"
            triggerClassName={`${TRIGGER_CLASS} sm:col-start-1 sm:row-start-1`}
            options={[
              { value: 'name', label: t.tm_by_name },
              { value: 'id', label: t.tm_by_id },
            ]}
          />
          <UpSelect
            value={status}
            disabled={!isTeamPlan}
            onValueChange={(value) => {
              setStatus(value as StatusFilter);
              setPage(1);
            }}
            ariaLabel={t.tm_status}
            placeholder={t.tm_status}
            className="sm:col-start-3 sm:row-start-1"
            triggerClassName={`${TRIGGER_CLASS} sm:col-start-3 sm:row-start-1`}
            options={[
              { value: 'all', label: t.tm_all_status },
              { value: 'active', label: t.tm_active },
              { value: 'expired', label: t.tm_expired },
            ]}
          />
        </div>
        <div className="order-1 grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:contents">
          <div className="relative min-w-0 sm:col-start-2 sm:row-start-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <UpInput
              placeholder={draftField === 'name' ? t.tm_member_name_placeholder : t.tm_member_id_placeholder}
              value={draftKeyword}
              onChange={(event) => setDraftKeyword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') applySearch();
              }}
              disabled={!isTeamPlan}
              className="h-11 rounded-lg border-foreground/10 bg-card pl-9 text-sm sm:h-9 sm:text-xs"
            />
          </div>
          <UpButton
            onClick={applySearch}
            variant="outline"
            className="h-11 rounded-lg px-5 text-xs active:scale-[0.98] sm:col-start-4 sm:row-start-1 sm:h-9 sm:px-4"
            disabled={!isTeamPlan}
          >
            {t.tm_search}
          </UpButton>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-foreground/5 bg-card/40 backdrop-blur-xl">
        {/* Desktop table */}
        <div className="hidden divide-y divide-foreground/5 md:block">
          <div
            className={cn(
              'grid items-center gap-4 bg-muted/50 px-6 py-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground',
              GRID_COLUMNS,
            )}
          >
            <div>{t.tm_member_column}</div>
            <div>{t.tm_expiry_column}</div>
            <div>{t.tm_traffic_column}</div>
            <div>{t.tm_usage_column}</div>
            <div>{t.tm_reset_day_column}</div>
            <div className="w-17 text-right">{t.tm_actions_column}</div>
          </div>
          {loading ? (
            Array.from({ length: 4 }).map((_row, index) => (
              <div
                key={index}
                className={cn('grid animate-pulse items-center gap-4 px-6 py-5', GRID_COLUMNS)}
              >
                {Array.from({ length: 6 }).map((_cell, cellIndex) => (
                  <div
                    key={cellIndex}
                    className={cn('h-4 rounded-tight bg-foreground/5', cellIndex === 5 && 'w-17')}
                  />
                ))}
              </div>
            ))
          ) : error ? (
            errorState(false)
          ) : !isTeamPlan ? (
            <div className="px-6 py-16 text-center text-sm text-muted-foreground">{t.tm_activate_team_first}</div>
          ) : current.length > 0 ? (
            current.map((member) => {
              const expired = isMemberExpired(member.expireDate);
              return (
                <div
                  key={member.id}
                  className={cn(
                    'group grid items-center gap-4 px-6 py-4 text-sm transition-colors hover:bg-foreground/5',
                    GRID_COLUMNS,
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyUsername(member.username, t)}
                      className="truncate font-semibold text-foreground/90 transition-colors hover:text-primary"
                      title={t.tm_click_copy_username}
                    >
                      {member.username}
                    </button>
                    {statusBadge(expired, t)}
                  </div>
                  <div>
                    <div
                      className={cn(
                        expired ? 'text-red-600 dark:text-red-400' : 'text-foreground/70',
                      )}
                    >
                      {formatDatePart(member.expireDate)}
                    </div>
                    <div className="mt-0.5 text-micro text-muted-foreground">
                      {formatTimePart(member.expireDate, true)}
                    </div>
                  </div>
                  <span className="text-sm text-foreground/70 tabular-nums">
                    {formatTraffic(member.trafficUsed, member.trafficLimit)}
                  </span>
                  <div>
                    <div className="text-foreground/70 tabular-nums">
                      {streamLabel(member.activeVideoDeliveryLimit, t)}
                    </div>
                    <div className="mt-0.5 text-micro text-muted-foreground tabular-nums">
                      {t.tm_device_count.replace('{count}', String(member.sessionCount ?? 0))}
                    </div>
                  </div>
                  <div className="text-foreground/70 tabular-nums">
                    {member.renewDay ? t.tm_day_count.replace('{count}', String(member.renewDay)) : '-'}
                  </div>
                  <div className="flex w-17 items-center justify-end gap-1">
                    <UpButton
                      variant="ghost"
                      size="icon"
                      className={ROW_ACTION_CLASS}
                      onClick={() => onEdit(member)}
                      aria-label={t.tm_edit_member_aria.replace('{name}', member.username)}
                    >
                      <Pencil className="h-4 w-4" />
                    </UpButton>
                    <UpButton
                      variant="ghost"
                      size="icon"
                      className={ROW_DELETE_CLASS}
                      onClick={() => onRemove(member)}
                      aria-label={t.tm_remove_member_aria.replace('{name}', member.username)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </UpButton>
                  </div>
                </div>
              );
            })
          ) : (
            emptyState(false)
          )}
        </div>

        {/* Mobile cards */}
        <div className="md:hidden divide-y divide-foreground/5">
          {loading ? (
            <div className="space-y-3 p-4">
              {Array.from({ length: 3 }).map((_row, index) => (
                <div key={index} className="animate-pulse p-4">
                  <div className="h-4 w-28 rounded-tight bg-foreground/8" />
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div className="h-10 rounded-tight bg-foreground/5" />
                    <div className="h-10 rounded-tight bg-foreground/5" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            errorState(true)
          ) : !isTeamPlan ? (
            <div className="px-4 py-16 text-center text-muted-foreground text-sm">{t.tm_activate_team_first}</div>
          ) : current.length > 0 ? (
            current.map((member) => {
              const expired = isMemberExpired(member.expireDate);
              return (
                <div key={member.id} className="p-4 flex flex-col gap-3">
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <button
                        type="button"
                        onClick={() => copyUsername(member.username, t)}
                        className="font-semibold text-foreground/90 text-sm truncate hover:text-primary transition-colors cursor-pointer text-left"
                        title={t.tm_click_copy_username}
                      >
                        {member.username}
                      </button>
                      {statusBadge(expired, t, true)}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <UpButton
                        variant="ghost"
                        size="icon"
                        className={ROW_ACTION_CLASS}
                        onClick={() => onEdit(member)}
                        aria-label={t.tm_edit_member_aria.replace('{name}', member.username)}
                      >
                        <Pencil className="h-4 w-4" />
                      </UpButton>
                      <UpButton
                        variant="ghost"
                        size="icon"
                        className={ROW_DELETE_CLASS}
                        onClick={() => onRemove(member)}
                        aria-label={t.tm_remove_member_aria.replace('{name}', member.username)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </UpButton>
                    </div>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-foreground/8 pt-3">
                    <div>
                      <div className={MOBILE_LABEL_CLASS}>{t.tm_expires_at}</div>
                      <div
                        className={cn(
                          'text-xs font-medium',
                          expired ? 'text-red-600 dark:text-red-400' : 'text-foreground/80',
                        )}
                      >
                        {formatDatePart(member.expireDate)}
                      </div>
                      <div className={MOBILE_LABEL_CLASS}>{formatTimePart(member.expireDate)}</div>
                    </div>
                    <div>
                      <div className={MOBILE_LABEL_CLASS}>{t.tm_simultaneous_streams}</div>
                      <div className={MOBILE_VALUE_CLASS}>
                        {streamLabel(member.activeVideoDeliveryLimit, t)}
                      </div>
                    </div>
                    <div>
                      <div className={MOBILE_LABEL_CLASS}>{t.tm_traffic_usage}</div>
                      <div className={MOBILE_VALUE_CLASS}>
                        {formatTraffic(member.trafficUsed, member.trafficLimit)}
                      </div>
                    </div>
                    <div>
                      <div className={MOBILE_LABEL_CLASS}>{t.tm_logged_in_devices}</div>
                      <div className={MOBILE_VALUE_CLASS}>{member.sessionCount ?? 0}</div>
                    </div>
                    <div>
                      <div className={MOBILE_LABEL_CLASS}>{t.tm_reset_day_column}</div>
                      <div className={MOBILE_VALUE_CLASS}>
                        {member.renewDay ? t.tm_day_count.replace('{count}', String(member.renewDay)) : '-'}
                      </div>
                    </div>
                  </dl>
                </div>
              );
            })
          ) : (
            emptyState(true)
          )}
        </div>

        {showPagination ? (
          <div className="border-t border-foreground/8 px-4 py-4 sm:px-6">
            <UpPagination
              page={currentPage}
              pageSize={pageSize}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
