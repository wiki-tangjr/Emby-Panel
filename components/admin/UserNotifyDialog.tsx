'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Mail,
  RotateCcw,
  Send,
  SendHorizontal,
  X,
  XCircle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';

/** 必须与 lib/notify.ts 的 NOTIFY_TEMPLATE_KEYS 保持一致：
 *  `traffic_low` 是自动邮件提醒（lib/email-alerts.ts）用的模板，运营者同样要能编辑它。 */
type TemplateKey = 'expiring' | 'expired' | 'traffic_low';
type Channel = 'email' | 'telegram';
type Template = { subject: string; body: string };

type Config = {
  templates: Record<TemplateKey, Template>;
  defaults: Record<TemplateKey, Template>;
  templateLabels: Record<TemplateKey, string>;
  channelLabels: Record<Channel, string>;
  templateKeys: TemplateKey[];
  channels: Channel[];
  variables: Array<{ token: string; label: string }>;
  dedupHours: number;
  channelReady: Record<Channel, boolean>;
  siteUrlConfigured?: boolean;
};

type Attempt = { userId: number; username: string; channel: Channel; status: string; message: string; target?: string | null };
type RunResult = {
  template: TemplateKey;
  channels: Channel[];
  dryRun: boolean;
  matched: number;
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
  preview?: Array<{ username: string; subject: string; body: string }>;
  failures?: Attempt[];
  skippedReasons?: Record<string, number>;
};

type LogRow = {
  id: number;
  userId: number;
  username: string;
  template: string;
  /** 服务端按 TEMPLATE_LABELS_ALL 解析好的中文标签（未知模板为原始字符串）。 */
  templateLabel?: string;
  channel: string;
  target?: string | null;
  subject?: string | null;
  status: string;
  message?: string | null;
  createdAt: string;
};

/** config 还没加载回来时的标签兜底（与 lib/notify.ts 的 TEMPLATE_LABELS 同文案）。 */
const FALLBACK_TEMPLATE_LABELS: Record<TemplateKey, string> = {
  expiring: '即将到期提醒',
  expired: '已到期召回',
  traffic_low: '流量不足提醒',
};

const TABS = [
  { id: 'send', label: '发送通知' },
  { id: 'templates', label: '模板设置' },
  { id: 'logs', label: '发送记录' },
] as const;

type TabId = (typeof TABS)[number]['id'];

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** Users ticked in the table; enables "只通知选中用户". */
  selectedIds: number[];
  /** Lifecycle counts shown as quick targets. */
  lifecycleStats?: { expired: number; expiring: number; active: number; never: number; expiringDays: number } | null;
  /** Lifecycle chip the user was on, so the dialog opens on a matching target. */
  initialFilter?: string;
}

/**
 * Subscription reminder workbench: pick a lifecycle segment (or the users ticked
 * in the table), preview the rendered copy, send over email/Telegram, edit the
 * stored templates, and audit every delivery attempt.
 */
