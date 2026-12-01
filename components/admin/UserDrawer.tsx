'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import toast from 'react-hot-toast';

import UpSheet from '@/components/user-center/upstream/UpSheet';
import UpSelect from '@/components/user-center/upstream/UpSelect';
import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import { apiMessage } from '@/lib/client-api';
import { copyText } from '@/lib/client-copy';
import { cn } from '@/lib/cn';
import { useWalletSymbol } from '@/lib/use-wallet-symbol';

/**
 * Upstream's admin user drawer (`ts` in routes/users-B2kpAR28.js): a right-hand
 * Sheet with four tabs - 编辑信息 / 余额 / 安全 / 删除. Every class string below
 * is copied verbatim from that chunk so the panel renders the same at the same
 * sizes; only the data layer differs, because our routes have no `/v1` prefix
 * and answer `{ success: true }` instead of `{ ok: true }` on PUT/DELETE.
 */

export type DrawerTab = 'edit' | 'balance' | 'security' | 'delete';

export interface DrawerUser {
  /** Local primary key; every admin mutation is keyed on it. */
  id: number;
  /** Upstream's `id` column shows the ULID when the row mirrors a member. */
  displayId?: string;
  name: string;
  balance: number;
  inviteCode?: string | null;
  adminRole?: 'super' | 'media' | null;
  sessionCount?: number;
}

const TABS: { key: DrawerTab; label: string }[] = [
  { key: 'edit', label: '编辑信息' },
  { key: 'balance', label: '余额' },
  { key: 'security', label: '安全' },
  { key: 'delete', label: '删除' },
];

/** Upstream's `te` map, duplicated here so the toast reads 「重置密码成功」. */
const ACTION_LABELS = {
  reset_password: '重置密码',
  change_email: '修改邮箱',
  clear_email: '清除邮箱',
  change_telegram: '修改 Telegram',
  clear_telegram: '解除 Telegram',
  remove_totp: '移除 TOTP',
  remove_passkey: '移除 Passkey',
} as const;

type SecurityAction = keyof typeof ACTION_LABELS;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Upstream's `L()`: money is rendered with exactly two decimals. */
const money = (value: number) => (Number.isFinite(value) ? value : 0).toFixed(2);

type SecurityView = {
  email: string | null;
  tg_id: string | null;
  totp_enabled: boolean;
  passkeys: { id: string; name: string }[];
};

interface UserDrawerProps {
  user: DrawerUser | null;
  open: boolean;
  tab?: DrawerTab;
  onClose: () => void;
  /** Lets the list re-fetch after a balance/edit/delete lands. */
  onChanged?: () => void;
}

export default function UserDrawer({ user, open, tab = 'edit', onClose, onChanged }: UserDrawerProps) {
  if (!user) return null;

  /**
   * Upstream resets the tab whenever the drawer re-opens or the row changes
   * (`useEffect(..., [panel, user?.id, open])`). Keying the inner sheet does the
   * same job by remounting, which also clears every tab's draft form instead of
   * needing an effect that writes state during the commit phase.
   */
  return (
    <UserDrawerSheet
      key={`${user.id}:${tab}:${open}`}
      user={user}
      open={open}
      tab={tab}
      onClose={onClose}
      onChanged={onChanged}
    />
  );
}

/** The mounted sheet: `user` is guaranteed non-null by the wrapper above. */
interface UserDrawerSheetProps {
  user: DrawerUser;
  open: boolean;
  tab: DrawerTab;
  onClose: () => void;
  onChanged?: () => void;
}

