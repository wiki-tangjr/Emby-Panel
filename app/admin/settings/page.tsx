'use client';

import { useState, useEffect, Suspense, useRef, useCallback } from 'react';
import { Save, Globe, Lock, CreditCard, Gift, Mail, Send, Smartphone, LayoutGrid, Upload, Link as LinkIcon, Image as ImageIcon, Shield, Ban, Activity, RefreshCw, Zap, Wallet, Bell, FileText, Server, User, MessageSquare, Share2, Command, Radio, CheckCircle2, Loader2, AlertCircle, Percent, Webhook, Bot } from 'lucide-react';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import clsx from 'clsx';
import { toast } from 'react-hot-toast';
import Switch from '@/components/ui/Switch';
import Select from '@/components/ui/Select';
import Input from '@/components/ui/Input';
import Button from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { localImageOrEmpty } from '@/lib/local-assets';
import { APP_DOWNLOAD_NOTICE_DEFAULT } from '@/lib/app-downloads';
import { CURRENCY_SYMBOL_DEFAULT, CURRENCY_UNIT_DEFAULT } from '@/lib/currency';
import { normalizeEmailTheme, renderEmailShell } from '@/lib/email-template';

interface Settings {
  [key: string]: string;
}

/** 上游 API 面板的独立表单：与 SystemSetting 分表存储（/api/admin/uhd-config）。 */
interface ApiSettings {
  uhd_api_url: string;
  uhd_traffic_api_url: string;
  uhd_username: string;
  uhd_password: string;
  uhd_admin_id: string;
}

/** 五个上游字段里有没有任何一个被填过（用于区分「没读到」与「主动清空」）。 */
function hasAnyApiValue(apiSettings: ApiSettings): boolean {
  return Object.values(apiSettings).some((v) => String(v ?? '').trim() !== '');
}

/** 设置页只用得到下拉框要的 3 个字段，不引入整张 Plan 表以免与后端结构绑死。 */
interface PlanOption {
  id: number;
  name: string;
  duration: number;
}

/** 自动保存连续失败的上限；到顶后停在「保存失败」等人工，不再自动重打。 */
const MAX_SAVE_RETRIES = 5;

type AppSettingItemProps = {
  platform: string;
  label: string;
  versionKey: string;
  downloadKey: string;
  iconKey: string;
  settings: Settings;
  onChange: (key: string, value: string) => void;
  onUploadIcon: (event: React.ChangeEvent<HTMLInputElement>, platform: string) => Promise<void>;
};

function AppSettingItem({ platform, label, versionKey, downloadKey, iconKey, settings, onChange, onUploadIcon }: AppSettingItemProps) {
      const fileRef = useRef<HTMLInputElement>(null);
      const [localUploading, setLocalUploading] = useState(false);

      const handleLocalUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        setLocalUploading(true);
        await onUploadIcon(e, platform);
        setLocalUploading(false);
      };
      
      return (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end border-t border-gray-200 dark:border-gray-700 pt-4 first:border-0 first:pt-0">
            <div className="md:col-span-1 flex items-center gap-3 pb-3">
                <button
                    type="button"
                    className="w-12 h-12 rounded-xl bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 flex items-center justify-center overflow-hidden cursor-pointer hover:opacity-80 transition-opacity relative group shrink-0 disabled:cursor-wait disabled:opacity-60"
                    onClick={() => fileRef.current?.click()}
                    disabled={localUploading}
                    aria-label={`上传${label}图标`}
                >
                    {localImageOrEmpty(settings[iconKey]) ? (
                        <img src={localImageOrEmpty(settings[iconKey])} alt={label} className="w-full h-full object-cover" />
                    ) : (
                        <Upload className="w-5 h-5 text-gray-400" />
                    )}
                    <div className="absolute inset-0 bg-black/50 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                        {localUploading ? (
                            <Loader2 className="w-4 h-4 text-white animate-spin" />
                        ) : (
                            <Upload className="w-4 h-4 text-white" />
                        )}
                    </div>
                </button>
                <input 
                    type="file" 
                    ref={fileRef} 
                    className="hidden" 
                    accept="image/*"
                    onChange={handleLocalUpload}
                />
                <span className="font-medium text-gray-700 dark:text-gray-300">{label}</span>
            </div>
            <div className="md:col-span-3 grid grid-cols-2 gap-4">
                <Input id={`app-version-${platform}`} labelClassName="text-base" helperTextClassName="text-sm"
                    label="版本号"
                    value={settings[versionKey] || ''}
                    onChange={(e) => onChange(versionKey, e.target.value)}
                    placeholder="v1.0.0"
                    className="text-sm"
                />
                <Input id={`app-download-${platform}`} labelClassName="text-base" helperTextClassName="text-sm"
                    label={['ios', 'mac', 'apple_tv'].includes(platform) ? "购买地址" : "下载地址"}
                    value={settings[downloadKey] || ''}
                    onChange={(e) => onChange(downloadKey, e.target.value)}
                    placeholder="https://..."
                    className="text-sm"
                />
            </div>
        </div>
      );
}