export default function UserNotifyDialog({ isOpen, onClose, selectedIds, lifecycleStats, initialFilter = '' }: Props) {
  const [tab, setTab] = useState<TabId>('send');
  const [config, setConfig] = useState<Config | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);

  // Send tab state
  const [template, setTemplate] = useState<TemplateKey>('expiring');
  const [channels, setChannels] = useState<Channel[]>(['email']);
  const [scope, setScope] = useState<'segment' | 'selected'>('segment');
  const [expiringDays, setExpiringDays] = useState(7);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'send' | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [previewed, setPreviewed] = useState(false);

  // Templates tab state
  const [draft, setDraft] = useState<Record<TemplateKey, Template> | null>(null);
  const [draftDedup, setDraftDedup] = useState(24);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Logs tab state
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [logTotal, setLogTotal] = useState(0);
  // 日志里不只有 3 个可编辑模板：Telegram 事件（user_expiry / admin_order …）与
  // 安全通知也写这张表。下拉必须由服务端的完整标签表驱动，否则那些记录筛不出来。
  const [logTemplateLabels, setLogTemplateLabels] = useState<Record<string, string>>({});
  const [logPage, setLogPage] = useState(1);
  const [logPageSize] = useState(10);
  const [logFilter, setLogFilter] = useState<{ template: string; channel: string; status: string; query: string }>({
    template: '',
    channel: '',
    status: '',
    query: '',
  });
  const [loadingLogs, setLoadingLogs] = useState(false);

  const dialogRef = useDialogAccessibility(isOpen, onClose);

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true);
    try {
      const res = await axios.get('/api/admin/notify');
      setConfig(res.data);
      setDraft(res.data.templates);
      setDraftDedup(res.data.dedupHours ?? 24);
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '加载通知配置失败');
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await axios.get('/api/admin/notify/logs', {
        params: { page: logPage, pageSize: logPageSize, ...logFilter },
      });
      setLogs(res.data.list || []);
      setLogTotal(res.data.total || 0);
      setLogTemplateLabels(res.data.templateLabels || {});
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '加载发送记录失败');
    } finally {
      setLoadingLogs(false);
    }
  }, [logPage, logFilter]);

  useEffect(() => {
    if (!isOpen) return;
    setResult(null);
    setPreviewed(false);
    // Mirror the users page so the dialog targets exactly what the operator sees.
    const windowDays = lifecycleStats?.expiringDays;
    if (windowDays) setExpiringDays(windowDays);
    setTemplate(initialFilter === 'expired' ? 'expired' : 'expiring');
    void loadConfig();
  }, [isOpen, loadConfig, initialFilter, lifecycleStats?.expiringDays]);

  useEffect(() => {
    if (isOpen && tab === 'logs') void loadLogs();
  }, [isOpen, tab, loadLogs]);

  // A segment send needs a preview first so operators see the exact wording.
  useEffect(() => {
    if (scope === 'selected' && selectedIds.length > 0) return;
    if (selectedIds.length === 0) setScope('segment');
  }, [selectedIds.length, scope]);

  const targetSummary = useMemo(() => {
    if (scope === 'selected') return `选中的 ${selectedIds.length} 位用户`;
    const stats = lifecycleStats;
    if (template === 'expired') return `已到期用户${stats ? `（${stats.expired} 位）` : ''}`;
    return `${expiringDays} 天内即将到期用户${stats ? `（${stats.expiring} 位）` : ''}`;
  }, [scope, selectedIds.length, template, expiringDays, lifecycleStats]);

  const toggleChannel = (channel: Channel) => {
    setChannels((prev) => (prev.includes(channel) ? prev.filter((c) => c !== channel) : [...prev, channel]));
  };

  const runBatch = async (dryRun: boolean) => {
    if (!channels.length) {
      toast.error('请至少选择一个通知渠道');
      return;
    }
    if (scope === 'selected' && selectedIds.length === 0) {
      toast.error('请先在列表中选择用户');
      return;
    }
    setBusy(dryRun ? 'preview' : 'send');
    try {
      const res = await axios.post('/api/admin/notify', {
        template,
        channels,
        expiringDays,
        force,
        dryRun,
        userIds: scope === 'selected' ? selectedIds : undefined,
      });
      setResult(res.data);
      if (dryRun) {
        setPreviewed(true);
        toast.success(`已生成 ${res.data.matched} 位用户的预览`);
      } else if (res.data.sent > 0) {
        toast.success(`发送成功 ${res.data.sent} 条（失败 ${res.data.failed}，跳过 ${res.data.skipped}）`);
      } else {
        toast.error('没有成功发送任何通知，请查看结果明细');
      }
      if (tab !== 'logs') void loadLogs();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || (dryRun ? '预览失败' : '发送失败'));
    } finally {
      setBusy(null);
    }
  };

  const saveTemplates = async () => {
    if (!draft) return;
    for (const key of Object.keys(draft) as TemplateKey[]) {
      if (!draft[key].subject.trim()) {
        toast.error('邮件标题不能为空');
        return;
      }
      if (!draft[key].body.trim()) {
        toast.error('通知内容不能为空');
        return;
      }
    }
    setSavingTemplate(true);
    try {
      const res = await axios.put('/api/admin/notify/templates', { templates: draft, dedupHours: draftDedup });
      setConfig((prev) => (prev ? { ...prev, templates: res.data.templates, dedupHours: draftDedup } : prev));
      setDraft(res.data.templates);
      toast.success('通知模板已保存');
    } catch (error: any) {
      toast.error(error?.response?.data?.error || '保存模板失败');
    } finally {
      setSavingTemplate(false);
    }
  };

  const insertVariable = (key: TemplateKey, field: 'subject' | 'body', token: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const current = prev[key][field];
      return { ...prev, [key]: { ...prev[key], [field]: current ? `${current}${token}` : token } };
    });
  };

  if (!isOpen) return null;

  const totalPages = Math.max(1, Math.ceil(logTotal / logPageSize));
  const inputClass =
    'w-full px-3 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all';
  const labelClass = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1.5';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => !busy && onClose()} />
      <motion.div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="到期通知"
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        className="relative z-10 flex w-full max-w-3xl max-h-[90vh] flex-col overflow-hidden rounded-2xl bg-white shadow-xl dark:bg-gray-800"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4 dark:border-gray-700">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 dark:bg-blue-900/30">
              <Bell className="h-5 w-5 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">订阅到期通知</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">按生命周期分组批量提醒，支持邮件与 Telegram</p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={!!busy}
            className="rounded-lg p-2 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:opacity-40 dark:hover:bg-gray-700 dark:hover:text-gray-200"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-gray-100 px-4 pt-3 dark:border-gray-700">
          {TABS.map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={clsx(
                'relative px-4 py-2.5 text-sm font-medium transition-colors',
                tab === item.id
                  ? 'text-blue-600 dark:text-blue-400'
                  : 'text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200'
              )}
            >
              {item.label}
              {tab === item.id && (
                <motion.span
                  layoutId="notify-tab-underline"
                  className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-blue-600 dark:bg-blue-400"
                />
              )}
            </button>
          ))}
        </div>

        <div className="custom-scrollbar flex-1 overflow-y-auto px-6 py-5">
          {loadingConfig && !config ? (
            <div className="flex items-center justify-center py-16 text-gray-400">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              加载中...
            </div>
          ) : tab === 'send' ? (
            <div className="space-y-6">
              {/* Template + scope */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className={labelClass}>通知模板</label>
                  <div className="grid grid-cols-2 gap-2">
                    {(config?.templateKeys || (['expiring', 'expired', 'traffic_low'] as TemplateKey[])).map((key) => (
                      <button
                        key={key}
                        onClick={() => {
                          setTemplate(key);
                          setResult(null);
                          setPreviewed(false);
                        }}
                        className={clsx(
                          'rounded-xl border px-3 py-2.5 text-sm font-medium transition-all',
                          template === key
                            ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-900/30 dark:text-blue-300'
                            : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700/50'
                        )}
                      >
                        {config?.templateLabels?.[key] || FALLBACK_TEMPLATE_LABELS[key]}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className={labelClass}>通知对象</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setScope('segment')}
                      className={clsx(
                        'rounded-xl border px-3 py-2.5 text-sm font-medium transition-all',
                        scope === 'segment'
                          ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-900/30 dark:text-blue-300'
                          : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700/50'
                      )}
                    >
                      按生命周期分组
                    </button>
                    <button
                      onClick={() => {
                        if (selectedIds.length === 0) {
                          toast.error('请先在列表中勾选用户');
                          return;
                        }
                        setScope('selected');
                      }}
                      disabled={selectedIds.length === 0}
                      className={clsx(
                        'rounded-xl border px-3 py-2.5 text-sm font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50',
                        scope === 'selected'
                          ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-900/30 dark:text-blue-300'
                          : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700/50'
                      )}
                    >
                      选中用户 ({selectedIds.length})
                    </button>
                  </div>
                </div>
              </div>

              {scope === 'segment' && template === 'expiring' && (
                <div>
                  <label className={labelClass}>即将到期窗口（天）</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={1}
                      max={90}
                      value={expiringDays}
                      onChange={(e) => {
                        const value = Math.min(90, Math.max(1, Number(e.target.value) || 1));
                        setExpiringDays(value);
                        setPreviewed(false);
                      }}
                      className={clsx(inputClass, 'max-w-[160px]')}
                    />
                    <span className="text-sm text-gray-500 dark:text-gray-400">
                      到期时间在 1-{expiringDays} 天内的用户会收到提醒
                    </span>
                  </div>
                </div>
              )}

              {config && config.siteUrlConfigured === false ? (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    站点地址未配置，模板里的 {'{renew_url}'} 会渲染为空。请先到
                    <span className="font-medium"> 系统配置 → 站点设置 </span>
                    填写 site_url，提醒邮件才会带上续费链接。
                  </span>
                </div>
              ) : null}

              {/* Channels */}
              <div>
                <label className={labelClass}>发送渠道</label>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(config?.channels || (['email', 'telegram'] as Channel[])).map((channel) => {
                    const ready = config?.channelReady?.[channel] !== false;
                    return (
                      <button
                        key={channel}
                        onClick={() => toggleChannel(channel)}
                        className={clsx(
                          'flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium transition-all',
                          channels.includes(channel)
                            ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-900/30 dark:text-blue-300'
                            : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700/50'
                        )}
                      >
                        <span className="flex items-center gap-2">
                          {channel === 'email' ? <Mail className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                          {config?.channelLabels?.[channel] || channel}
                        </span>
                        <span
                          className={clsx(
                            'text-xs',
                            ready ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                          )}
                        >
                          {ready ? '已配置' : '未配置'}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  当前对象：{targetSummary}。{config?.dedupHours
                    ? `${config.dedupHours} 小时内同一模板同一渠道不会重复发送`
                    : '未设置去重窗口，重复发送会再次触达用户'}。
                </p>
                <label className="mt-3 flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                  <input
                    type="checkbox"
                    checked={force}
                    onChange={(e) => setForce(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500/30 dark:border-gray-600 dark:bg-gray-900"
                  />
                  忽略去重窗口，强制重发
                </label>
              </div>

              {/* Preview */}
              {result?.dryRun && result.preview?.length ? (
                <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-900/50">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                      渲染预览（前 {result.preview.length} 位，共 {result.matched} 位）
                    </h4>
                    <span className="text-xs text-gray-500 dark:text-gray-400">变量已替换为真实用户数据</span>
                  </div>
                  {result.preview.map((item) => (
                    <div
                      key={item.username}
                      className="rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-800"
                    >
                      <div className="mb-1 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                        <span className="font-medium text-gray-700 dark:text-gray-200">{item.username}</span>
                      </div>
                      <div className="text-sm font-medium text-gray-900 dark:text-white">{item.subject}</div>
                      <pre className="mt-1 whitespace-pre-wrap font-sans text-xs text-gray-600 dark:text-gray-300">
                        {item.body}
                      </pre>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Send result */}
              {result && !result.dryRun ? (
                <div className="space-y-3 rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-gray-700 dark:bg-gray-900/50">
                  <h4 className="text-sm font-semibold text-gray-900 dark:text-white">发送结果</h4>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { label: '命中用户', value: result.matched, tone: 'text-gray-900 dark:text-white' },
                      { label: '成功', value: result.sent, tone: 'text-emerald-600 dark:text-emerald-400' },
                      { label: '失败', value: result.failed, tone: 'text-red-600 dark:text-red-400' },
                      { label: '跳过', value: result.skipped, tone: 'text-amber-600 dark:text-amber-400' },
                    ].map((stat) => (
                      <div
                        key={stat.label}
                        className="rounded-lg border border-gray-200 bg-white p-3 text-center dark:border-gray-700 dark:bg-gray-800"
                      >
                        <div className={clsx('text-xl font-bold', stat.tone)}>{stat.value}</div>
                        <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{stat.label}</div>
                      </div>
                    ))}
                  </div>
                  {result.skippedReasons && Object.keys(result.skippedReasons).length > 0 && (
                    <ul className="space-y-1 text-xs text-gray-600 dark:text-gray-300">
                      {Object.entries(result.skippedReasons).map(([reason, count]) => (
                        <li key={reason} className="flex items-center gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                          {reason}：{count} 位
                        </li>
                      ))}
                    </ul>
                  )}
                  {result.failures && result.failures.length > 0 && (
                    <ul className="max-h-32 space-y-1 overflow-y-auto text-xs text-red-600 dark:text-red-400">
                      {result.failures.map((failure, index) => (
                        <li key={`${failure.userId}-${failure.channel}-${index}`} className="flex items-start gap-1.5">
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            {failure.username}（{failure.channel}）：{failure.message}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}
            </div>
          ) : tab === 'templates' ? (
            <div className="space-y-6">
              <div>
                <label className={labelClass}>静默期（小时）</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    max={720}
                    value={draftDedup}
                    onChange={(e) => setDraftDedup(Math.min(720, Math.max(0, Number(e.target.value) || 0)))}
                    className={clsx(inputClass, 'max-w-[160px]')}
                  />
                  <span className="text-sm text-gray-500 dark:text-gray-400">0 表示不去重，最大 720 小时</span>
                </div>
              </div>

              {(config?.templateKeys || (['expiring', 'expired', 'traffic_low'] as TemplateKey[])).map((key) => (
                <div key={key} className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                      {config?.templateLabels?.[key] || key}
                    </h4>
                    <button
                      onClick={() =>
                        setDraft((prev) => (prev && config?.defaults ? { ...prev, [key]: config.defaults[key] } : prev))
                      }
                      className="flex items-center gap-1 text-xs text-gray-500 transition-colors hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      恢复默认
                    </button>
                  </div>
                  <div>
                    <label className={labelClass}>标题</label>
                    <input
                      value={draft?.[key]?.subject ?? ''}
                      onChange={(e) =>
                        setDraft((prev) => (prev ? { ...prev, [key]: { ...prev[key], subject: e.target.value } } : prev))
                      }
                      className={inputClass}
                      placeholder="邮件标题"
                    />
                  </div>
                  <div>
                    <label className={labelClass}>内容</label>
                    <textarea
                      rows={7}
                      value={draft?.[key]?.body ?? ''}
                      onChange={(e) =>
                        setDraft((prev) => (prev ? { ...prev, [key]: { ...prev[key], body: e.target.value } } : prev))
                      }
                      className={clsx(inputClass, 'font-mono text-xs')}
                      placeholder="通知正文"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(config?.variables || []).map((variable) => (
                      <button
                        key={variable.token}
                        onClick={() => insertVariable(key, 'body', variable.token)}
                        title={`插入 ${variable.label}`}
                        className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs text-gray-600 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:border-blue-500/50 dark:hover:text-blue-400"
                      >
                        {variable.token} {variable.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Log filters */}
              <div className="grid gap-2 sm:grid-cols-4">
                <select
                  value={logFilter.template}
                  onChange={(e) => {
                    setLogFilter((prev) => ({ ...prev, template: e.target.value }));
                    setLogPage(1);
                  }}
                  className={inputClass}
                  aria-label="模板筛选"
                >
                  <option value="">全部模板</option>
                  {Object.entries(logTemplateLabels).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                <select
                  value={logFilter.channel}
                  onChange={(e) => {
                    setLogFilter((prev) => ({ ...prev, channel: e.target.value }));
                    setLogPage(1);
                  }}
                  className={inputClass}
                  aria-label="渠道筛选"
                >
                  <option value="">全部渠道</option>
                  <option value="email">邮件</option>
                  <option value="telegram">Telegram</option>
                </select>
                <select
                  value={logFilter.status}
                  onChange={(e) => {
                    setLogFilter((prev) => ({ ...prev, status: e.target.value }));
                    setLogPage(1);
                  }}
                  className={inputClass}
                  aria-label="状态筛选"
                >
                  <option value="">全部状态</option>
                  <option value="sent">已发送</option>
                  <option value="failed">失败</option>
                  <option value="skipped">跳过</option>
                </select>
                <input
                  value={logFilter.query}
                  onChange={(e) => setLogFilter((prev) => ({ ...prev, query: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      setLogPage(1);
                      void loadLogs();
                    }
                  }}
                  className={inputClass}
                  placeholder="搜索用户名 / ID"
                  aria-label="搜索用户"
                />
              </div>

              <div className="overflow-hidden rounded-xl border border-gray-200 dark:border-gray-700">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left text-xs text-gray-500 dark:bg-gray-900/60 dark:text-gray-400">
                    <tr>
                      <th className="px-3 py-2.5 font-medium">时间</th>
                      <th className="px-3 py-2.5 font-medium">用户</th>
                      <th className="px-3 py-2.5 font-medium">模板</th>
                      <th className="px-3 py-2.5 font-medium">渠道</th>
                      <th className="px-3 py-2.5 font-medium">状态</th>
                      <th className="px-3 py-2.5 font-medium">说明</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white dark:divide-gray-700 dark:bg-gray-800">
                    {loadingLogs ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-8 text-center text-gray-400">
                          <Loader2 className="mx-auto h-5 w-5 animate-spin" />
                        </td>
                      </tr>
                    ) : logs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-8 text-center text-gray-400 dark:text-gray-500">
                          暂无发送记录
                        </td>
                      </tr>
                    ) : (
                      logs.map((row) => (
                        <tr key={row.id} className="transition-colors hover:bg-gray-50 dark:hover:bg-gray-700/40">
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-gray-500 dark:text-gray-400">
                            {new Date(row.createdAt).toLocaleString('zh-CN', { hour12: false })}
                          </td>
                          <td className="px-3 py-2.5 text-gray-900 dark:text-gray-100">
                            {row.username}
                            <span className="ml-1 text-xs text-gray-400">#{row.userId}</span>
                          </td>
                          <td className="px-3 py-2.5 text-gray-600 dark:text-gray-300">
                            {row.templateLabel || FALLBACK_TEMPLATE_LABELS[row.template as TemplateKey] || row.template}
                          </td>
                          <td className="px-3 py-2.5 text-gray-600 dark:text-gray-300">
                            {row.channel === 'email' ? '邮件' : 'Telegram'}
                            {row.target ? <span className="ml-1 text-xs text-gray-400">{row.target}</span> : null}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={clsx(
                                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                                row.status === 'sent'
                                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                                  : row.status === 'failed'
                                    ? 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                                    : 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                              )}
                            >
                              {row.status === 'sent' ? (
                                <CheckCircle2 className="h-3 w-3" />
                              ) : row.status === 'failed' ? (
                                <XCircle className="h-3 w-3" />
                              ) : (
                                <AlertTriangle className="h-3 w-3" />
                              )}
                              {row.status === 'sent' ? '已发送' : row.status === 'failed' ? '失败' : '跳过'}
                            </span>
                          </td>
                          <td className="max-w-[220px] truncate px-3 py-2.5 text-xs text-gray-500 dark:text-gray-400" title={row.message || ''}>
                            {row.message || '-'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between text-sm text-gray-500 dark:text-gray-400">
                <span>共 {logTotal} 条记录</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setLogPage((p) => Math.max(1, p - 1))}
                    disabled={logPage <= 1 || loadingLogs}
                    className="rounded-lg border border-gray-200 p-1.5 transition-colors hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:hover:bg-gray-700"
                    aria-label="上一页"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span>
                    {logPage} / {totalPages}
                  </span>
                  <button
                    onClick={() => setLogPage((p) => Math.min(totalPages, p + 1))}
                    disabled={logPage >= totalPages || loadingLogs}
                    className="rounded-lg border border-gray-200 p-1.5 transition-colors hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:hover:bg-gray-700"
                    aria-label="下一页"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-gray-100 px-6 py-4 dark:border-gray-700">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            {tab === 'send'
              ? '建议先预览确认文案，再执行发送；发送结果会记录在「发送记录」里。'
              : tab === 'templates'
                ? '模板保存在系统配置中，支持 {username}、{expire_date} 等变量。'
                : '记录包含每一次尝试（成功/失败/跳过），可用于排查未收到通知的用户。'}
          </p>
          <div className="flex shrink-0 gap-2">
            <AnimatePresence>
              {tab === 'send' && (
                <motion.div
                  initial={{ opacity: 0, x: 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 8 }}
                  className="flex gap-2"
                >
                  <button
                    onClick={() => runBatch(true)}
                    disabled={!!busy}
                    className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
                  >
                    {busy === 'preview' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    预览
                  </button>
                  <button
                    onClick={() => runBatch(false)}
                    disabled={!!busy || !previewed}
                    title={previewed ? '发送通知' : '请先点击「预览」确认文案'}
                    className="flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy === 'send' ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}
                    发送
                  </button>
                </motion.div>
              )}
              {tab === 'templates' && (
                <motion.button
                  initial={{ opacity: 0, x: 8 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 8 }}
                  onClick={saveTemplates}
                  disabled={savingTemplate}
                  className="flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 disabled:opacity-50"
                >
                  {savingTemplate ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  保存模板
                </motion.button>
              )}
            </AnimatePresence>
            <button
              onClick={onClose}
              className="rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-700"
            >
              关闭
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