function UserDrawerSheet({ user, open, tab, onClose, onChanged }: UserDrawerSheetProps) {
  const [active, setActive] = useState<DrawerTab>(tab);

  return (
    <UpSheet
      open={open}
      onClose={onClose}
      title={user.name}
      showCloseButton={false}
      className="admin-user-drawer w-full border-l border-foreground/10 bg-sidebar/95 p-0 flex flex-col gap-0 backdrop-blur-xl sm:max-w-md"
    >
      <div className="px-5 pt-5 pb-4 border-b border-foreground/8">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-sm font-bold text-primary">
            {(user.name ?? '?')[0].toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold truncate">{user.name}</div>
            <p className="text-xs text-muted-foreground truncate mt-0.5">{user.displayId ?? user.id}</p>
          </div>
        </div>
        <div className="flex gap-1 mt-3 bg-foreground/5 rounded-lg p-0.5">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setActive(item.key)}
              className={cn(
                'flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-all',
                active === item.key
                  ? item.key === 'delete'
                    ? 'bg-red-500/20 text-red-400'
                    : 'bg-foreground/10 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {active === 'edit' ? <EditTab user={user} onClose={onClose} onChanged={onChanged} /> : null}
        {active === 'balance' ? <BalanceTab user={user} onClose={onClose} onChanged={onChanged} /> : null}
        {active === 'security' ? <SecurityTab userId={user.id} onClose={onClose} /> : null}
        {active === 'delete' ? <DeleteTab user={user} onClose={onClose} onChanged={onChanged} /> : null}
      </div>
    </UpSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* Upstream's small helpers: `J` copy chip, `C`/`U` field, `A` read-only row   */
/* -------------------------------------------------------------------------- */

/** Upstream's `J`: mono value + copy affordance, green tick for 1.5s. */
function CopyValue({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      onClick={() => {
        copyText(text).then((ok) => {
          if (ok) setCopied(true);
          else toast.error('复制失败，请手动复制');
        });
      }}
      className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-xs text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground"
    >
      {text}
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3 opacity-40" />}
    </button>
  );
}

/**
 * Upstream's `C` / `U`: label row with an optional right-aligned hint.
 *
 * The hint is 10px, so it needs AA 4.5:1 on both themes. Upstream's
 * `text-muted-foreground/50` only reaches 2.75:1 (dark) and 2.40:1 (light)
 * against the `bg-sidebar/95` sheet, and a rule like 「6 位」 or 「8–64 字节」
 * has to be legible to be useful; `/80` lands on 5.21:1 / 4.77:1 while
 * staying visibly quieter than the label next to it.
 */
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label className="text-xs font-medium text-muted-foreground">{label}</label>
        {hint ? <span className="text-[10px] text-muted-foreground/80">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** Upstream's `A`: a read-only label/value line. */
function ReadOnlyRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-foreground">{value}</span>
    </div>
  );
}

/**
 * Upstream's Input carries `bg-foreground/5` overrides on top of the shadcn
 * base class. Our `[data-slot=input]` component layer has no height/radius of
 * its own, so the drawer supplies the same box metrics upstream's Input does.
 */
const INPUT_CLASS = 'admin-drawer-input h-9 w-full rounded-md px-3 py-1 text-sm shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50';

/** Upstream's Separator, used between the form and the read-only block. */
function Separator({ className }: { className?: string }) {
  return <div role="separator" className={cn('h-px w-full shrink-0', className)} />;
}

/* -------------------------------------------------------------------------- */
/* 编辑信息                                                                     */
/* -------------------------------------------------------------------------- */

function EditTab({ user, onClose, onChanged }: { user: DrawerUser; onClose: () => void; onChanged?: () => void }) {
  const walletSymbol = useWalletSymbol();
  const [grantMediaAdmin, setGrantMediaAdmin] = useState(false);
  // The sheet is keyed per row, so this initial value is always the current row.
  const [form, setForm] = useState({ name: user.name ?? '', inviteCode: user.inviteCode && user.inviteCode !== '-' ? user.inviteCode : '' });
  const [pending, setPending] = useState(false);

  const submit = useCallback(async () => {
    setPending(true);
    try {
      // Upstream sends only the touched fields. A rename rebuilds only the
      // remote account; the local user id and all related records stay intact.
      const payload: Record<string, unknown> = {};
      const nextName = form.name.trim();
      if (nextName && nextName !== user.name) payload.username = nextName;
      const nextCode = form.inviteCode.trim();
      if (nextCode && nextCode !== (user.inviteCode === '-' ? '' : user.inviteCode)) payload.inviteCode = nextCode;
      if (grantMediaAdmin) payload.admin_role = 'media';

      const res = await axios.put(`/api/admin/users/${user.id}`, payload);
      if (res.data?.ok === false || res.data?.error) {
        toast.error(res.data?.msg || res.data?.error || '更新失败');
        return;
      }
      toast.success('用户信息已更新');
      onChanged?.();
      onClose();
    } catch (error) {
      // PUT answers 400 with `{ error }` for validation, so surface that wording.
      const message = apiMessage(error, '更新失败');
      toast.error(message === '更新失败' ? '更新失败，请重试' : message);
    } finally {
      setPending(false);
    }
  }, [form, grantMediaAdmin, onClose, onChanged, user.id, user.inviteCode, user.name]);

  return (
    <div className="px-5 py-4 space-y-4">
      <Field label="用户名">
        <UpInput
          value={form.name}
          onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
          placeholder={user.name}
          className={cn(INPUT_CLASS, 'bg-foreground/5 border-foreground/10 focus-visible:border-primary/50')}
        />
      </Field>

      <Field label="邀请码" hint="6 位">
        <UpInput
          value={form.inviteCode}
          maxLength={6}
          onChange={(event) => setForm((prev) => ({ ...prev, inviteCode: event.target.value.toUpperCase() }))}
          className={cn(INPUT_CLASS, 'bg-foreground/5 border-foreground/10 focus-visible:border-primary/50 font-mono uppercase')}
        />
      </Field>

      {!user.adminRole ? (
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-foreground/8 bg-foreground/3 px-4 py-3">
          <input
            type="checkbox"
            checked={grantMediaAdmin}
            onChange={(event) => setGrantMediaAdmin(event.target.checked)}
            className="mt-0.5"
          />
          <span className="space-y-0.5 text-xs">
            <span className="block font-medium text-foreground">授予媒体管理员权限</span>
          </span>
        </label>
      ) : null}

      <Separator className="bg-foreground/8" />

      <div className="rounded-xl border border-foreground/8 bg-foreground/3 px-4 py-3 space-y-2.5 text-xs">
        <ReadOnlyRow label="用户 ID" value={<CopyValue text={String(user.displayId ?? user.id)} />} />
        <ReadOnlyRow
          label="管理员角色"
          value={
            <span>
              {user.adminRole === 'super' ? '超级管理员' : user.adminRole === 'media' ? '媒体管理员' : '普通用户'}
            </span>
          }
        />
        <ReadOnlyRow label="设备数" value={<span>{user.sessionCount ?? 0}</span>} />
        {/* 余额符号跟随后台「货币设置」，与用户列表、订单页保持同一个口径。 */}
        <ReadOnlyRow label="余额" value={<span>{walletSymbol} {money(user.balance)}</span>} />
      </div>

      <div className="px-0 pb-0 pt-1">
        <UpButton className="w-full" onClick={submit} disabled={pending}>
          {pending ? '保存中…' : '保存修改'}
        </UpButton>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 余额                                                                        */
/* -------------------------------------------------------------------------- */

function BalanceTab({ user, onClose, onChanged }: { user: DrawerUser; onClose: () => void; onChanged?: () => void }) {
  const walletSymbol = useWalletSymbol();
  const [amount, setAmount] = useState('');
  const [remark, setRemark] = useState('');
  const [pending, setPending] = useState(false);

  const parsed = parseFloat(amount);
  const preview = isNaN(parsed) ? user.balance : user.balance + parsed;

  const submit = useCallback(async () => {
    if (isNaN(parsed)) {
      toast.error('请输入有效金额');
      return;
    }
    setPending(true);
    try {
      const res = await axios.patch(`/api/admin/users/${user.id}/balance`, { amount: parsed, remark });
      if (res.data?.ok === false) {
        toast.error(res.data?.msg || '调整失败');
        return;
      }
      toast.success('余额已调整');
      onChanged?.();
      onClose();
    } catch (error) {
      const message = apiMessage(error, '调整失败');
      toast.error(message === '调整失败' ? '调整失败，请重试' : message);
    } finally {
      setPending(false);
    }
  }, [onChanged, onClose, parsed, remark, user.id]);

  return (
    <div className="px-5 py-4 space-y-4">
      <div className="rounded-xl border border-foreground/8 bg-linear-to-br from-primary/10 to-primary/5 px-5 py-4">
        <p className="text-xs text-muted-foreground mb-1">当前余额</p>
        <p className="text-2xl font-bold text-foreground">
          {walletSymbol} <span className="tabular-nums">{money(user.balance)}</span>
        </p>
        {!isNaN(parsed) ? (
          <p className={cn('mt-1 text-xs', parsed >= 0 ? 'text-emerald-400' : 'text-red-400')}>
            调整后：{walletSymbol} {money(preview)}
          </p>
        ) : null}
      </div>

      <Field label="调整金额" hint="正数增加，负数扣除">
        <UpInput
          type="number"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="例如: 10 或 -5"
          className={cn(INPUT_CLASS, 'bg-foreground/5 border-foreground/10 focus-visible:border-primary/50')}
        />
      </Field>

      <Field label="备注">
        <UpInput
          value={remark}
          onChange={(event) => setRemark(event.target.value)}
          placeholder="操作原因（可选）"
          className={cn(INPUT_CLASS, 'bg-foreground/5 border-foreground/10 focus-visible:border-primary/50')}
        />
      </Field>

      <div className="px-0 pb-0 pt-1">
        <UpButton className="w-full" onClick={submit} disabled={pending || isNaN(parsed)}>
          {pending ? '提交中…' : '确认调整'}
        </UpButton>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 安全                                                                        */
/* -------------------------------------------------------------------------- */

/** Upstream's `K`: one of the four status tiles. */
function StatusTile({ label, value, active }: { label: string; value: string; active: boolean }) {
  return (
    <div className="rounded-xl border border-foreground/8 bg-foreground/3 px-3 py-2.5">
      <div className="mb-1 flex items-center gap-1.5 text-muted-foreground">
        {label === 'Passkey' ? (
          <KeyRound className="h-3.5 w-3.5" />
        ) : (
          <ShieldCheck className={active ? 'h-3.5 w-3.5 text-emerald-400' : 'h-3.5 w-3.5'} />
        )}
        <span>{label}</span>
      </div>
      <p className="truncate font-medium text-foreground">{value}</p>
    </div>
  );
}

function SecurityTab({ userId, onClose }: { userId: number; onClose: () => void }) {
  const [action, setAction] = useState<SecurityAction>('reset_password');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState('');
  const [tgId, setTgId] = useState('');
  const [passkeyId, setPasskeyId] = useState('');
  const [reason, setReason] = useState('');
  const [view, setView] = useState<SecurityView | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setView(null);
    axios
      .get(`/api/admin/users/${userId}/security`)
      .then((res) => {
        if (cancelled) return;
        if (res.data?.ok === false) {
          setFailed(true);
          return;
        }
        setView(res.data?.data ?? null);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const passkeys = view?.passkeys ?? [];

  const actionOptions = useMemo(
    () => [
      { value: 'reset_password', label: ACTION_LABELS.reset_password },
      { value: 'change_email', label: ACTION_LABELS.change_email },
      { value: 'clear_email', label: ACTION_LABELS.clear_email, disabled: !view?.email },
      { value: 'change_telegram', label: ACTION_LABELS.change_telegram },
      { value: 'clear_telegram', label: ACTION_LABELS.clear_telegram, disabled: !view?.tg_id },
      { value: 'remove_totp', label: ACTION_LABELS.remove_totp, disabled: !view?.totp_enabled },
      { value: 'remove_passkey', label: ACTION_LABELS.remove_passkey },
    ],
    [view?.email, view?.tg_id, view?.totp_enabled],
  );

  /** Upstream's `_()`: build the payload or toast the first validation error. */
  const buildPayload = useCallback((): Record<string, unknown> | null => {
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      toast.error('请填写操作原因');
      return null;
    }
    const payload: Record<string, unknown> = { action, reason: trimmedReason };
    if (action === 'reset_password') {
      const bytes = new TextEncoder().encode(password).length;
      if (bytes < 8 || bytes > 64) {
        toast.error('新密码长度必须在 8-64 字节之间');
        return null;
      }
      payload.password = password;
    }
    if (action === 'change_email') {
      const next = email.trim();
      if (!EMAIL_PATTERN.test(next)) {
        toast.error('请输入有效邮箱');
        return null;
      }
      payload.email = next;
    }
    if (action === 'change_telegram') {
      const numeric = Number(tgId);
      if (!Number.isSafeInteger(numeric) || numeric <= 0) {
        toast.error('请输入有效的 Telegram ID');
        return null;
      }
      payload.tg_id = numeric;
    }
    if (action === 'remove_passkey') {
      if (!passkeyId) {
        toast.error('请选择要移除的 Passkey');
        return null;
      }
      payload.passkey_id = passkeyId;
    }
    return payload;
  }, [action, email, passkeyId, password, reason, tgId]);

  const submit = useCallback(async () => {
    const payload = buildPayload();
    if (!payload) return;
    setPending(true);
    try {
      const res = await axios.post(`/api/admin/users/${userId}/security/actions`, payload);
      if (res.data?.ok === false) {
        toast.error(res.data?.msg || '安全操作失败');
        return;
      }
      toast.success(`${ACTION_LABELS[action]}成功`);
      onClose();
    } catch (error) {
      toast.error(apiMessage(error, '安全操作失败，请重试'));
    } finally {
      setPending(false);
    }
  }, [action, buildPayload, onClose, userId]);

  return (
    <div className="space-y-5 px-5 py-4">
      <div className="grid grid-cols-2 gap-2 text-xs">
        <StatusTile label="邮箱" value={loading ? '加载中…' : view?.email || '未绑定'} active={!!view?.email} />
        <StatusTile
          label="Telegram"
          value={loading ? '加载中…' : view?.tg_id ? String(view.tg_id) : '未绑定'}
          active={!!view?.tg_id}
        />
        <StatusTile
          label="TOTP"
          value={loading ? '加载中…' : view?.totp_enabled ? '已启用' : '未启用'}
          active={!!view?.totp_enabled}
        />
        <StatusTile
          label="Passkey"
          value={loading ? '加载中…' : failed ? '加载失败' : `${passkeys.length} 枚`}
          active={passkeys.length > 0}
        />
      </div>

      <div className="flex items-start gap-3 rounded-xl border border-amber-500/20 bg-amber-500/8 px-4 py-3 text-xs text-amber-300">
        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <p>每次只执行一项紧急操作，并撤销该用户全部网页和媒体客户端会话；Platform API Key 保持有效。</p>
      </div>

      <Field label="紧急操作">
        <UpSelect
          className="w-full"
          triggerClassName="w-full bg-foreground/5"
          value={action}
          ariaLabel="紧急操作"
          onValueChange={(next) => {
            setAction(next as SecurityAction);
            // Upstream clears the Passkey pick whenever the action changes.
            setPasskeyId('');
          }}
          options={actionOptions}
        />
      </Field>

      {action === 'reset_password' ? (
        <Field label="新密码" hint="8–64 字节">
          <div className="relative">
            <UpInput
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-label="新密码"
              className={cn(INPUT_CLASS, 'bg-foreground/5 pr-10')}
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? '隐藏密码' : '显示密码'}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground/60 hover:text-foreground"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </Field>
      ) : null}

      {action === 'change_email' ? (
        <Field label="新邮箱">
          <UpInput
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={view?.email || 'new@example.com'}
            aria-label="新邮箱"
            className={cn(INPUT_CLASS, 'bg-foreground/5')}
          />
        </Field>
      ) : null}

      {action === 'change_telegram' ? (
        <Field label="新 Telegram ID">
          <UpInput
            inputMode="numeric"
            value={tgId}
            onChange={(event) => setTgId(event.target.value)}
            placeholder={view?.tg_id ? String(view.tg_id) : 'Telegram ID'}
            aria-label="新 Telegram ID"
            className={cn(INPUT_CLASS, 'bg-foreground/5 font-mono')}
          />
        </Field>
      ) : null}

      {action === 'remove_passkey' ? (
        <Field label="Passkey">
          <UpSelect
            className="w-full"
            triggerClassName="w-full bg-foreground/5"
            value={passkeyId}
            ariaLabel="Passkey"
            onValueChange={setPasskeyId}
            disabled={loading || passkeys.length === 0}
            placeholder={loading ? '加载中…' : passkeys.length === 0 ? '没有可移除的 Passkey' : '选择 Passkey'}
            options={passkeys.map((passkey) => ({ value: passkey.id, label: passkey.name }))}
          />
        </Field>
      ) : null}

      <Field label="操作原因" hint="必填，将写入安全事件">
        <textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          rows={3}
          aria-label="操作原因"
          className="w-full resize-none rounded-md border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/50"
          placeholder="说明为什么需要管理员介入"
        />
      </Field>

      <UpButton className="w-full" variant="destructive" onClick={submit} disabled={pending}>
        {pending ? '执行中…' : `确认${ACTION_LABELS[action]}`}
      </UpButton>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 删除                                                                        */
/* -------------------------------------------------------------------------- */

function DeleteTab({ user, onClose, onChanged }: { user: DrawerUser; onClose: () => void; onChanged?: () => void }) {
  const [confirmName, setConfirmName] = useState('');
  const [pending, setPending] = useState(false);

  const submit = useCallback(async () => {
    setPending(true);
    try {
      const res = await axios.delete(`/api/admin/users/${user.id}`);
      if (res.data?.ok === false || res.data?.error) {
        toast.error(res.data?.msg || res.data?.error || '删除失败');
        return;
      }
      toast.success(`用户 ${user.name} 已删除`);
      onChanged?.();
      onClose();
    } catch (error) {
      const message = apiMessage(error, '删除失败');
      toast.error(message === '删除失败' ? '删除失败，请重试' : message);
    } finally {
      setPending(false);
    }
  }, [onChanged, onClose, user.id, user.name]);

  return (
    <div className="px-5 py-4 space-y-4">
      <div className="rounded-xl border border-red-500/20 bg-red-500/8 px-4 py-3 flex items-start gap-3 text-xs text-red-300">
        <TriangleAlert className="h-3.5 w-3.5 mt-0.5 shrink-0 text-red-400" />
        <div>
          <p className="font-semibold text-red-400 mb-1">此操作不可撤销</p>
          <p>删除用户将永久移除其账户、订阅及所有相关数据。</p>
        </div>
      </div>

      <div className="rounded-xl border border-foreground/8 bg-foreground/3 px-4 py-3 space-y-2 text-xs">
        <ReadOnlyRow label="用户名" value={<span className="font-medium">{user.name}</span>} />
        <ReadOnlyRow label="ID" value={<CopyValue text={String(user.displayId ?? user.id)} />} />
      </div>

      <Field label="输入用户名确认" hint={user.name}>
        <UpInput
          value={confirmName}
          onChange={(event) => setConfirmName(event.target.value)}
          placeholder={user.name}
          aria-label="输入用户名确认"
          className={cn(INPUT_CLASS, 'bg-foreground/5 border-red-500/20 focus-visible:border-red-500/50')}
        />
      </Field>

      <div className="px-0 pb-0 pt-1">
        <UpButton
          className="w-full bg-red-600 hover:bg-red-700 text-foreground disabled:opacity-30"
          onClick={submit}
          disabled={pending || confirmName !== user.name}
        >
          {pending ? '删除中…' : '确认删除'}
        </UpButton>
      </div>
    </div>
  );
}