function SettingsContent() {
  const [settings, setSettings] = useState<Settings>({});
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [isLoading, setIsLoading] = useState(false); // Used for initial load
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [activeTab, setActiveTab] = useState('site');
  const [showTestEmailModal, setShowTestEmailModal] = useState(false);
  const [testEmailAddress, setTestEmailAddress] = useState('');
  const [showTemplatePreview, setShowTemplatePreview] = useState(false);
  const [previewTemplateTheme, setPreviewTemplateTheme] = useState('modern');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  // Auto-save & History State
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error' | 'unsaved'>('saved');
  const [history, setHistory] = useState<{settings: Settings, apiSettings: ApiSettings}[]>([]);
  const [future, setFuture] = useState<{settings: Settings, apiSettings: ApiSettings}[]>([]);
  const isInitialMount = useRef(true);
  /**
   * 上游配置**是否成功读到过**。
   *
   * 为什么需要这个标志：自动保存是「全量 POST」，而 `/api/admin/uhd-config` 的 POST
   * 会 `writeFileSync` 覆盖整个 config/uhd.json。若 GET 失败（dev 编译噪声、网关 HTML
   * 错误页、401/500），`fetch` 对 HTTP 错误**不会 reject**，于是
   * `data.uhd_api_url || ''` 把五个字段全解析成空串 —— state 停在初值，界面看着像
   * 「上游还没配」，而运营者只要随手改一个跟上游毫无关系的站点设置，自动保存就把
   * 真实的上游地址与凭据**永久清空**（实测：空字段 1 → 5，连 toast 都不弹）。
   * 所以：没读到就不许写。
   */
  const apiSettingsLoaded = useRef(false);
  /** 跳过保存的提示只弹一次：防抖重试会反复走到这里，不该刷屏。 */
  const apiSaveWarned = useRef(false);

  const [apiSettings, setApiSettings] = useState<ApiSettings>({
    uhd_api_url: '',
    uhd_traffic_api_url: '',
    uhd_username: '',
    uhd_password: '',
    uhd_admin_id: ''
  });

  const [urlCheckStatus, setUrlCheckStatus] = useState({
    api: { status: 'idle', latency: 0, error: '' },
    traffic: { status: 'idle', latency: 0, error: '' }
  });

  const checkUrl = async (url: string, type: 'api' | 'traffic') => {
    if (!url) {
        setUrlCheckStatus(prev => ({ ...prev, [type]: { status: 'idle', latency: 0, error: '' } }));
        return;
    }
    
    setUrlCheckStatus(prev => ({ ...prev, [type]: { status: 'checking', latency: 0, error: '' } }));
    
    try {
        const res = await fetch('/api/admin/verify-uhd', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, type })
        });
        const data = await res.json();
        
        if (data.success) {
            setUrlCheckStatus(prev => ({ ...prev, [type]: { status: 'success', latency: data.latency, error: '' } }));
        } else {
            setUrlCheckStatus(prev => ({ ...prev, [type]: { status: 'error', latency: 0, error: data.error } }));
        }
    } catch (e) {
        setUrlCheckStatus(prev => ({ ...prev, [type]: { status: 'error', latency: 0, error: '检测失败' } }));
    }
  };

  // Check on tab switch
  useEffect(() => {
    if (activeTab !== 'uhd_api') return;
    const timer = window.setTimeout(() => {
      if (apiSettings.uhd_api_url) void checkUrl(apiSettings.uhd_api_url, 'api');
      if (apiSettings.uhd_traffic_api_url) void checkUrl(apiSettings.uhd_traffic_api_url, 'traffic');
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activeTab]);

  // Check on change (debounced)
  useEffect(() => {
    const timer = setTimeout(() => {
        if (activeTab === 'uhd_api') {
             if (apiSettings.uhd_api_url) checkUrl(apiSettings.uhd_api_url, 'api');
        }
    }, 1000);
    return () => clearTimeout(timer);
  }, [apiSettings.uhd_api_url, activeTab]);

  useEffect(() => {
    const timer = setTimeout(() => {
        if (activeTab === 'uhd_api') {
             if (apiSettings.uhd_traffic_api_url) checkUrl(apiSettings.uhd_traffic_api_url, 'traffic');
        }
    }, 1000);
    return () => clearTimeout(timer);
  }, [apiSettings.uhd_traffic_api_url, activeTab]);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('kind', 'logo');

    setUploading(true);
    try {
      const res = await fetch('/api/admin/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (data.success) {
        handleChange('site_logo', data.url);
        toast.success('上传成功');
      } else {
        toast.error('上传失败');
      }
    } catch (error) {
      toast.error('上传出错');
    } finally {
      setUploading(false);
    }
  };

  const handleUploadIcon = async (e: React.ChangeEvent<HTMLInputElement>, platform: string) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('kind', 'app-icon');

    const toastId = toast.loading('上传图标中...');
    try {
      const res = await fetch('/api/admin/upload', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (data.success) {
        handleChange(`app_icon_${platform}`, data.url);
        toast.success('图标上传成功', { id: toastId });
      } else {
        toast.error('上传失败', { id: toastId });
      }
    } catch (error) {
      toast.error('上传出错', { id: toastId });
    }
  };


  useEffect(() => {
    const tab = searchParams.get('tab');
    if (tab && ['site', 'security', 'subscription', 'invite', 'email', 'telegram', 'app', 'uhd_api'].includes(tab)) {
      const timer = window.setTimeout(() => setActiveTab(tab), 0);
      return () => window.clearTimeout(timer);
    }
  }, [searchParams]);

  const handleTabChange = (tab: string) => {
    setActiveTab(tab);
    const params = new URLSearchParams(searchParams);
    params.set('tab', tab);
    router.push(`${pathname}?${params.toString()}`);
    window.dispatchEvent(new CustomEvent('admin-settings-tab-change', { detail: tab }));
  };

  const fetchPlans = async () => {
    try {
      const res = await fetch('/api/admin/plans');
      const data = await res.json();
      setPlans(data || []);
    } catch (e) {
      console.error('Failed to load plans');
    }
  };

  const fetchApiSettings = async () => {
    try {
      const res = await fetch('/api/admin/uhd-config');
      // fetch 不会因为 4xx/5xx 而 reject，必须显式判 res.ok —— 否则错误响应体会被
      // 当成「配置为空」解析，state 停在初值，自动保存随即把真实凭据覆盖成空串。
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setApiSettings({
        uhd_api_url: data.uhd_api_url || '',
        uhd_traffic_api_url: data.uhd_traffic_api_url || '',
        uhd_username: data.uhd_username || '',
        uhd_password: data.uhd_password || '',
        uhd_admin_id: data.uhd_admin_id || ''
      });
      apiSettingsLoaded.current = true;
      apiSaveWarned.current = false;
    } catch (e) {
      apiSettingsLoaded.current = false;
      console.error('Failed to load API settings');
      // 说清楚后果，并给一条出路：否则运营者只看到一句「加载失败」，
      // 却不知道自己此刻保存任何东西都会把上游配置写空。
      toast.error('加载 API 配置失败：为避免清空上游地址与凭据，本次不会自动保存 API 配置，请刷新重试');
    }
  };

  const fetchSettings = async () => {
    try {
      const res = await fetch('/api/admin/site-config');
      const data = await res.json();
      setSettings(data || {});
    } catch (e) {
      console.error('Failed to load settings');
      toast.error('加载系统配置失败');
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void (async () => {
        setIsLoading(true);
        await Promise.all([fetchSettings(), fetchApiSettings(), fetchPlans()]);
        setIsLoading(false);
        isInitialMount.current = false;
      })();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const latestRef = useRef({ settings, apiSettings });
  // 只在渲染期写、在异步回调里读（从不参与渲染），所以没有 tearing 风险；
  // 这样保存逻辑就不必把 settings/apiSettings 放进 useCallback 依赖里 ——
  // 那正是"快照过期 + 全量 POST 并发互相覆盖"的来源。
  useEffect(() => {
    latestRef.current = { settings, apiSettings };
  }, [settings, apiSettings]);
  const pendingRef = useRef(false);
  const savingRef = useRef(false);
  /** 连续失败次数：超过上限就停下等人工，别对着一个 403（会话过期）无限重打。 */
  const saveFailureRef = useRef(0);

  const handleChange = (key: string, value: string) => {
    setHistory(prev => [...prev, { settings: { ...settings }, apiSettings: { ...apiSettings } }]);
    setFuture([]);
    setSettings(prev => ({ ...prev, [key]: value }));
    pendingRef.current = true;
    saveFailureRef.current = 0;
    setSaveStatus('unsaved');
  };

  const handleApiChange = (key: string, value: string) => {
    setHistory(prev => [...prev, { settings: { ...settings }, apiSettings: { ...apiSettings } }]);
    setFuture([]);
    setApiSettings(prev => ({ ...prev, [key]: value }));
    pendingRef.current = true;
    saveFailureRef.current = 0;
    setSaveStatus('unsaved');
  };

  /**
   * 自动保存。原来的写法有两个会静默丢编辑的真缺陷，都是"界面显示已保存、库里
   * 却是旧值"，所以只能靠端到端断言才发现：
   *
   * 1. 保存飞行中做的编辑会被丢掉。旧的防抖 effect 以 `saveStatus === 'saving'`
   *    早退，而保存结束时 `setSaveStatus('saved')` 会重跑该 effect：cleanup 先把
   *    那 1s 的 timer 清掉，再撞上 `saveStatus === 'saved'` 早退 —— 于是编辑既没
   *    排程也没保存，指示器却停在「已保存」。
   * 2. 快照过期 + 并发覆盖。`saveData` 靠 useCallback 闭包捕获排程那一刻的
   *    settings，而两个 POST 都是**全量**写；两次防抖在飞时，带旧值的那次后到就
   *    会把新值盖掉。
   *
   * 修法：值一律从 ref 现取（永远是最新快照）、用 `savingRef` 串行化（同一时刻
   * 只有一个保存在飞）、用 `pendingRef` 记账"有没有未落盘的编辑"，保存结束后若
   * 仍 pending 就再排一轮。响应状态也要看：403/500 过去同样显示「已保存」。
   */
  const flushSettings = useCallback(async () => {
    if (savingRef.current) return;
    if (saveFailureRef.current >= MAX_SAVE_RETRIES) return;
    savingRef.current = true;
    let errored = false;
    try {
      // 「存完再看脏不脏」的循环，而不是「每次编辑排一个 timer」。
      //
      // 为什么必须是循环：编辑可能正好落在上一次保存在飞的窗口里。那种情况下
      // saveStatus 已经是 'unsaved' 了 —— 防抖 effect 依赖它，而 React 对同值的
      // setState 会跳过重渲染，effect 不会重跑，timer 也就再也不会被排上；
      // 同时 flushSettings 会被 savingRef 挡在门外直接返回。两条路都不负责，
      // 这次编辑就永久停在内存里，界面还显示着上一次的「已保存」。
      // 实测过：连点两个开关时第二个的落库会丢（脚本断言 `until 超时`）。
      while (pendingRef.current && saveFailureRef.current < MAX_SAVE_RETRIES) {
        pendingRef.current = false;
        // 每轮都现取快照：循环期间还会有新编辑，下一轮再存即可。
        const snapshot = { ...latestRef.current };
        setSaveStatus('saving');
        try {
          const generalRes = await fetch('/api/admin/site-config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(snapshot.settings),
          });
          if (!generalRes.ok) throw new Error(`site-config ${generalRes.status}`);

          // 上游凭据为空也要写：清空密码是一种真实的配置动作，跳过就等于删不掉。
          //
          // 但「运营者主动清空」与「我们压根没读到配置」是两件必须分开的事。
          // 后者只可能来自 fetchApiSettings 失败（见 apiSettingsLoaded 的注释），
          // 此时 snapshot.apiSettings 是初值全空串，写下去等于把真实的上游地址与
          // 凭据清空 —— 而且运营者当时可能只是在改站点名称，跟上游毫无关系。
          //
          // 判据是「**没读到过** 且 **全空**」两个条件同时成立才跳过，而不是只看前者：
          // 运营者在 GET 失败的情况下手动填了 API 字段，那是明确的写入意图，照存不误
          // （否则等于丢他的编辑）；而「成功读到后又把字段清空」同样是合法动作
          // （loaded 为真），也照存 —— 真正要拦的只有那个会静默清空凭据的组合。
          // 跳过时其余站点设置照常保存，不让整个自动保存失败：它们是干净的。
          if (apiSettingsLoaded.current || hasAnyApiValue(snapshot.apiSettings)) {
            const apiRes = await fetch('/api/admin/uhd-config', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(snapshot.apiSettings),
            });
            if (!apiRes.ok) throw new Error(`uhd-config ${apiRes.status}`);
          } else if (!apiSaveWarned.current) {
            apiSaveWarned.current = true;
            toast.error('API 配置未加载成功，已跳过保存以免清空上游凭据；请刷新页面后重试',
              { id: 'uhd-config-skipped', duration: 8000 });
          }

          saveFailureRef.current = 0;
        } catch (error) {
          // 把账还回去：effect 见 saveStatus 变成 'error' 会以更长间隔重试，
          // 不至于一次网络抖动就永久停在"界面与库不一致"。
          pendingRef.current = true;
          saveFailureRef.current += 1;
          setSaveStatus('error');
          // 日志只记**放弃时**那一次，不记每一次可自愈的抖动。
          //
          // 为什么：自动保存失败绝大多数是瞬时的（dev 下 webpack 在请求飞行中
          // 重建路由模块会把请求体截断；生产下则是一次网络抖动、一次会话刷新），
          // 下一轮重试立刻成功。给每次抖动都打一条 console.error，等于把"正常
          // 自愈"和"真的存不进去"在日志里混成同一种噪音 —— 排查时看不到信号，
          // 而"页面无 console 报错"这类断言也永远守不住（它会被自愈的抖动打红）。
          // 真正需要人知道的是**放弃**：重试打满之后编辑永久停在内存里。
          if (saveFailureRef.current >= MAX_SAVE_RETRIES) {
            console.error('Auto-save gave up after retries', error);
            // 必须弹 toast：这是数据丢失。指示器虽然会停在「保存失败」，但运营者
            // 未必正盯着它，而他会以为自己的修改已经存下来了。
            toast.error(
              '自动保存多次失败，你的修改尚未保存。请检查网络后刷新页面重试',
              { id: 'auto-save-gave-up', duration: 12000 },
            );
          }
          errored = true;
          break;
        }
      }
      // 出错时保持 'error'，别被下面这行盖成「已保存」。
      if (!errored) setSaveStatus(pendingRef.current ? 'unsaved' : 'saved');
    } finally {
      savingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (isInitialMount.current) return;
    if (!pendingRef.current) return;
    if (saveStatus === 'saving') return;

    // 失败后重试等久一点：立刻重打只会把同一个瞬时故障再撞一次。
    const timer = setTimeout(() => {
      void flushSettings();
    }, saveStatus === 'error' ? 3000 : 1000);

    return () => clearTimeout(timer);
  }, [saveStatus, settings, apiSettings, flushSettings]);

  // Undo/Redo Shortcut
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Undo: Ctrl+Z
      // Redo: Ctrl+Shift+Z OR Ctrl+Y
      const isUndo = (e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey;
      const isRedo = ((e.ctrlKey || e.metaKey) && e.key === 'z' && e.shiftKey) || 
                     ((e.ctrlKey || e.metaKey) && e.key === 'y');

      if (isUndo || isRedo) {
        e.preventDefault();
        if (isRedo) {
            // Redo
            if (future.length > 0) {
                const next = future[0];
                const newFuture = future.slice(1);
                setHistory(prev => [...prev, { settings, apiSettings }]);
                setSettings(next.settings);
                setApiSettings(next.apiSettings);
                setFuture(newFuture);
                pendingRef.current = true;
                setSaveStatus('unsaved');
            }
        } else {
            // Undo
            if (history.length > 0) {
                const previous = history[history.length - 1];
                const newHistory = history.slice(0, -1);
                setFuture(prev => [{ settings, apiSettings }, ...prev]);
                setSettings(previous.settings);
                setApiSettings(previous.apiSettings);
                setHistory(newHistory);
                pendingRef.current = true;
                setSaveStatus('unsaved');
            }
        }
      }
    };
    
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [history, future, settings, apiSettings]);

  const handleSendTestEmail = async () => {
    if (!testEmailAddress) {
      toast.error('请输入收件人邮箱');
      return;
    }
    
    toast.loading('正在发送...', { id: 'test-email' });
    try {
      const res = await fetch('/api/admin/test-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: testEmailAddress }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '测试邮件发送失败');
      }
      toast.success(`测试邮件已发送至 ${testEmailAddress}`, { id: 'test-email' });
      setShowTestEmailModal(false);
      setTestEmailAddress('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '测试邮件发送失败', { id: 'test-email' });
    }
  };

  const handleTelegramWebhook = async (action: 'set' | 'delete') => {
    const toastId = action === 'set' ? 'set-webhook' : 'delete-webhook';
    toast.loading(action === 'set' ? '正在设置 Webhook...' : '正在移除 Webhook...', { id: toastId });
    try {
      const res = await fetch('/api/admin/telegram-webhook', {
        method: action === 'set' ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body:
          action === 'set'
            ? JSON.stringify({
                token: settings.tg_bot_token,
                siteUrl: settings.site_url,
              })
            : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || (action === 'set' ? 'Webhook 设置失败' : 'Webhook 移除失败'));
      }
      toast.success(action === 'set' ? 'Webhook 设置成功' : 'Webhook 已移除', { id: toastId });
      if (action === 'set' && data.webhookUrl) {
        handleChange('tg_webhook_url', data.webhookUrl);
      } else if (action === 'delete') {
        handleChange('tg_webhook_url', '');
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : (action === 'set' ? 'Webhook 设置失败' : 'Webhook 移除失败'),
        { id: toastId },
      );
    }
  };

  /**
   * 「发送测试消息」/「立即扫描」：定时任务是小时级的（lib/telegram-notify.ts），
   * 运营者填完 Token 或改完开关不该等到下个整点才知道通不通。
   */
  const handleTelegramTest = async (action: 'test' | 'sweep') => {
    const toastId = action === 'test' ? 'tg-test' : 'tg-sweep';
    toast.loading(action === 'test' ? '正在发送测试消息...' : '正在扫描到期与流量提醒...', { id: toastId });
    try {
      const res = await fetch('/api/admin/test-telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '操作失败');
      toast.success(
        action === 'test'
          ? '测试消息已发送给管理员 ID'
          : `扫描完成：到期 ${data.expirySent ?? 0} 条 / 流量 ${data.trafficSent ?? 0} 条`,
        { id: toastId },
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '操作失败', { id: toastId });
    }
  };

  /**
   * 「立即扫描邮件提醒」：自动提醒本身是小时级定时器（lib/email-alerts.ts），
   * 运营者刚打开开关、或刚配好 SMTP，不该等到下个整点才知道通不通。
   * 与 Telegram 那边的「立即扫描提醒」是同一套杠杆。
   *
   * 计数全 0 有两种完全不同的原因（开关没开 / 没配 relay），必须分开说清楚，
   * 否则运营者只会看到「扫描完成：0 条」而不知道下一步该干什么。
   */
  const handleEmailAlertScan = async () => {
    const toastId = 'email-alert-scan';
    toast.loading('正在扫描到期与流量提醒...', { id: toastId });
    try {
      const res = await fetch('/api/admin/email-alerts', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '扫描失败');
      if (!data.enabled) {
        toast.error('邮件提醒功能未开启，请先打开上方开关并保存', { id: toastId });
        return;
      }
      const sent = data.expirySent ?? 0;
      const traffic = data.trafficSent ?? 0;
      // 「为什么一封都没发」有好几种完全不同的原因，顺序不能乱：先看静默期与未绑邮箱
      // （这两个是**已知答案**），都没有才退到「没配 relay / 没人符合条件」。
      const notes: string[] = [];
      if ((data.deduped ?? 0) > 0) notes.push(`${data.deduped} 人在静默期内已提醒过`);
      if ((data.skippedNoEmail ?? 0) > 0) notes.push(`${data.skippedNoEmail} 人未绑邮箱`);
      if (sent === 0 && traffic === 0 && notes.length === 0) {
        notes.push(data.smtpConfigured === false
          ? 'SMTP 未配置（邮件已落盘待发）'
          : '本次没有符合提醒条件的用户');
      }
      toast.success(`扫描完成：到期 ${sent} 条 / 流量 ${traffic} 条（${notes.join('，')}）`, { id: toastId });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '扫描失败', { id: toastId });
    }
  };

  const getTemplatePreviewHtml = (theme: string) => {
    // 预览与真实发信共用 lib/email-template.ts 的同一套主题外壳，
    // 所见即所得：这里只负责拼「示例正文」，chrome 由渲染器决定。
    const siteName = (settings['site_name'] || settings['site_title'] || '视屿影业').trim();
    const content = `
        <h2>欢迎使用${siteName}</h2>
        <p>您好，User，</p>
        <p>这是一封测试邮件，用于预览邮件模板的样式效果。</p>
        <p>您的验证码是：<strong style="font-size: 24px; color: #007bff;">123456</strong></p>
        <p>如果这不是您本人的操作，请忽略此邮件。</p>
        <p style="margin-top: 30px; font-size: 12px; color: #999;">© 2026 ${siteName}. All rights reserved.</p>
    `;
    return renderEmailShell(normalizeEmailTheme(theme), siteName, content);
  };

  const menuItems = [
    { id: 'site', label: '站点设置', icon: Globe, description: '配置站点基本信息，包括站点名称、描述、货币单位等核心设置。' },
    { id: 'security', label: '安全设置', icon: Lock, description: '配置系统安全相关选项，包括登录验证、密码策略、API访问等安全设置。' },
    { id: 'subscription', label: '订阅设置', icon: CreditCard, description: '管理用户订阅相关配置，包括订阅链接格式、更新频率、流量统计等设置。' },
    { id: 'invite', label: '邀请&佣金设置', icon: Gift, description: '邀请注册、佣金相关设置。' },
    { id: 'email', label: '邮箱设置', icon: Mail, description: '配置系统邮件服务，用于发送验证码、密码重置、通知等邮件，支持多种SMTP服务商。' },
    { id: 'telegram', label: 'Telegram设置', icon: Send, description: '配置Telegram机器人功能，实现用户通知、账户绑定、指令交互等自动化服务。' },
    { id: 'app', label: 'APP设置', icon: Smartphone, description: '客户端版本、下载链接' },
    { id: 'uhd_api', label: '上游 API', icon: Webhook, description: '配置上游媒体核心 API 接口，系统所有远程账号与流量同步均通过此接口进行。' },
  ];

  return (
    <div className="flex flex-col md:flex-row gap-6 min-h-[calc(100vh-120px)]">
      {/* Test Email Modal */}
      <Modal 
        isOpen={showTestEmailModal} 
        onClose={() => setShowTestEmailModal(false)}
        title="发送测试邮件"
      >
        <div className="space-y-4">
            <p className="text-base text-gray-500 dark:text-gray-400">
            请输入接收测试邮件的邮箱地址。系统将尝试使用当前配置发送一封测试邮件。
            </p>
            <Input id="test-email-address" labelClassName="text-base" helperTextClassName="text-sm"
                label="收件人邮箱"
                type="email"
                value={testEmailAddress}
                onChange={(e) => setTestEmailAddress(e.target.value)}
                placeholder="your-email@example.com"
            />
        </div>
        <div className="mt-6 flex justify-end gap-3">
            <Button
                variant="ghost"
                onClick={() => setShowTestEmailModal(false)}
            >
                取消
            </Button>
            <Button
                onClick={handleSendTestEmail}
                leftIcon={<Send className="w-4 h-4" />}
            >
                发送测试
            </Button>
        </div>
      </Modal>

      {/* Template Preview Modal */}
      <Modal
        isOpen={showTemplatePreview}
        onClose={() => setShowTemplatePreview(false)}
        title="邮件模板预览"
        size="2xl"
      >
        <div className="flex justify-end mb-4">
             <Select id="preview-template-theme" labelClassName="text-base" helperTextClassName="text-sm"
                value={previewTemplateTheme}
                onChange={(val) => setPreviewTemplateTheme(String(val))}
                options={[
                    { label: '现代简约', value: 'modern' },
                    { label: '经典商务', value: 'classic' },
                    { label: '暗黑极客', value: 'dark' },
                ]}
                className="w-48"
            />
        </div>
        <div className="bg-gray-100 dark:bg-gray-900/50 rounded-xl p-8 overflow-y-auto max-h-[60vh]">
            <div className="bg-white shadow-sm mx-auto max-w-[600px]" dangerouslySetInnerHTML={{ __html: getTemplatePreviewHtml(previewTemplateTheme) }} />
        </div>
        <div className="mt-6 flex justify-end">
            <Button
                variant="secondary"
                onClick={() => setShowTemplatePreview(false)}
            >
                关闭预览
            </Button>
        </div>
      </Modal>

      {/* Left Sidebar */}
      <div className="w-full md:w-64 flex-shrink-0">
        <div className="bg-white dark:bg-[#161b22] rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm overflow-hidden sticky top-24">
          <div className="p-4 border-b border-gray-100 dark:border-gray-800">
            <h2 className="font-bold text-gray-900 dark:text-white">系统配置</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">管理系统核心功能与参数</p>
          </div>
          <nav className="p-2 space-y-1">
            {menuItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleTabChange(item.id)}
                  className={clsx(
                    "w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-base font-medium transition-all duration-200",
                    isActive 
                      ? "bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 shadow-sm" 
                      : "text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 hover:text-gray-900 dark:hover:text-gray-200"
                  )}
                >
                  <Icon size={18} />
                  <div className="text-left">
                    <div>{item.label}</div>
                  </div>
                </button>
              );
            })}
          </nav>
        </div>
      </div>

      {/* Right Content */}
      <div className="flex-1 min-w-0">
        <div className="bg-white dark:bg-[#161b22] rounded-2xl border border-gray-100 dark:border-gray-800 shadow-sm p-6 md:p-8">
          <div className="mb-8 flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
              <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
                {menuItems.find(i => i.id === activeTab)?.label}
              </h2>
              <p className="text-base text-gray-500 dark:text-gray-400 mt-1">
                {menuItems.find(i => i.id === activeTab)?.description}
              </p>
            </div>
            <div className="inline-flex shrink-0 items-center gap-2 self-start whitespace-nowrap rounded-xl border border-gray-100 bg-gray-50 px-3 py-2 text-sm transition-colors duration-300 dark:border-gray-700 dark:bg-gray-800">
              {saveStatus === 'saved' && (
                  <>
                      <CheckCircle2 className="w-4 h-4 text-green-500" />
                      <span className="text-sm text-gray-600 dark:text-gray-400">已保存</span>
                  </>
              )}
              {saveStatus === 'saving' && (
                  <>
                      <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />
                      <span className="text-sm text-blue-500">保存中...</span>
                  </>
              )}
              {saveStatus === 'unsaved' && (
                  <>
                      <div className="w-2 h-2 rounded-full bg-yellow-500 animate-pulse" />
                      <span className="text-sm text-gray-500">修改中...</span>
                  </>
              )}
              {saveStatus === 'error' && (
                  <>
                      <AlertCircle className="w-4 h-4 text-red-500" />
                      <span className="text-sm text-red-500">保存失败</span>
                  </>
              )}
            </div>
          </div>

          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            {/* 站点设置 */}
            {activeTab === 'site' && (
              <div className="space-y-8">
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <LayoutGrid className="w-5 h-5 text-blue-500" />
                    基本信息
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <Input id="setting-site_name" labelClassName="text-base" helperTextClassName="text-sm"
                      label="站点名称"
                      value={settings['site_name'] || ''}
                      onChange={(e) => handleChange('site_name', e.target.value)}
                      placeholder="我的站点"
                      helperText="用于显示需要站点名称的地方。"
                    />
                    <Input id="setting-site_description" labelClassName="text-base" helperTextClassName="text-sm"
                      label="站点描述"
                      value={settings['site_description'] || ''}
                      onChange={(e) => handleChange('site_description', e.target.value)}
                      placeholder="最佳观影服务"
                      helperText="用于显示需要站点描述的地方。"
                    />
                    <div className="md:col-span-2">
                      <Input id="setting-site_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="站点网址"
                        value={settings['site_url'] || ''}
                        onChange={(e) => handleChange('site_url', e.target.value)}
                        placeholder="https://example.com"
                        helperText="当前网站最新网址，将会在邮件、邀请返利等需要用于网址处体现。"
                      />
                    </div>
                    <Input id="setting-site_contact_email" labelClassName="text-base" helperTextClassName="text-sm"
                      label="联系邮箱"
                      value={settings['site_contact_email'] || ''}
                      onChange={(e) => handleChange('site_contact_email', e.target.value)}
                      placeholder="support@example.com"
                      helperText="用于前台页脚、定价页合作联系等入口。"
                    />
                    <div className="space-y-4 rounded-2xl border border-gray-200 bg-gray-50/70 p-4 dark:border-white/10 dark:bg-white/[0.03] md:col-span-2">
                      <div className="flex items-start gap-3">
                        <Shield className="mt-0.5 h-5 w-5 shrink-0 text-blue-500" aria-hidden="true" />
                        <div>
                          <h4 className="text-base font-semibold text-gray-900 dark:text-white">网站备案展示</h4>
                          <p className="mt-1 text-sm leading-6 text-gray-500 dark:text-gray-400">
                            配置后会在客户前台公共页脚展示对应备案入口；留空的项目不会展示。备案主体、编号和链接请按实际运营主体核验。
                          </p>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                        <Input id="setting-site_icp_record" labelClassName="text-base" helperTextClassName="text-sm"
                          label="ICP备案号"
                          value={settings['site_icp_record'] || ''}
                          onChange={(e) => handleChange('site_icp_record', e.target.value)}
                          placeholder="例如：京ICP备12345678号"
                          helperText="点击后跳转工信部备案查询系统。"
                        />
                        <Input id="setting-site_public_security_record" labelClassName="text-base" helperTextClassName="text-sm"
                          label="公安备案号"
                          value={settings['site_public_security_record'] || ''}
                          onChange={(e) => handleChange('site_public_security_record', e.target.value)}
                          placeholder="例如：京公网安备11010802000000号"
                          helperText="点击后跳转公安备案查询页面。"
                        />
                      </div>
                    </div>
                    <Input id="setting-site_docs_url" labelClassName="text-base" helperTextClassName="text-sm"
                      label="帮助中心链接"
                      value={settings['site_docs_url'] || ''}
                      onChange={(e) => handleChange('site_docs_url', e.target.value)}
                      placeholder="/docs 或 https://docs.example.com"
                      helperText="用于前台导航栏和移动端菜单的帮助中心按钮。"
                    />
                    <Input id="setting-site_media_url" labelClassName="text-base" helperTextClassName="text-sm"
                      label="流媒体入口"
                      value={settings['site_media_url'] || ''}
                      onChange={(e) => handleChange('site_media_url', e.target.value)}
                      placeholder="https://media.example.com 或 /user/help/tutorial"
                        helperText="用于后台配置记录。会员只会看到本站观影入口，真实线路地址仅在服务端解析。"
                    />
                    <div className="space-y-2 md:col-span-2">
                      <label className="block text-base font-medium text-gray-700 dark:text-gray-300">
                        播放线路配置
                      </label>
                      <textarea
                        value={settings['media_lines'] || ''}
                        onChange={(e) => handleChange('media_lines', e.target.value)}
                        rows={5}
                        placeholder={'主线路|https://media.example.com|推荐线路\n备用线路|https://backup.example.com|备用入口'}
                        className="w-full rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-900 outline-none transition focus:border-orange-400/60 focus:ring-2 focus:ring-orange-400/20 dark:border-white/10 dark:bg-white/[0.045] dark:text-white"
                      />
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        每行一条：线路名称 | 地址 | 描述。地址仅供服务端代理使用，会员端只显示线路名称和描述。
                      </p>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">LOGO</label>
                      <div className="flex items-start gap-4">
                        <div className="flex-1 space-y-2">
                          <div className="flex gap-2">
                            <div className="flex-1">
                                <Input id="setting-site_logo" labelClassName="text-base" helperTextClassName="text-sm"
                                    value={settings['site_logo'] || ''}
                                    onChange={(e) => handleChange('site_logo', e.target.value)}
                                    placeholder="/logo.png、/assets/... 或 /uploads/..."
                                />
                            </div>
                            <input 
                              type="file" 
                              ref={fileInputRef} 
                              className="hidden" 
                              accept="image/*"
                              onChange={handleUpload}
                            />
                            <Button
                              variant="secondary"
                              onClick={() => fileInputRef.current?.click()}
                              isLoading={uploading}
                              leftIcon={<Upload size={18} />}
                            >
                              {uploading ? '上传中...' : '上传图片'}
                            </Button>
                          </div>
                          <p className="text-sm text-gray-500 mt-1">支持 JPG、PNG、WEBP 等格式。上传后会自动旋转、居中裁剪为 512×512 PNG，并保存到本地 /uploads。</p>
                        </div>
                        {localImageOrEmpty(settings['site_logo']) && (
                          <div className="w-12 h-12 bg-gray-100 dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 flex items-center justify-center overflow-hidden">
                            <img src={localImageOrEmpty(settings['site_logo'])} alt="Preview" className="w-full h-full object-contain" />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Lock className="w-5 h-5 text-orange-500" />
                    注册与试用
                  </h3>
                  <div className="p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700 space-y-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <label className="block text-base font-bold text-gray-900 dark:text-white">停止新用户注册</label>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">开启后任何人都将无法进行注册。</p>
                      </div>
                      <Switch
                        checked={settings['stop_registration'] === 'true'}
                        onChange={(checked) => handleChange('stop_registration', String(checked))}
                      />
                    </div>

                    <div className="border-t border-gray-200 dark:border-gray-700 my-4"></div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <Select id="setting-trial_plan_id" labelClassName="text-base" helperTextClassName="text-sm"
                        label="注册试用"
                        value={settings['trial_plan_id'] || ''}
                        onChange={(val) => handleChange('trial_plan_id', String(val))}
                        options={[
                            { label: '无试用', value: '' },
                            ...plans.map((plan) => ({ label: `${plan.name} (${plan.duration}天)`, value: plan.id }))
                        ]}
                        helperText="选择需要试用的订阅，如果没有选项请先前往订阅管理添加。"
                      />
                      <Input id="setting-trial_duration" labelClassName="text-base" helperTextClassName="text-sm"
                        label="试用时长 (天)"
                        type="number"
                        value={settings['trial_duration'] || ''}
                        onChange={(e) => handleChange('trial_duration', e.target.value)}
                        placeholder="例如: 1"
                        helperText="如果不填写则默认使用订阅的时长。"
                      />
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <CreditCard className="w-5 h-5 text-green-500" />
                    货币设置
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <Input id="setting-currency_unit" labelClassName="text-base" helperTextClassName="text-sm"
                      label="货币单位"
                      value={settings['currency_unit'] || CURRENCY_UNIT_DEFAULT}
                      onChange={(e) => handleChange('currency_unit', e.target.value)}
                      placeholder={CURRENCY_UNIT_DEFAULT}
                      helperText={`仅用于展示，例如「钱包余额 (${settings['currency_unit'] || CURRENCY_UNIT_DEFAULT})」这类标签。`}
                    />
                    <Input id="setting-currency_symbol" labelClassName="text-base" helperTextClassName="text-sm"
                      label="货币符号"
                      value={settings['currency_symbol'] || CURRENCY_SYMBOL_DEFAULT}
                      onChange={(e) => handleChange('currency_symbol', e.target.value)}
                      placeholder={CURRENCY_SYMBOL_DEFAULT}
                      helperText="仅用于展示。影响余额、佣金、套餐价与卡密面值；易支付网关实收金额始终按人民币 ¥ 显示，不跟随此项。"
                    />
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Globe className="w-5 h-5 text-purple-500" />
                    社交链接
                  </h3>
                  <div className="grid grid-cols-1 gap-4">
                    {/* Telegram */}
                    <div className="flex items-center gap-4 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                      <div className="flex-1">
                        <Input id="setting-social_telegram" labelClassName="text-base" helperTextClassName="text-sm"
                            label="Telegram 群组"
                            value={settings['social_telegram'] || ''}
                            onChange={(e) => handleChange('social_telegram', e.target.value)}
                            placeholder="https://t.me/..."
                        />
                      </div>
                      <div className="flex flex-col items-center gap-2 pt-6">
                         <Switch
                            checked={settings['social_telegram_enabled'] === 'true'}
                            onChange={(checked) => handleChange('social_telegram_enabled', String(checked))}
                         />
                        <span className="text-sm text-gray-500">启用</span>
                      </div>
                    </div>

                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* Upstream API config now lives in the dedicated API tab */}
              </div>
            )}

            {/* Upstream API Settings */}
            {activeTab === 'uhd_api' && (
              <div className="space-y-8">
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Server className="w-5 h-5 text-green-500" />
                    核心接口配置
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <Input id="setting-uhd_api_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="API 接口地址 (Base URL)"
                        value={apiSettings.uhd_api_url}
                        onChange={(e) => handleApiChange('uhd_api_url', e.target.value)}
                        placeholder="https://api.example.com/api/v1"
                        success={urlCheckStatus.api.status === 'success'}
                        error={urlCheckStatus.api.status === 'error' ? (urlCheckStatus.api.error || '连接超时') : undefined}
                        helperText={
                            urlCheckStatus.api.status === 'success' 
                            ? <span className="text-green-500 flex items-center gap-1">连接正常 延迟: {urlCheckStatus.api.latency}ms</span> 
                            : urlCheckStatus.api.status === 'checking'
                            ? <span className="text-gray-400 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> 检测中...</span>
                            : "系统所有 API 请求的基础地址，请确保地址正确且可访问。"
                        }
                    />
                    <Input id="setting-uhd_traffic_api_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="独立流量查询接口 (Base URL)"
                        value={apiSettings.uhd_traffic_api_url}
                        onChange={(e) => handleApiChange('uhd_traffic_api_url', e.target.value)}
                        placeholder="https://media-api.example.com/api/v1"
                        success={urlCheckStatus.traffic.status === 'success'}
                        error={urlCheckStatus.traffic.status === 'error' ? (urlCheckStatus.traffic.error || '连接超时') : undefined}
                        helperText={
                            urlCheckStatus.traffic.status === 'success' 
                            ? <span className="text-green-500 flex items-center gap-1">连接正常 延迟: {urlCheckStatus.traffic.latency}ms</span> 
                            : urlCheckStatus.traffic.status === 'checking'
                            ? <span className="text-gray-400 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> 检测中...</span>
                            : "用于查询用户流量的独立接口地址。"
                        }
                    />
                    <Input id="setting-uhd_username" labelClassName="text-base" helperTextClassName="text-sm"
                      label="上游合作账号"
                      value={apiSettings.uhd_username}
                      onChange={(e) => handleApiChange('uhd_username', e.target.value)}
                      placeholder="上游登录账号"
                    />
                    <Input id="setting-uhd_password" labelClassName="text-base" helperTextClassName="text-sm"
                      label="上游合作密码"
                      value={apiSettings.uhd_password}
                      onChange={(e) => handleApiChange('uhd_password', e.target.value)}
                      placeholder="上游登录密码"
                    />
                    <Input id="setting-uhd_admin_id" labelClassName="text-base" helperTextClassName="text-sm"
                      label="上游合作账号 ID"
                      value={apiSettings.uhd_admin_id}
                      onChange={(e) => handleApiChange('uhd_admin_id', e.target.value)}
                      placeholder="例如: 01K96X5VXR..."
                    />
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Activity className="w-5 h-5 text-blue-500" />
                    当前系统 API 列表
                  </h3>
                  <div className="admin-api-preview bg-gray-900 rounded-xl overflow-hidden border border-gray-800">
                    <div className="px-4 py-3 border-b border-gray-800 bg-gray-900/50 flex items-center justify-between">
                        <span className="text-sm font-mono text-gray-400">Base URL: {apiSettings.uhd_api_url || 'https://api.example.com/api/v1'}</span>
                        <span className="text-sm px-2 py-0.5 rounded bg-green-900/30 text-green-400 border border-green-900">Active</span>
                    </div>
                    <div className="p-4 space-y-3 font-mono text-base">
                        <div className="flex items-start gap-4">
                            <span className="text-yellow-400 w-16 shrink-0 font-bold">POST</span>
                            <span className="text-gray-300 break-all">{apiSettings.uhd_api_url || ''}/auth/login</span>
                            <span className="text-gray-300 ml-auto shrink-0"># 登录获取 Token</span>
                        </div>
                        <div className="flex items-start gap-4">
                            <span className="text-blue-400 w-16 shrink-0 font-bold">GET</span>
                            <span className="text-gray-300 break-all">{apiSettings.uhd_api_url || ''}/owner/member</span>
                            <span className="text-gray-300 ml-auto shrink-0"># 获取下级用户列表</span>
                        </div>
                        <div className="flex items-start gap-4">
                            <span className="text-yellow-400 w-16 shrink-0 font-bold">POST</span>
                            <span className="text-gray-300 break-all">{apiSettings.uhd_api_url || ''}/owner/member</span>
                            <span className="text-gray-300 ml-auto shrink-0"># 创建新下级用户</span>
                        </div>
                        <div className="flex items-start gap-4">
                            <span className="text-purple-400 w-16 shrink-0 font-bold">PUT</span>
                            <span className="text-gray-300 break-all">{apiSettings.uhd_api_url || ''}/owner/member/{'{id}'}</span>
                            <span className="text-gray-300 ml-auto shrink-0"># 更新下级用户信息/续期</span>
                        </div>
                        <div className="flex items-start gap-4">
                            <span className="text-red-400 w-16 shrink-0 font-bold">DELETE</span>
                            <span className="text-gray-300 break-all">{apiSettings.uhd_api_url || ''}/owner/member/{'{id}'}</span>
                            <span className="text-gray-300 ml-auto shrink-0"># 删除下级用户</span>
                        </div>
                        <div className="flex items-start gap-4">
                            <span className="text-blue-400 w-16 shrink-0 font-bold">GET</span>
                            <span className="text-gray-300 break-all">{apiSettings.uhd_traffic_api_url || 'https://media-api.example.com/api/v1'}/user/traffic</span>
                            <span className="text-gray-300 ml-auto shrink-0"># 独立流量查询接口</span>
                        </div>
                    </div>
                  </div>
                  <p className="text-sm text-gray-500">
                    注：以上列表展示了当前系统正在使用的所有上游媒体 API 接口。修改上方的 &quot;API 接口地址&quot; 将会自动应用到所有使用 Base URL 的接口。
                  </p>
                </section>
              </div>
            )}

            {/* 安全设置 */}
            {activeTab === 'security' && (
              <div className="space-y-8">
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Shield className="w-5 h-5 text-blue-500" />
                    注册安全
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">邮箱验证</div>
                        <div className="text-sm text-gray-500 mt-1">开启后将会强制要求用户购买完订阅后邮箱验证。</div>
                      </div>
                      <Switch
                        checked={settings['email_verification_required'] === 'true'}
                        onChange={(checked) => handleChange('email_verification_required', String(checked))}
                      />
                    </div>

                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">Gmail多别名限制</div>
                        <div className="text-sm text-gray-500 mt-1">开启后Gmail多别名将无法注册。</div>
                      </div>
                      <Switch
                        checked={settings['block_gmail_aliases'] === 'true'}
                        onChange={(checked) => handleChange('block_gmail_aliases', String(checked))}
                      />
                    </div>

                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">邮箱验证码</div>
                        <div className="text-sm text-gray-500 mt-1">开启后用户购买完订阅后需要绑定邮箱时通过验证码验证。</div>
                      </div>
                      <Switch
                        checked={settings['enable_email_captcha'] === 'true'}
                        onChange={(checked) => handleChange('enable_email_captcha', String(checked))}
                      />
                    </div>

                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">邮箱后缀白名单</div>
                        <div className="text-sm text-gray-500 mt-1">开启后在名单中的邮箱后缀才允许进行注册。</div>
                      </div>
                      <Switch
                        checked={settings['enable_email_whitelist'] === 'true'}
                        onChange={(checked) => handleChange('enable_email_whitelist', String(checked))}
                      />
                    </div>

                    <div className="md:col-span-2">
                        <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">允许的邮箱后缀</label>
                        <textarea
                          rows={3}
                          value={settings['email_whitelist_domains'] || ''}
                          onChange={(e) => handleChange('email_whitelist_domains', e.target.value)}
                          className="w-full px-4 py-2.5 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all font-mono text-base"
                          placeholder="gmail.com, outlook.com"
                        />
                        <p className="text-sm text-gray-500 mt-1">输入允许的邮箱后缀，使用英文逗号分隔。</p>
                        {/* 空名单是能把注册整体打死的配置陷阱：服务端按"名单里才允许"
                            fail closed 执行，所以这里必须显式说清后果，而不是让运营
                            以为"留空=不限制"。 */}
                        {settings['enable_email_whitelist'] === 'true' &&
                          !(settings['email_whitelist_domains'] || '').trim() && (
                            <p className="text-sm text-red-600 dark:text-red-400 mt-2 flex items-start gap-1.5">
                              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                              <span>邮箱后缀白名单已开启，但允许的邮箱后缀为空。此时任何邮箱都无法注册，请先填写至少一个后缀。</span>
                            </p>
                          )}
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Lock className="w-5 h-5 text-orange-500" />
                    访问控制
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                     <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">安全模式</div>
                        <div className="text-sm text-gray-500 mt-1">开启后除了站点URL以外的绑定本站点的域名访问都将会被403。</div>
                      </div>
                      <Switch
                        checked={settings['safe_mode'] === 'true'}
                        onChange={(checked) => handleChange('safe_mode', String(checked))}
                      />
                    </div>

                    <div>
                      <div className="p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm h-full flex flex-col justify-center">
                          <Input id="setting-admin_path" labelClassName="text-base" helperTextClassName="text-sm"
                            label="后台路径"
                            value={settings['admin_path'] || 'admin'}
                            onChange={(e) => handleChange('admin_path', e.target.value)}
                            placeholder="admin"
                            helperText="修改后将会改变原有的admin路径。"
                          />
                      </div>
                    </div>

                    <div
                      data-testid="team-management-setting"
                      className="md:col-span-2 flex items-center justify-between gap-4 p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm"
                    >
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">上游下级用户同步兼容</div>
                        <div className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                          仅控制旧上游下级用户同步接口；代理商权限由权限模板和代理商状态控制。
                        </div>
                      </div>
                      <Switch
                        checked={settings['team_management_enabled'] !== 'false'}
                        onChange={(checked) => handleChange('team_management_enabled', String(checked))}
                      />
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Ban className="w-5 h-5 text-red-500" />
                    频率限制
                  </h3>
                  <div className="space-y-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    {/* IP Limit */}
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <div>
                                <div className="text-base font-medium text-gray-900 dark:text-white">IP注册限制</div>
                                <div className="text-sm text-gray-500 mt-1">开启后将限制同一IP的注册次数。</div>
                            </div>
                            <Switch
                                checked={settings['enable_ip_register_limit'] === 'true'}
                                onChange={(checked) => handleChange('enable_ip_register_limit', String(checked))}
                            />
                        </div>
                        {settings['enable_ip_register_limit'] === 'true' && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl animate-in fade-in zoom-in-95 duration-200">
                                <Input id="setting-ip_register_limit_count" labelClassName="text-base" helperTextClassName="text-sm"
                                    label="注册次数"
                                    type="number"
                                    value={settings['ip_register_limit_count'] || '3'}
                                    onChange={(e) => handleChange('ip_register_limit_count', e.target.value)}
                                    helperText="同一IP允许的最大注册次数"
                                />
                                <Input id="setting-ip_register_limit_duration" labelClassName="text-base" helperTextClassName="text-sm"
                                    label="限制时长 (分钟)"
                                    type="number"
                                    value={settings['ip_register_limit_duration'] || '60'}
                                    onChange={(e) => handleChange('ip_register_limit_duration', e.target.value)}
                                    helperText="注册限制的持续时间"
                                />
                            </div>
                        )}
                    </div>

                    <div className="border-t border-gray-200 dark:border-gray-700"></div>

                    {/* Password Limit */}
                    <div className="space-y-4">
                        <div className="flex items-center justify-between">
                            <div>
                                <div className="text-base font-medium text-gray-900 dark:text-white">密码尝试限制</div>
                                <div className="text-sm text-gray-500 mt-1">开启后将限制密码尝试次数。</div>
                            </div>
                            <Switch
                                checked={settings['enable_login_attempt_limit'] === 'true'}
                                onChange={(checked) => handleChange('enable_login_attempt_limit', String(checked))}
                            />
                        </div>
                        {settings['enable_login_attempt_limit'] === 'true' && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl animate-in fade-in zoom-in-95 duration-200">
                                <Input id="setting-login_attempt_limit_count" labelClassName="text-base" helperTextClassName="text-sm"
                                    label="尝试次数"
                                    type="number"
                                    value={settings['login_attempt_limit_count'] || '5'}
                                    onChange={(e) => handleChange('login_attempt_limit_count', e.target.value)}
                                    helperText="允许的最大密码尝试次数"
                                />
                                <Input id="setting-login_attempt_lockout_duration" labelClassName="text-base" helperTextClassName="text-sm"
                                    label="锁定时长 (分钟)"
                                    type="number"
                                    value={settings['login_attempt_lockout_duration'] || '30'}
                                    onChange={(e) => handleChange('login_attempt_lockout_duration', e.target.value)}
                                    helperText="账户锁定的持续时间"
                                />
                            </div>
                        )}
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* 订阅设置 */}
            {activeTab === 'subscription' && (
              <div className="space-y-8">
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <RefreshCw className="w-5 h-5 text-purple-500" />
                    订阅规则
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">允许用户更改订阅</div>
                        <div className="text-sm text-gray-500 mt-1">开启后用户将会可以对订阅计划进行变更。</div>
                      </div>
                      {/* 缺行 = 开：与 lib/payment/subscription-policy.ts 的判定一致。
                          渲染成 `=== 'true'` 会让没保存过这两个键的库显示"关"、
                          服务端却照常允许变更 —— 反向的谎言开关。 */}
                      <Switch
                        checked={settings['allow_subscription_change'] !== 'false'}
                        onChange={(checked) => handleChange('allow_subscription_change', String(checked))}
                      />
                    </div>

                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">开启折抵方案</div>
                        <div className="text-sm text-gray-500 mt-1">开启后用户更换订阅将会由系统对原有订阅进行剩余流量、剩余时长结合折抵</div>
                      </div>
                      {/* 同上：缺行 = 开（接线之前的既有行为就是折抵）。 */}
                      <Switch
                        checked={settings['enable_proration'] !== 'false'}
                        onChange={(checked) => handleChange('enable_proration', String(checked))}
                      />
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Zap className="w-5 h-5 text-yellow-500" />
                    事件触发
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <Select id="setting-event_new_subscription" labelClassName="text-base" helperTextClassName="text-sm"
                        label="当订阅新购时触发事件"
                        value={settings['event_new_subscription'] || 'none'}
                        onChange={(val) => handleChange('event_new_subscription', String(val))}
                        options={[
                            { label: '不执行任何动作', value: 'none' },
                            { label: '重置用户流量', value: 'reset_traffic' }
                        ]}
                        helperText="新购订阅完成时将触发该任务。"
                    />
                    <Select id="setting-event_renew_subscription" labelClassName="text-base" helperTextClassName="text-sm"
                        label="当订阅续费时触发事件"
                        value={settings['event_renew_subscription'] || 'none'}
                        onChange={(val) => handleChange('event_renew_subscription', String(val))}
                        options={[
                            { label: '不执行任何动作', value: 'none' },
                            { label: '重置用户流量', value: 'reset_traffic' }
                        ]}
                        helperText="续费订阅完成时将触发该任务。"
                    />
                    <Select id="setting-event_change_subscription" labelClassName="text-base" helperTextClassName="text-sm"
                        label="当订阅变更时触发事件"
                        value={settings['event_change_subscription'] || 'none'}
                        onChange={(val) => handleChange('event_change_subscription', String(val))}
                        options={[
                            { label: '不执行任何动作', value: 'none' },
                            { label: '重置用户流量', value: 'reset_traffic' }
                        ]}
                        helperText="变更订阅完成时将触发该任务。"
                    />
                  </div>
                </section>
              </div>
            )}

            {/* 邀请&佣金设置 */}
            {activeTab === 'invite' && (
              <div className="space-y-8">
                {/* Section 1: Invite & Commission */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Gift className="w-5 h-5 text-pink-500" />
                    邀请与佣金
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    
                    {/* Force Invite - Toggle */}
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">开启强制邀请</div>
                        <div className="text-sm text-gray-500 mt-1">开启后只有被邀请的用户才可以进行注册。</div>
                      </div>
                      <Switch
                        checked={settings['enable_force_invite'] === 'true'}
                        onChange={(checked) => handleChange('enable_force_invite', String(checked))}
                      />
                    </div>

                    {/* First Time Only - Toggle */}
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">佣金仅首次发放</div>
                        <div className="text-sm text-gray-500 mt-1">开启后被邀请人首次支付时才会产生佣金，可以在用户管理对用户进行单独配置。</div>
                      </div>
                      <Switch
                        checked={settings['commission_first_time_only'] === 'true'}
                        onChange={(checked) => handleChange('commission_first_time_only', String(checked))}
                      />
                    </div>

                    {/* Commission Rate - Input */}
                    <div className="md:col-span-2">
                        <Input id="setting-invite_commission_rate" labelClassName="text-base" helperTextClassName="text-sm"
                            label="邀请佣金百分比"
                            type="number"
                            value={settings['invite_commission_rate'] || '0'}
                            onChange={(e) => handleChange('invite_commission_rate', e.target.value)}
                            placeholder="10"
                            rightIcon={<Percent className="w-4 h-4" />}
                            helperText="默认全局的佣金分配比例，你可以在用户管理单独配置单个比例。设为 0 表示不产生佣金。"
                        />
                    </div>

                    {/* Commission Scope - Select */}
                    <div className="md:col-span-2">
                        <Select id="setting-commission_scope" labelClassName="text-base" helperTextClassName="text-sm"
                            label="佣金计算范围"
                            value={settings['commission_scope'] || 'consumption'}
                            onChange={(val) => handleChange('commission_scope', String(val))}
                            options={[
                                { label: '仅消费订单（套餐购买 / 切换 / 流量包）', value: 'consumption' },
                                { label: '仅充值订单（按到账本金计算）', value: 'recharge' },
                                { label: '充值与消费都计算（注意重复计费风险）', value: 'both' },
                            ]}
                            helperText="推荐「仅消费订单」：充值本金先进入余额，之后购买套餐时再返佣，避免同一笔钱被计算两次。"
                        />
                    </div>
                  </div>
                </section>
                
                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* Section 2: Withdraw */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Wallet className="w-5 h-5 text-orange-500" />
                    提现设置
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    
                    {/* Disable Withdraw - Toggle */}
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm md:col-span-2">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">关闭提现功能</div>
                        <div className="text-sm text-gray-500 mt-1">关闭后将禁止用户申请提现，且邀请佣金将会直接进入用户余额。</div>
                      </div>
                      <Switch
                        checked={settings['disable_withdraw'] === 'true'}
                        onChange={(checked) => handleChange('disable_withdraw', String(checked))}
                      />
                    </div>

                    {/* Withdraw Threshold - Input */}
                    <Input id="setting-withdraw_threshold" labelClassName="text-base" helperTextClassName="text-sm"
                        label="提现单申请门槛 (元)"
                        type="number"
                        value={settings['withdraw_threshold'] || '100'}
                        onChange={(e) => handleChange('withdraw_threshold', e.target.value)}
                        placeholder="100"
                        helperText="小于门槛金额的提现单将不会被提交。"
                    />

                    {/* Withdraw Methods - Input */}
                    <Input id="setting-withdraw_methods" labelClassName="text-base" helperTextClassName="text-sm"
                        label="提现方式"
                        value={settings['withdraw_methods'] || 'USDT, Alipay'}
                        onChange={(e) => handleChange('withdraw_methods', e.target.value)}
                        placeholder="USDT, Alipay"
                        helperText="可以支持的提现方式，多个用逗号分隔。"
                    />
                  </div>
                </section>
              </div>
            )}

            {/* 邮箱设置 */}
            {activeTab === 'email' && (
              <div className="space-y-8">
                {/* SMTP Server Config */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <LayoutGrid className="w-5 h-5 text-blue-500" />
                    SMTP 服务器配置
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <Input id="setting-smtp_host" labelClassName="text-base" helperTextClassName="text-sm"
                      label="SMTP 主机"
                      value={settings['smtp_host'] || ''}
                      onChange={(e) => handleChange('smtp_host', e.target.value)}
                      placeholder="smtp.gmail.com"
                      helperText="SMTP 服务器地址"
                    />
                    <Input id="setting-smtp_port" labelClassName="text-base" helperTextClassName="text-sm"
                      label="SMTP 端口"
                      value={settings['smtp_port'] || ''}
                      onChange={(e) => handleChange('smtp_port', e.target.value)}
                      placeholder="465"
                      helperText="常用端口：25, 465, 587"
                    />
                    <Select id="setting-smtp_encryption" labelClassName="text-base" helperTextClassName="text-sm"
                        label="加密方式"
                        value={settings['smtp_encryption'] || 'ssl'}
                        onChange={(val) => handleChange('smtp_encryption', String(val))}
                        options={[
                            { label: '无', value: 'none' },
                            { label: 'SSL/TLS', value: 'ssl' },
                            { label: 'STARTTLS', value: 'starttls' }
                        ]}
                        helperText="邮件传输加密方式"
                    />
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* Authentication Config */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Shield className="w-5 h-5 text-green-500" />
                    SMTP 认证信息
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <Input id="setting-smtp_user" labelClassName="text-base" helperTextClassName="text-sm"
                      label="SMTP 用户名"
                      value={settings['smtp_user'] || ''}
                      onChange={(e) => handleChange('smtp_user', e.target.value)}
                      placeholder="admin@example.com"
                      helperText="SMTP 认证用户名"
                    />
                    <Input id="setting-smtp_pass" labelClassName="text-base" helperTextClassName="text-sm"
                      label="SMTP 密码"
                      type="password"
                      value={settings['smtp_pass'] || ''}
                      onChange={(e) => handleChange('smtp_pass', e.target.value)}
                      helperText="SMTP 认证密码或应用专用密码"
                    />
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* Sender & Template */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Mail className="w-5 h-5 text-purple-500" />
                    发件与模板
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <Input id="setting-smtp_from_email" labelClassName="text-base" helperTextClassName="text-sm"
                      label="发件人地址"
                      value={settings['smtp_from_email'] || ''}
                      onChange={(e) => handleChange('smtp_from_email', e.target.value)}
                      placeholder="noreply@example.com"
                      helperText="邮件中显示的发件人邮箱地址"
                    />
                    <div>
                      <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">邮件模板风格</label>
                      <div className="flex gap-2">
                          <div className="flex-1">
                            <Select id="setting-email_template_theme" labelClassName="text-base" helperTextClassName="text-sm"
                                value={settings['email_template_theme'] || 'modern'}
                                onChange={(val) => {
                                    handleChange('email_template_theme', String(val));
                                    setPreviewTemplateTheme(String(val));
                                }}
                                options={[
                                    { label: '现代简约 (Modern)', value: 'modern' },
                                    { label: '经典商务 (Classic)', value: 'classic' },
                                    { label: '暗黑极客 (Dark Mode)', value: 'dark' }
                                ]}
                            />
                          </div>
                          <Button
                              variant="secondary"
                              onClick={() => {
                                  setPreviewTemplateTheme(settings['email_template_theme'] || 'modern');
                                  setShowTemplatePreview(true);
                              }}
                          >
                              预览
                          </Button>
                      </div>
                      <p className="text-sm text-gray-500 mt-1">选择系统发送邮件时的样式模板</p>
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* Notifications & Test */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Bell className="w-5 h-5 text-orange-500" />
                    通知与测试
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    
                    {/* Email Alerts Toggle */}
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm md:col-span-2">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">邮件提醒功能</div>
                        <div className="text-sm text-gray-500 mt-1">开启后用户订阅即将到期（7天内）或流量不足（低于20%）时会收到邮件通知。</div>
                      </div>
                      <Switch
                        checked={settings['enable_email_alerts'] === 'true'}
                        onChange={(checked) => handleChange('enable_email_alerts', String(checked))}
                      />
                    </div>

                    {/* Test Email Button */}
                    <div className="md:col-span-2">
                        <Button
                            className="w-full"
                            onClick={() => setShowTestEmailModal(true)}
                            leftIcon={<Send className="w-4 h-4" />}
                        >
                            发送测试邮件
                        </Button>
                        <p className="text-sm text-center text-gray-500 mt-2">保存配置后，点击此处测试邮件发送是否正常</p>
                    </div>

                    {/* 手动跑一次自动提醒：定时任务是小时级的，开关刚打开时不该干等 */}
                    <div className="md:col-span-2">
                        <Button
                            variant="secondary"
                            className="w-full"
                            onClick={handleEmailAlertScan}
                            leftIcon={<Bell className="w-4 h-4" />}
                        >
                            立即扫描邮件提醒
                        </Button>
                        <p className="text-sm text-center text-gray-500 mt-2">
                          按上方开关与通知中心的模板，立刻跑一次到期（7 天内）/ 流量不足（低于 20%）提醒；
                          自动任务本身每小时执行一次，同一用户在静默期内不会重复收到。
                        </p>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* Telegram设置 */}
            {activeTab === 'telegram' && (
              <div className="space-y-8">
                {/* 1. Basic Configuration */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Zap className="w-5 h-5 text-blue-500" />
                    机器人基础配置
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    <div className="md:col-span-2">
                      <Input id="setting-tg_bot_token" labelClassName="text-base" helperTextClassName="text-sm"
                        label="机器人令牌 (Bot Token)"
                        value={settings['tg_bot_token'] || ''}
                        onChange={(e) => handleChange('tg_bot_token', e.target.value)}
                        placeholder="123456789:ABCdefGHIjklMNOpqRstUVwxYz"
                        helperText="请从 @BotFather 获取机器人令牌。"
                        className="font-mono"
                      />
                    </div>

                    <Input id="setting-tg_bot_username" labelClassName="text-base" helperTextClassName="text-sm"
                        label="机器人用户名 (Bot Username)"
                        value={settings['tg_bot_username'] || ''}
                        onChange={(e) => handleChange('tg_bot_username', e.target.value)}
                        placeholder="your_bot"
                        helperText="用于生成用户绑定深链 https://t.me/<用户名>?start=bind...，不填则「添加 Telegram」不可用。"
                    />

                    <Input id="setting-tg_api_base" labelClassName="text-base" helperTextClassName="text-sm"
                        label="Bot API 地址 (API Base)"
                        value={settings['tg_api_base'] || ''}
                        onChange={(e) => handleChange('tg_api_base', e.target.value)}
                        placeholder="https://api.telegram.org"
                        helperText="api.telegram.org 不可直连时填自建代理地址，发消息与设置 Webhook 都会走这里。"
                        className="font-mono"
                    />

                    <Input id="setting-tg_webhook_secret" labelClassName="text-base" helperTextClassName="text-sm"
                        label="Webhook 密钥 (Secret Token)"
                        value={settings['tg_webhook_secret'] || ''}
                        onChange={(e) => handleChange('tg_webhook_secret', e.target.value)}
                        placeholder="留空表示不校验"
                        helperText="设置 Webhook 时会一并下发，回调请求头 X-Telegram-Bot-Api-Secret-Token 不匹配的更新会被直接拒绝。"
                        className="font-mono"
                    />

                    <Input id="setting-tg_admin_chat_id" labelClassName="text-base" helperTextClassName="text-sm"
                        label="管理员 ID (Admin ID)"
                        value={settings['tg_admin_chat_id'] || ''}
                        onChange={(e) => handleChange('tg_admin_chat_id', e.target.value)}
                        placeholder="12345678"
                        helperText="管理员的 Chat ID，用于接收系统通知及提现请求。"
                    />

                    <div>
                      <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">Webhook 设置</label>
                      <div className="flex gap-2 items-center">
                          <Button
                            className="flex-1"
                            onClick={() => handleTelegramWebhook('set')}
                            leftIcon={<LinkIcon className="w-4 h-4" />}
                          >
                            设置 Webhook
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => handleTelegramWebhook('delete')}
                          >
                            移除
                          </Button>
                      </div>
                      <p className="text-sm text-gray-500 mt-1">设置 Webhook 后机器人才能接收用户消息。</p>
                    </div>

                    <div>
                      <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">连通性测试</label>
                      <div className="flex gap-2 items-center">
                          <Button
                            className="flex-1"
                            onClick={() => handleTelegramTest('test')}
                            leftIcon={<Send className="w-4 h-4" />}
                          >
                            发送测试消息
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => handleTelegramTest('sweep')}
                          >
                            立即扫描提醒
                          </Button>
                      </div>
                      <p className="text-sm text-gray-500 mt-1">
                        测试消息发往管理员 ID；「立即扫描」按下方用户通知开关跑一次到期 / 流量提醒（定时任务本身是每小时一次）。
                      </p>
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* 2. Community & Binding */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Globe className="w-5 h-5 text-green-500" />
                    社区与绑定引导
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    
                    {/* Enable Binding Guide Toggle */}
                    <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl shadow-sm md:col-span-2">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">启用 Telegram 绑定引导</div>
                        <div className="text-sm text-gray-500 mt-1">开启后将在用户端显示Telegram绑定引导，帮助用户绑定Telegram账户以接收通知。</div>
                      </div>
                      <Switch
                        checked={settings['enable_tg_bind_guide'] === 'true'}
                        onChange={(checked) => handleChange('enable_tg_bind_guide', String(checked))}
                      />
                    </div>

                    <Input id="setting-tg_group_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="群组链接 (Group Link)"
                        value={settings['tg_group_url'] || ''}
                        onChange={(e) => handleChange('tg_group_url', e.target.value)}
                        placeholder="https://t.me/your_group"
                        leftIcon={<MessageSquare className="w-4 h-4" />}
                        helperText="填写后将在用户端显示，用于加入官方群组。"
                    />

                    <Input id="setting-tg_channel_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="频道链接 (Channel Link)"
                        value={settings['tg_channel_url'] || ''}
                        onChange={(e) => handleChange('tg_channel_url', e.target.value)}
                        placeholder="https://t.me/your_channel"
                        leftIcon={<Radio className="w-4 h-4" />}
                        helperText="用于发布公告或通知。"
                    />
                    <Input id="setting-tg_support_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="客服 Bot / 在线联系链接"
                        value={settings['tg_support_url'] || ''}
                        onChange={(e) => handleChange('tg_support_url', e.target.value)}
                        placeholder="https://t.me/your_support_bot"
                        leftIcon={<MessageSquare className="w-4 h-4" />}
                        helperText="用于前台社区菜单、客服中心和定价页联系按钮。"
                    />
                    <Input id="setting-tg_official_bot_url" labelClassName="text-base" helperTextClassName="text-sm"
                        label="官方机器人链接 (Official Bot Link)"
                        value={settings['tg_official_bot_url'] || ''}
                        onChange={(e) => handleChange('tg_official_bot_url', e.target.value)}
                        placeholder="https://t.me/your_official_bot"
                        leftIcon={<Bot className="w-4 h-4" />}
                        helperText="用于前台社区菜单的官方机器人入口；留空则不显示。"
                    />
                    <Input id="setting-contact_wechat" labelClassName="text-base" helperTextClassName="text-sm"
                        label="微信客服"
                        value={settings['contact_wechat'] || ''}
                        onChange={(e) => handleChange('contact_wechat', e.target.value)}
                        placeholder="微信号、二维码说明或客服链接"
                        leftIcon={<MessageSquare className="w-4 h-4" />}
                        helperText="会显示在 Bot 联系方式、页脚和客服入口中。"
                    />
                    <Input id="setting-contact_other" labelClassName="text-base" helperTextClassName="text-sm"
                        label="其他联系方式"
                        value={settings['contact_other'] || ''}
                        onChange={(e) => handleChange('contact_other', e.target.value)}
                        placeholder="QQ、WhatsApp、电话等"
                        leftIcon={<MessageSquare className="w-4 h-4" />}
                        helperText="支持自定义文字；请勿填入上游品牌或内部地址。"
                    />
                    <Input id="setting-contact_email" labelClassName="text-base" helperTextClassName="text-sm"
                        label="客服邮箱"
                        value={settings['contact_email'] || settings['site_contact_email'] || ''}
                        onChange={(e) => handleChange('contact_email', e.target.value)}
                        placeholder="support@example.com"
                        helperText="Bot 联系方式优先使用此邮箱。"
                    />
                    <div className="md:col-span-2 rounded-xl border border-blue-200/70 bg-blue-50/60 p-4 text-sm text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/20 dark:text-blue-200">
                      联系方式、群组和频道都只会输出你在这里配置的白标内容。Bot Token、Webhook 密钥和管理员 Chat ID 保持服务端私有，不会出现在公开配置接口。
                    </div>
                    <div className="md:col-span-2 flex items-center justify-between rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
                      <div>
                        <div className="text-base font-medium text-gray-900 dark:text-white">新片源群组自动播报</div>
                        <div className="text-sm text-gray-500 dark:text-gray-400">媒体库导入或后台发布新内容时，向下方配置的群组/频道发送白标片源介绍。</div>
                      </div>
                      <Switch checked={settings['tg_broadcast_enabled'] === 'true'} onChange={(checked) => handleChange('tg_broadcast_enabled', String(checked))} />
                    </div>
                    <div className="md:col-span-2">
                      <label className="mb-2 block text-base font-medium text-gray-700 dark:text-gray-300">播报群组 / 频道</label>
                      <textarea
                        rows={3}
                        value={settings['tg_broadcast_targets'] || ''}
                        onChange={(e) => handleChange('tg_broadcast_targets', e.target.value)}
                        placeholder={'每行一个 Chat ID，例如 -1001234567890\n也支持 JSON：[{"chatId":"-100...","title":"资源群"}]'}
                        className="w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-400/20 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                      />
                      <p className="mt-1 text-sm text-gray-500">Bot 必须已经加入群组并具有发消息权限。Chat ID 仅保存到服务端，不会下发到用户端。</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:col-span-2">
                      <Input id="setting-tg_broadcast_max_attempts" labelClassName="text-base" helperTextClassName="text-sm"
                        label="失败重试次数"
                        value={settings['tg_broadcast_max_attempts'] || '3'}
                        onChange={(e) => handleChange('tg_broadcast_max_attempts', e.target.value)}
                        placeholder="3"
                        helperText="每个群组/频道单条片源最多尝试 1–5 次。"
                        type="number"
                      />
                      <Input id="setting-tg_broadcast_retry_seconds" labelClassName="text-base" helperTextClassName="text-sm"
                        label="重试退避秒数"
                        value={settings['tg_broadcast_retry_seconds'] || '1'}
                        onChange={(e) => handleChange('tg_broadcast_retry_seconds', e.target.value)}
                        placeholder="1"
                        helperText="失败后按指数退避；可设为 0 方便本地测试。"
                        type="number"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="mb-2 block text-base font-medium text-gray-700 dark:text-gray-300">片源播报模板</label>
                      <textarea
                        rows={4}
                        value={settings['tg_broadcast_template'] || '🎬 {title}\n类型：{type}\n年份：{year}\n评分：{rating}\n上映：{release_date}\n{description}\n▶️ 播放：{play_url}'}
                        onChange={(e) => handleChange('tg_broadcast_template', e.target.value)}
                        className="w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-400/20 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                      />
                      <p className="mt-1 text-sm text-gray-500">支持 title、type、year、rating、release_date、description、poster_url、fanart_url、play_url、site_url 变量。</p>
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* 3. Bot Features & Commands (Visualized) */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Command className="w-5 h-5 text-purple-500" />
                    指令交互与菜单配置
                  </h3>
                  
                  <div className="flex flex-col lg:flex-row gap-6">
                    {/* Configuration Panel */}
                    <div className="flex-1 space-y-6">
                        <div className="p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700 space-y-4">
                            <h4 className="font-medium text-gray-900 dark:text-white">菜单功能开关</h4>
                            
                            <div className="space-y-3">
                                <div className="flex items-center justify-between p-3 bg-white dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700">
                                    <div className="flex items-center gap-3">
                                        <div className="w-8 h-8 rounded-lg bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center text-blue-600 dark:text-blue-400">
                                            <User className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <div className="text-base font-medium text-gray-900 dark:text-white">账户信息查询</div>
                                            <div className="text-sm text-gray-500">允许用户查询流量、时长、套餐信息</div>
                                        </div>
                                    </div>
                                    <Switch
                                        checked={settings['tg_cmd_info_enabled'] !== 'false'}
                                        onChange={(checked) => handleChange('tg_cmd_info_enabled', String(checked))}
                                    />
                                </div>

                                <div className="flex items-center justify-between p-3 bg-white dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700">
                                    <div className="flex items-center gap-3">
                                        <div className="w-8 h-8 rounded-lg bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center text-purple-600 dark:text-purple-400">
                                            <Share2 className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <div className="text-base font-medium text-gray-900 dark:text-white">获取邀请链接</div>
                                            <div className="text-sm text-gray-500">自动生成带广告词的专属邀请链接</div>
                                        </div>
                                    </div>
                                    <Switch
                                        checked={settings['tg_cmd_invite_enabled'] !== 'false'}
                                        onChange={(checked) => handleChange('tg_cmd_invite_enabled', String(checked))}
                                    />
                                </div>

                                <div className="flex items-center justify-between p-3 bg-white dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700">
                                    <div className="flex items-center gap-3">
                                        <div className="w-8 h-8 rounded-lg bg-green-100 dark:bg-green-900/30 flex items-center justify-center text-green-600 dark:text-green-400">
                                            <Globe className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <div className="text-base font-medium text-gray-900 dark:text-white">访问官网</div>
                                            <div className="text-sm text-gray-500">在菜单中显示官网快捷访问按钮</div>
                                        </div>
                                    </div>
                                    <Switch
                                        checked={settings['tg_cmd_website_enabled'] !== 'false'}
                                        onChange={(checked) => handleChange('tg_cmd_website_enabled', String(checked))}
                                    />
                                </div>
                                {[
                                  ['tg_cmd_plans_enabled', '套餐查询', '通过 Bot 查看当前套餐和购买入口'],
                                  ['tg_cmd_purchase_enabled', '余额购买', '允许绑定用户使用账户余额购买套餐'],
                                  ['tg_cmd_playback_enabled', '播放入口', '通过 Bot 获取本站片源播放入口'],
                                  ['tg_cmd_request_enabled', 'Telegram 求片', '允许用户直接提交求片和资源反馈'],
                                  ['tg_cmd_contact_enabled', '联系方式', '发送微信、Telegram、邮箱和群组入口'],
                                  ['tg_cmd_register_enabled', 'Telegram 注册', '通过 Bot 分步创建账号并自动绑定当前聊天'],
                                ].map(([key, title, desc]) => (
                                  <div key={key} className="flex items-center justify-between p-3 bg-white dark:bg-gray-900 rounded-lg border border-gray-100 dark:border-gray-700">
                                    <div className="flex items-center gap-3">
                                      <div className="w-8 h-8 rounded-lg bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                                        <Command className="w-4 h-4" />
                                      </div>
                                      <div>
                                        <div className="text-base font-medium text-gray-900 dark:text-white">{title}</div>
                                        <div className="text-sm text-gray-500">{desc}</div>
                                      </div>
                                    </div>
                                    <Switch
                                      checked={settings[key] === 'true'}
                                      onChange={(checked) => handleChange(key, String(checked))}
                                    />
                                  </div>
                                ))}
                            </div>
                        </div>

                        {/* Invite Template Editor */}
                        <div className="p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                            <h4 className="font-medium text-gray-900 dark:text-white mb-2">邀请链接广告词模板</h4>
                            <p className="text-sm text-gray-500 mb-3">支持变量: {'{link}'} - 邀请链接, {'{site_name}'} - 站点名称</p>
                            <textarea
                                rows={4}
                                value={settings['tg_invite_template'] || '🔥 {site_name} 优质观影服务\n🚀 4K秒开，海量资源\n🎁 注册即送免费时长！\n\n👇 点击下方链接注册：\n{link}'}
                                onChange={(e) => handleChange('tg_invite_template', e.target.value)}
                                className="w-full px-4 py-3 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 transition-all text-base font-mono"
                            />
                        </div>
                    </div>

                    {/* Visual Preview (Phone Mockup) */}
                    <div className="w-full lg:w-72 flex-shrink-0">
                        <div className="admin-telegram-preview border-4 border-gray-800 dark:border-gray-700 rounded-[2rem] overflow-hidden bg-gray-100 dark:bg-gray-900 shadow-xl relative h-[500px]">
                            {/* Status Bar */}
                            <div className="h-6 bg-gray-800 flex justify-between items-center px-4 text-[10px] text-white">
                                <span>9:41</span>
                                <div className="flex gap-1">
                                    <div className="w-3 h-3 bg-white rounded-full opacity-20"></div>
                                    <div className="w-3 h-3 bg-white rounded-full opacity-20"></div>
                                </div>
                            </div>
                            
                            {/* Header */}
                            <div className="bg-[#517da2] p-3 flex items-center gap-3 text-white">
                                <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center text-sm font-bold">Bot</div>
                                <div>
                                    <div className="text-base font-bold">视屿助手</div>
                                    <div className="text-[10px] opacity-80">bot</div>
                                </div>
                            </div>

                            {/* Messages Area */}
                            <div className="p-3 space-y-3 h-[360px] overflow-hidden relative">
                                <div className="bg-white dark:bg-gray-800 p-2 rounded-lg rounded-tl-none shadow-sm max-w-[85%] text-sm text-gray-800 dark:text-gray-200">
                                    👋 欢迎使用视屿助手！<br/>您可以点击下方菜单管理您的账户。
                                </div>
                                
                                {settings['tg_cmd_info_enabled'] !== 'false' && (
                                    <div className="bg-[#effdde] dark:bg-[#2b5278] p-2 rounded-lg rounded-tr-none shadow-sm max-w-[85%] ml-auto text-sm text-gray-800 dark:text-gray-200">
                                        /info
                                    </div>
                                )}
                                
                                {settings['tg_cmd_info_enabled'] !== 'false' && (
                                    <div className="bg-white dark:bg-gray-800 p-2 rounded-lg rounded-tl-none shadow-sm max-w-[85%] text-sm text-gray-800 dark:text-gray-200">
                                        👤 <b>账户信息</b><br/><br/>
                                        套餐: VIP 订阅<br/>
                                        到期: 2026-12-31<br/>
                                        流量: 50.5 GB / 100 GB
                                    </div>
                                )}
                            </div>

                            {/* Bottom Menu */}
                            <div className="absolute bottom-0 left-0 right-0 bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700 p-2">
                                <div className="grid grid-cols-2 gap-1">
                                    <div className="bg-gray-100 dark:bg-gray-700 rounded p-2 text-center text-sm font-medium text-gray-600 dark:text-gray-300">
                                        账户信息
                                    </div>
                                    <div className="bg-gray-100 dark:bg-gray-700 rounded p-2 text-center text-sm font-medium text-gray-600 dark:text-gray-300">
                                        获取邀请
                                    </div>
                                    <div className="bg-gray-100 dark:bg-gray-700 rounded p-2 text-center text-sm font-medium text-gray-600 dark:text-gray-300 col-span-2">
                                        访问官网
                                    </div>
                                </div>
                            </div>
                        </div>
                        <p className="text-center text-sm text-gray-500 mt-2">机器人界面预览</p>
                    </div>
                  </div>
                </section>

                <div className="border-t border-gray-100 dark:border-gray-800"></div>

                {/* 4. Notification Settings */}
                <section className="space-y-4">
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white flex items-center gap-2">
                    <Bell className="w-5 h-5 text-orange-500" />
                    通知推送设置
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                    
                    {/* Admin Notifications */}
                    <div className="space-y-4">
                        <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                            <Shield className="w-4 h-4 text-gray-500" />
                            管理员通知
                        </h4>
                        <div className="space-y-3 pl-6 border-l-2 border-gray-200 dark:border-gray-700">
                            <div className="flex items-center justify-between">
                                <span className="text-base text-gray-600 dark:text-gray-400">新用户注册通知</span>
                                <Switch
                                    checked={settings['tg_notify_admin_register'] !== 'false'}
                                    onChange={(checked) => handleChange('tg_notify_admin_register', String(checked))}
                                />
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-base text-gray-600 dark:text-gray-400">新订单/支付通知</span>
                                <Switch
                                    checked={settings['tg_notify_admin_order'] !== 'false'}
                                    onChange={(checked) => handleChange('tg_notify_admin_order', String(checked))}
                                />
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-base text-gray-600 dark:text-gray-400">用户提现申请通知</span>
                                <Switch
                                    checked={settings['tg_notify_admin_withdraw'] !== 'false'}
                                    onChange={(checked) => handleChange('tg_notify_admin_withdraw', String(checked))}
                                />
                            </div>
                        </div>
                    </div>

                    {/* User Notifications */}
                    <div className="space-y-4">
                        <h4 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                            <User className="w-4 h-4 text-gray-500" />
                            用户通知 (需用户绑定TG)
                        </h4>
                        <div className="space-y-3 pl-6 border-l-2 border-gray-200 dark:border-gray-700">
                            <div className="flex items-center justify-between">
                                <span className="text-base text-gray-600 dark:text-gray-400">订阅到期提醒 (提前3天)</span>
                                <Switch
                                    checked={settings['tg_notify_user_expiry'] !== 'false'}
                                    onChange={(checked) => handleChange('tg_notify_user_expiry', String(checked))}
                                />
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-base text-gray-600 dark:text-gray-400">流量不足提醒 (低于20%)</span>
                                <Switch
                                    checked={settings['tg_notify_user_traffic'] !== 'false'}
                                    onChange={(checked) => handleChange('tg_notify_user_traffic', String(checked))}
                                />
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-base text-gray-600 dark:text-gray-400">异地登录提醒</span>
                                <Switch
                                    checked={settings['tg_notify_user_login'] !== 'false'}
                                    onChange={(checked) => handleChange('tg_notify_user_login', String(checked))}
                                />
                            </div>
                        </div>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* APP设置 */}
            {activeTab === 'app' && (
              <div className="space-y-6">
                <div className="p-6 bg-gray-50 dark:bg-gray-800/50 rounded-xl border border-gray-200 dark:border-gray-700">
                  <h3 className="font-bold text-gray-900 dark:text-white mb-6 flex items-center gap-2">
                    <Smartphone className="w-5 h-5 text-indigo-500" />
                    客户端下载配置
                  </h3>
                  
                  <div className="space-y-8">
                    {/* Android */}
                    <AppSettingItem 
                        platform="android"
                        label="Android"
                        versionKey="app_version_android"
                        downloadKey="app_download_android"
                        iconKey="app_icon_android"
                        settings={settings}
                        onChange={handleChange}
                        onUploadIcon={handleUploadIcon}
                    />

                    {/* iOS */}
                    <AppSettingItem 
                        platform="ios"
                        label="iOS"
                        versionKey="app_version_ios"
                        downloadKey="app_download_ios"
                        iconKey="app_icon_ios"
                        settings={settings}
                        onChange={handleChange}
                        onUploadIcon={handleUploadIcon}
                    />

                    {/* Windows */}
                    <AppSettingItem 
                        platform="windows"
                        label="Windows"
                        versionKey="app_version_windows"
                        downloadKey="app_download_windows"
                        iconKey="app_icon_windows"
                        settings={settings}
                        onChange={handleChange}
                        onUploadIcon={handleUploadIcon}
                    />

                    {/* macOS */}
                    <AppSettingItem 
                        platform="mac"
                        label="macOS"
                        versionKey="app_version_mac"
                        downloadKey="app_download_mac"
                        iconKey="app_icon_mac"
                        settings={settings}
                        onChange={handleChange}
                        onUploadIcon={handleUploadIcon}
                    />

                    {/* Android TV */}
                    <AppSettingItem 
                        platform="tv"
                        label="Android TV"
                        versionKey="app_version_tv"
                        downloadKey="app_download_tv"
                        iconKey="app_icon_tv"
                        settings={settings}
                        onChange={handleChange}
                        onUploadIcon={handleUploadIcon}
                    />

                    {/* Apple TV */}
                    <AppSettingItem 
                        platform="apple_tv"
                        label="Apple TV"
                        versionKey="app_version_apple_tv"
                        downloadKey="app_download_apple_tv"
                        iconKey="app_icon_apple_tv"
                        settings={settings}
                        onChange={handleChange}
                        onUploadIcon={handleUploadIcon}
                    />

                    {/* Notice */}
                    <div className="pt-4 border-t border-gray-200 dark:border-gray-700">
                        <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">下载页面提示信息</label>
                        <textarea
                            rows={4}
                            value={settings['app_download_notice'] || APP_DOWNLOAD_NOTICE_DEFAULT}
                            onChange={(e) => handleChange('app_download_notice', e.target.value)}
                            className="w-full px-4 py-3 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all text-base"
                            placeholder="输入提示信息，支持换行..."
                        />
                        <p className="text-sm text-gray-500 mt-1">显示在教程页面 APP 下载区域下方的温馨提示，每一行会显示为一个列表项。</p>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AdminSettingsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-500">加载设置中...</div>}>
      <SettingsContent />
    </Suspense>
  );
}
