'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAdminBase } from '@/lib/use-admin-base';
import { createPortal } from 'react-dom';
import { useWalletCurrency } from '@/lib/use-wallet-symbol';
import axios from 'axios';
import clsx from 'clsx';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import Pagination from '@/components/ui/Pagination';
import DateTimePicker from '@/components/ui/DateTimePicker';
import { 
    Search, 
    RefreshCw, 
    User as UserIcon, 
    Shield, 
    Copy,
    AlertCircle,
    ChevronLeft,
    ChevronRight,
    ChevronsLeft,
    ChevronsRight,
    ChevronUp,
    ChevronDown,
    RotateCcw,
    Users,
    Clock,
    Trash2,
    Ellipsis,
    Pencil,
    Ticket,
    Receipt,
    Edit,
    UserMinus,
    UserPlus,
    Check,
    X,
    Loader2,
    Bell
  } from 'lucide-react';
import { motion, AnimatePresence, MotionConfig, useReducedMotion } from 'framer-motion';
import toast from 'react-hot-toast';
import { copyText } from '@/lib/client-copy';
import UserNotifyDialog from '@/components/admin/UserNotifyDialog';
import UserDrawer, { type DrawerTab, type DrawerUser } from '@/components/admin/UserDrawer';
import { useDialogAccessibility } from '@/lib/use-dialog-accessibility';

const maskId = (id: string | number) => {
    const strId = String(id);
    if (!strId || strId.length <= 8) return strId;
    return `${strId.slice(0, 4)}***${strId.slice(-4)}`;
};

interface User {
  id: string | number;
  localId?: string | number;
  uhdMemberId?: string;
  username: string;
  email: string;
  role: string;
  balance: number;
  agentCommissionRate: number | null;
  agentDiscount: number | null;
  commissionBalance?: number;
  planName?: string;
  note?: string;
  expireAt?: string;
  expireDate?: string;
  trafficResetDay?: number;
  trafficUsed?: number;
  trafficLimit?: number;
  createdAt?: string;
  inviteCode?: string;
  /** Whether the server has an encrypted recovery credential, never the value itself. */
  hasRecoverablePassword?: boolean;
  inviter?: {
      id: number;
      username: string;
      note?: string;
  } | null;
  inviteCount?: number;
  /** Upstream's two administrator levels; `null` means a normal user. */
  adminRole?: 'super' | 'media' | null;
  /** Live platform/stream sessions, shown as 设备数 in the drawer. */
  session_count?: number;
}

function formatTraffic(mb: number) {
    if (!mb) return '0 MB';
    if (mb >= 1024 * 1024) return `${(mb / (1024 * 1024)).toFixed(2)} TB`;
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    return `${mb.toFixed(2)} MB`;
}

function getRemainingDays(expireAt?: string) {
    if (!expireAt) return '-';
    const now = new Date();
    const expire = new Date(expireAt);
    const diff = expire.getTime() - now.getTime();
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

const ActionMenu = ({ user, onManage, onEdit, onSetAgent, onSetUser, onDelete, onSetAdmin, onRevokeAdmin }: {
    user: User,
    /** Opens the upstream-style drawer (编辑信息 tab). */
    onManage: () => void,
    onEdit: () => void,
    onSetAgent: () => void,
    onSetUser: () => void,
    onDelete: () => void,
    onSetAdmin: () => void,
    onRevokeAdmin: () => void
}) => {
    const router = useRouter();
    const adminBase = useAdminBase();
    /** Upstream's `s.id` is the member ULID; ours is mirrored as `uhdMemberId`. */
    const displayId = String(user.uhdMemberId || user.id);
    const [isOpen, setIsOpen] = useState(false);
    const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom');
    const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
    const [mounted, setMounted] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        setMounted(true);
    }, []);

    const toggleMenu = () => {
        if (!isOpen && buttonRef.current) {
            const rect = buttonRef.current.getBoundingClientRect();
            const spaceBelow = window.innerHeight - rect.bottom;
            const spaceAbove = rect.top;
            // Up to eight rows plus two separators; the estimate drives the
            // flip-up decision, so it has to cover the tallest real menu.
            const menuHeight = 320;
            
            let newPlacement: 'bottom' | 'top' = 'bottom';
            if (spaceBelow < menuHeight && (spaceAbove > menuHeight || spaceAbove > spaceBelow)) {
                newPlacement = 'top';
            }
            
            setPlacement(newPlacement);
            
            const style: React.CSSProperties = {
                position: 'fixed',
                zIndex: 9999,
                left: rect.right - 144, // Align right edge (w-36 = 144px)
            };
            
            if (newPlacement === 'bottom') {
                style.top = rect.bottom + 4;
            } else {
                style.bottom = window.innerHeight - rect.top + 4;
            }
            setMenuStyle(style);
        }
        setIsOpen(!isOpen);
    };

    // Close on scroll
    useEffect(() => {
        if (isOpen) {
            const handleScroll = () => setIsOpen(false);
            window.addEventListener('scroll', handleScroll, { capture: true });
            return () => window.removeEventListener('scroll', handleScroll, { capture: true });
        }
    }, [isOpen]);

    // Upstream's `i()`: copy the row id and confirm with a 1.5s toast.
    const copyUserId = () => {
        setIsOpen(false);
        copyText(displayId).then((copied) => {
            if (copied) toast.success('用户 ID 已复制', { duration: 1500 });
            else toast.error('复制失败，请手动复制');
        });
    };

    // Upstream's `p()` filters the code list by creator. Our RedeemCode has no
    // creator column, so this lands on the unfiltered 兑换码配置 screen.
    const viewRedeemCodes = () => {
        setIsOpen(false);
        router.push(`${adminBase}/redeem-codes`);
    };

    /**
     * Upstream's `u()` filters the usage records by user. Our records live on
     * RedeemCode.usedBy, so the same intent becomes `?user_id=<local id>` on
     * the dedicated 兑换记录 screen, which narrows to this user's redemptions.
     */
    const viewRedeemRecords = () => {
        setIsOpen(false);
        const localId = user.localId ? Number(user.localId) : NaN;
        if (!Number.isInteger(localId)) {
            toast.error('该用户尚未同步到本地，暂无兑换记录');
            return;
        }
        // 兑换记录 is its own screen now; it seeds the 用户 ID filter from ?user_id=.
        const params = new URLSearchParams({ user_id: String(localId), user_name: user.username });
        router.push(`${adminBase}/redeem-records?${params.toString()}`);
    };

    const copyUserInfo = () => {
        const remainingDays = getRemainingDays(user.expireAt || user.expireDate);
        const trafficUsed = formatTraffic(user.trafficUsed || 0);
        const trafficLimit = user.trafficLimit ? `${user.trafficLimit} GB` : '∞';
        
        // Calculate remaining traffic
        let remainingTraffic = '∞';
        if (user.trafficLimit) {
            const usedGB = (user.trafficUsed || 0) / 1024; // trafficUsed is in MB
            const remainingGB = Math.max(0, user.trafficLimit - usedGB);
            if (remainingGB >= 1) {
                remainingTraffic = `${remainingGB.toFixed(2)} GB`;
            } else {
                remainingTraffic = `${(remainingGB * 1024).toFixed(2)} MB`;
            }
        }

        const now = new Date();
        const copyTime = now.toLocaleString('zh-CN', { 
            year: 'numeric', 
            month: '2-digit', 
            day: '2-digit', 
            hour: '2-digit', 
            minute: '2-digit', 
            second: '2-digit',
            hour12: false
        }).replace(/\//g, '-');

        const expireDateStr = user.expireDate 
            ? new Date(user.expireDate).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-') 
            : '无期限';

        const remainingDaysText = typeof remainingDays === 'number' && remainingDays < 0 
            ? `已过期 ${Math.abs(remainingDays)} 天` 
            : `${remainingDays} 天`;

        const info = [
            `用户信息查询成功！`,
            `用户名: ${user.username}`,
            `已用流量: ${trafficUsed}`,
            `剩余流量: ${remainingTraffic}`,
            `总流量: ${trafficLimit}/每月`,
            `剩余时长: ${remainingDaysText}`,
            `到期时间: ${expireDateStr}`,
            `流量重置日: 每月 ${user.trafficResetDay || 1} 号`,
            `当前用户信息复制时间: ${copyTime}`
        ].join('\n');

        copyText(info).then((copied) => {
            if (copied) {
                toast.success('用户信息已复制');
                setIsOpen(false);
            } else {
                toast.error('复制失败，请手动复制');
            }
        });
    };

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (isOpen && 
                menuRef.current && !menuRef.current.contains(event.target as Node) &&
                buttonRef.current && !buttonRef.current.contains(event.target as Node)
            ) {
                setIsOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [isOpen]);

    return (
        <div className="relative action-menu-container">
            <button
                ref={buttonRef}
                type="button"
                onClick={toggleMenu}
                aria-label="用户操作"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground/70 transition-all hover:bg-foreground/8 hover:text-foreground"
            >
                <Ellipsis className="h-4 w-4" />
            </button>

            {mounted && createPortal(
            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        ref={menuRef}
                        initial={{ opacity: 0, scale: 0.95, y: placement === 'bottom' ? 6 : -6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: placement === 'bottom' ? 6 : -6 }}
                        transition={{ duration: 0.15, ease: 'easeOut' }}
                        style={menuStyle}
                        className="fixed w-44 rounded-xl border-foreground/12 bg-card/95 p-1.5 backdrop-blur-xl"
                    >
                        <MenuItem icon={Pencil} label="管理用户" onClick={() => { onManage(); setIsOpen(false); }} />
                        <MenuItem icon={Copy} label="复制 ID" onClick={copyUserId} />
                        <MenuItem icon={Ticket} label="查看兑换码" onClick={viewRedeemCodes} />
                        <MenuItem icon={Receipt} label="查看兑换记录" onClick={viewRedeemRecords} />

                        <div className="my-1 h-px bg-foreground/8" />

                        <MenuItem icon={Edit} label="编辑资料" onClick={() => { onEdit(); setIsOpen(false); }} />
                        <MenuItem icon={Copy} label="复制信息" onClick={copyUserInfo} />

                        {user.role !== 'admin' && (
                            <MenuItem
                                icon={Shield}
                                label="设为管理员"
                                onClick={() => { onSetAdmin(); setIsOpen(false); }}
                                disabled={!user.localId}
                            />
                        )}

                        {user.role === 'admin' && (
                            <MenuItem
                                icon={UserMinus}
                                label="取消管理员"
                                onClick={() => { onRevokeAdmin(); setIsOpen(false); }}
                                disabled={!user.localId}
                            />
                        )}

                        {user.role !== 'agent' && user.role !== 'admin' && (
                            <MenuItem
                                icon={UserPlus}
                                label="设为代理"
                                onClick={() => { onSetAgent(); setIsOpen(false); }}
                                disabled={!user.localId}
                            />
                        )}

                        {user.role === 'agent' && (
                            <MenuItem
                                icon={UserMinus}
                                label="设为用户"
                                onClick={() => { onSetUser(); setIsOpen(false); }}
                                disabled={!user.localId}
                            />
                        )}

                        <div className="my-1 h-px bg-foreground/8" />

                        <MenuItem
                            icon={Trash2}
                            label="删除用户"
                            destructive
                            disabled={!user.localId}
                            onClick={() => { onDelete(); setIsOpen(false); }}
                        />
                    </motion.div>
                )}
            </AnimatePresence>,
            document.body
            )}
        </div>
    );
}

/**
 * Upstream's `F` row: the only difference between a destructive and a normal
 * item is the red ink, so both branches share one class list.
 */
const MenuItem = ({ icon: Icon, label, onClick, destructive, disabled }: {
    icon: React.ComponentType<{ className?: string }>,
    label: string,
    onClick: () => void,
    destructive?: boolean,
    disabled?: boolean,
}) => (
    <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        className={clsx(
            'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 disabled:pointer-events-none',
            destructive
                ? 'text-red-400 hover:bg-red-500/10'
                : 'text-muted-foreground hover:bg-foreground/6 hover:text-foreground'
        )}
    >
        <Icon className="h-3.5 w-3.5" />
        {label}
    </button>
);

;

// Custom Checkbox Component
const Checkbox = ({ checked, onChange, className }: { checked: boolean; onChange: () => void; className?: string }) => (
    <div 
        onClick={(e) => {
            e.stopPropagation();
            onChange();
        }}
        className={clsx(
            "w-4 h-4 rounded-[4px] border flex items-center justify-center cursor-pointer transition-all duration-200 group/checkbox shrink-0",
            checked 
                ? "bg-blue-600 border-blue-600 shadow-sm shadow-blue-500/30" 
                : "bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-600 hover:border-blue-400 dark:hover:border-blue-500 hover:bg-gray-50 dark:hover:bg-gray-700",
            className
        )}
    >
        <Check className={clsx(
            "w-3 h-3 text-white transition-all duration-200", 
            checked ? "scale-100 opacity-100" : "scale-50 opacity-0"
        )} strokeWidth={3} />
    </div>
);

interface ImportResult {
  success: boolean;
  count: number;
  skipped: number;
  errors?: string[];
  message: string;
}

const ImportResultModal = ({ result, onClose }: { result: ImportResult | null, onClose: () => void }) => {
  const dialogRef = useDialogAccessibility(Boolean(result), onClose);

  if (!result) return null;

  return (
    <div className="fixed inset-0 bg-black/50 z-[100] flex items-center justify-center p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="导入结果"
        tabIndex={-1}
        className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-lg shadow-2xl flex flex-col max-h-[90vh]"
      >
        <div className="p-6 border-b border-gray-100 dark:border-gray-700">
          <h3 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            {result.success ? <Check className="w-6 h-6 text-green-500" /> : <X className="w-6 h-6 text-red-500" />}
            导入结果
          </h3>
        </div>
        
        <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-4 text-center">
               <div className="p-4 bg-green-50 dark:bg-green-900/20 rounded-xl">
                 <div className="text-2xl font-bold text-green-600 dark:text-green-400">{result.count}</div>
                 <div className="text-sm text-gray-500 dark:text-gray-400">成功/更新</div>
               </div>
               <div className="p-4 bg-red-50 dark:bg-red-900/20 rounded-xl">
                 <div className="text-2xl font-bold text-red-600 dark:text-red-400">{result.skipped}</div>
                 <div className="text-sm text-gray-500 dark:text-gray-400">失败/跳过</div>
               </div>
               <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-xl">
                 <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">{result.count + result.skipped}</div>
                 <div className="text-sm text-gray-500 dark:text-gray-400">总数</div>
               </div>
            </div>

            {result.errors && result.errors.length > 0 && (
              <div className="mt-4">
                <h4 className="font-bold text-gray-900 dark:text-white mb-2 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-500" />
                  错误详情 (前 20 条)
                </h4>
                <div className="bg-gray-50 dark:bg-gray-900 rounded-lg p-3 text-sm font-mono text-red-500 max-h-60 overflow-y-auto">
                  {result.errors.slice(0, 20).map((err, i) => (
                    <div key={i} className="mb-1 pb-1 border-b border-gray-200 dark:border-gray-800 last:border-0">
                      {err}
                    </div>
                  ))}
                  {result.errors.length > 20 && (
                    <div className="text-gray-500 italic text-center py-2">
                      ...还有 {result.errors.length - 20} 条错误，请查看控制台
                    </div>
                  )}
                </div>
              </div>
            )}
            
            <p className="text-sm text-gray-500 dark:text-gray-400 text-center">
              {result.message}
            </p>
          </div>
        </div>
        
        <div className="p-6 border-t border-gray-100 dark:border-gray-700 flex justify-end">
          <button
            onClick={onClose}
            className="px-6 py-2 bg-blue-600 text-white rounded-xl hover:bg-blue-700 font-medium transition-colors"
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
};

export default function AdminUsers() {
  const reduceMotion = useReducedMotion();
  // 余额与返利佣金都在钱包单位里，跟随后台「货币设置」；`unit` 用于
  // `钱包余额 (CNY)` 这类带括号的表单标签。
  const { symbol: walletSymbol, unit: walletUnitLabel } = useWalletCurrency();
  const [users, setUsers] = useState<User[]>([]);
  const [adminUsers, setAdminUsers] = useState<User[]>([]); 
  const [agentUsers, setAgentUsers] = useState<User[]>([]); // New state for dedicated agent list
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Monotonic fetch id, so an out-of-order response cannot clobber newer data. */
  const fetchSeqRef = useRef(0);
  
  // Pagination & Search state
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  /**
   * Set once the `?user_id=` deep link has been folded into `searchQuery`.
   * The first list fetch waits for it, otherwise the unfiltered response can
   * land after the filtered one and wipe the deep-linked row back out.
   */
  const [deepLinkApplied, setDeepLinkApplied] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [missingPasswordCount, setMissingPasswordCount] = useState(0);
  const [filter, setFilter] = useState('');
  // Lifecycle segment counts (global, ignore paging/search) used by the filter
  // chips and as quick targets in the expiry-reminder dialog.
  const [lifecycleStats, setLifecycleStats] = useState<{ expired: number; expiring: number; active: number; never: number; expiringDays: number } | null>(null);
  const [showNotifyModal, setShowNotifyModal] = useState(false);
  const [expiringDays, setExpiringDays] = useState(7);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [userInviteCodeCheckStatus, setUserInviteCodeCheckStatus] = useState<'idle' | 'checking' | 'valid' | 'taken' | 'error'>('idle');
  const [userInviteCodeCheckMessage, setUserInviteCodeCheckMessage] = useState('');
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number }>({ current: 0, total: 0 });
  const [createForm, setCreateForm] = useState(() => {
      const now = new Date();
      const offset = now.getTimezoneOffset() * 60000;
      const localDate = new Date(now.getTime() - offset);
      const formattedDate = localDate.toISOString().slice(0, 16);

      return { 
          username: '', 
          password: '', 
          days: 0 as number | '', // days can be empty string for manual input
          expireDate: formattedDate, // Absolute date
          trafficLimit: 300, 
          inviteCode: '',
          email: '',
          balance: 0,
          note: ''
      };
  });
  const [searchInviterQuery, setSearchInviterQuery] = useState('');
  const [showInviterDropdown, setShowInviterDropdown] = useState(false);
  const [inviterResults, setInviterResults] = useState<User[]>([]);
  const [isSearchingInviter, setIsSearchingInviter] = useState(false);
  const [selectedInviter, setSelectedInviter] = useState<User | null>(null);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [sortBy, setSortBy] = useState<string>('id');
  const [editForm, setEditForm] = useState<{
      username: string;
      password: string;
      email: string;
      balance: number;
      commissionBalance: number;
      createdAt: string;
      inviterId: string;
      inviteCode: string;
      days: number | '';
      expireDate: string;
      trafficLimit: number;
      trafficUsed: number;
      note: string;
  }>({ 
      username: '', 
      password: '', 
      email: '',
      balance: 0,
      commissionBalance: 0,
      createdAt: '',
      inviterId: '',
      inviteCode: '',
      days: 0, 
      expireDate: '',
      trafficLimit: 0, 
      trafficUsed: 0, 
      note: '' 
  });

  // Edit Inviter Search State
  const [editSearchInviterQuery, setEditSearchInviterQuery] = useState('');
  const [showEditInviterDropdown, setShowEditInviterDropdown] = useState(false);
  const [editInviterResults, setEditInviterResults] = useState<User[]>([]);
  const [isSearchingEditInviter, setIsSearchingEditInviter] = useState(false);
  const [selectedEditInviter, setSelectedEditInviter] = useState<User | null>(null);
  const [editSearchInviteCode, setEditSearchInviteCode] = useState(''); // New state for manual invite code entry

  // Username check state
  const [usernameCheckStatus, setUsernameCheckStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'error'>('idle');
  const [usernameCheckMessage, setUsernameCheckMessage] = useState('');

  // Create Form Password Check
  const [passwordCheckStatus, setPasswordCheckStatus] = useState<'idle' | 'valid' | 'invalid'>('idle');

  // Edit Form Checks
  const [editUsernameCheckStatus, setEditUsernameCheckStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'error'>('idle');
  const [editUsernameCheckMessage, setEditUsernameCheckMessage] = useState('');
  const [editPasswordCheckStatus, setEditPasswordCheckStatus] = useState<'idle' | 'valid' | 'invalid'>('idle');

  const checkPasswordValidity = (password: string) => {
      if (!password) return 'idle';
      if (password.length >= 8 && password.length <= 32) return 'valid';
      return 'invalid';
  };

  const checkEditUsername = async (username: string, originalUsername: string) => {
      if (!username || username === originalUsername) {
          setEditUsernameCheckStatus('idle');
          setEditUsernameCheckMessage('');
          return;
      }
      if (username.length < 3) {
          setEditUsernameCheckStatus('idle');
           setEditUsernameCheckMessage('');
          return;
      }
      setEditUsernameCheckStatus('checking');
      setEditUsernameCheckMessage('');
      try {
          const res = await axios.get(`/api/admin/check-username?username=${encodeURIComponent(username)}`);
          if (res.data.available) {
              setEditUsernameCheckStatus('available');
              setEditUsernameCheckMessage('用户名可用');
          } else {
              setEditUsernameCheckStatus('taken');
              setEditUsernameCheckMessage(res.data.message || '用户名已存在');
          }
      } catch (error) {
          setEditUsernameCheckStatus('error');
          setEditUsernameCheckMessage('无法验证用户名');
      }
  };

  const autoSync = async () => {
      try {
          await axios.post('/api/admin/sync-users');
      } catch (e) {
          console.error('Auto sync failed', e);
      }
  };

  const checkUsername = async (username: string) => {
      if (!username || username.length < 3) {
          setUsernameCheckStatus('idle');
          setUsernameCheckMessage('');
          return;
      }
      setUsernameCheckStatus('checking');
      setUsernameCheckMessage('');
      try {
          const res = await axios.get(`/api/admin/check-username?username=${encodeURIComponent(username)}`);
          if (res.data.available) {
              setUsernameCheckStatus('available');
              setUsernameCheckMessage('用户名可用');
          } else {
              setUsernameCheckStatus('taken');
              setUsernameCheckMessage(res.data.message || '用户名已存在');
          }
      } catch (error) {
          setUsernameCheckStatus('error');
          setUsernameCheckMessage('无法验证用户名');
      }
  };

  // Invite Code Check State (Create User)
  const [inviteCodeCheckStatus, setInviteCodeCheckStatus] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle');
  const [inviteCodeCheckMessage, setInviteCodeCheckMessage] = useState('');

  const checkInviteCode = async (code: string) => {
      if (!code || code.length < 3) {
          setInviteCodeCheckStatus('idle');
          setInviteCodeCheckMessage('');
          return;
      }
      setInviteCodeCheckStatus('checking');
      try {
          const res = await axios.get(`/api/admin/check-invite-code?code=${code}`);
          if (res.data.exists) {
              setInviteCodeCheckStatus('valid');
              setInviteCodeCheckMessage(`有效 (属于: ${res.data.owner})`);
          } else {
              setInviteCodeCheckStatus('invalid');
              setInviteCodeCheckMessage('无效的邀请码');
          }
      } catch (error) {
          setInviteCodeCheckStatus('invalid');
          setInviteCodeCheckMessage('验证失败');
      }
  };

  // Invite Code Check State (Edit User)
  const [editInviteCodeCheckStatus, setEditInviteCodeCheckStatus] = useState<'idle' | 'checking' | 'valid' | 'invalid'>('idle');
  const [editInviteCodeCheckMessage, setEditInviteCodeCheckMessage] = useState('');

  const checkEditInviteCode = async (code: string) => {
      if (!code || code.length < 3) {
          setEditInviteCodeCheckStatus('idle');
          setEditInviteCodeCheckMessage('');
          return;
      }
      setEditInviteCodeCheckStatus('checking');
      try {
          const res = await axios.get(`/api/admin/check-invite-code?code=${code}`);
          if (res.data.exists) {
              setEditInviteCodeCheckStatus('valid');
              setEditInviteCodeCheckMessage(`有效 (属于: ${res.data.owner})`);
          } else {
              setEditInviteCodeCheckStatus('invalid');
              setEditInviteCodeCheckMessage('无效的邀请码');
          }
      } catch (error) {
          setEditInviteCodeCheckStatus('invalid');
          setEditInviteCodeCheckMessage('验证失败');
      }
  };

  const [latestBackupTime, setLatestBackupTime] = useState<string | null>(null);

  const checkUserInviteCode = async (code: string, currentCode: string) => {
    if (!code) {
      setUserInviteCodeCheckStatus('idle');
      setUserInviteCodeCheckMessage('');
      return;
    }
    
    if (code === currentCode) {
      setUserInviteCodeCheckStatus('idle');
      setUserInviteCodeCheckMessage('');
      return;
    }

    if (!/^[A-Z0-9]{6}$/.test(code)) {
        setUserInviteCodeCheckStatus('error');
        setUserInviteCodeCheckMessage('邀请码格式错误：必须为6位大写字母或数字');
        return;
    }

    setUserInviteCodeCheckStatus('checking');
    try {
      const res = await axios.get(`/api/admin/check-invite-code?code=${code}`);
      if (res.data.exists) {
        setUserInviteCodeCheckStatus('taken');
        setUserInviteCodeCheckMessage(`邀请码已存在 (属于: ${res.data.owner})`);
      } else {
        setUserInviteCodeCheckStatus('valid');
        setUserInviteCodeCheckMessage('邀请码可用');
      }
    } catch (error) {
      setUserInviteCodeCheckStatus('error');
      setUserInviteCodeCheckMessage('检查邀请码失败');
    }
  };

  // Frequent Agents State
  const [frequentAgents, setFrequentAgents] = useState<User[]>([]);

  // Fetch frequent agents
  useEffect(() => {
      axios.get('/api/admin/users/frequent-agents')
          .then(res => {
              if (res.data.list) {
                  setFrequentAgents(res.data.list);
              }
          })
          .catch(e => console.error('Failed to fetch frequent agents', e));
  }, []);

  // Search inviter effect
  useEffect(() => {
      const handler = setTimeout(() => {
          if (searchInviterQuery && searchInviterQuery.length >= 2) {
              setIsSearchingInviter(true);
              axios.get(`/api/admin/users?query=${encodeURIComponent(searchInviterQuery)}&pageSize=5`)
                  .then(res => {
                      setInviterResults(res.data.list || []);
                  })
                  .catch(() => setInviterResults([]))
                  .finally(() => setIsSearchingInviter(false));
          } else {
              setInviterResults([]);
          }
      }, 500);
      return () => clearTimeout(handler);
  }, [searchInviterQuery]);

  const selectInviter = (user: User) => {
      setSelectedInviter(user);
      setCreateForm(prev => ({ ...prev, inviteCode: user.inviteCode || '' }));
      setSearchInviterQuery('');
      setInviterResults([]);
  };

  // Edit Form Search Inviter
  useEffect(() => {
      const handler = setTimeout(() => {
          if (editSearchInviterQuery && editSearchInviterQuery.length >= 2) {
              setIsSearchingEditInviter(true);
              axios.get(`/api/admin/users?query=${encodeURIComponent(editSearchInviterQuery)}&pageSize=5`)
                  .then(res => {
                      setEditInviterResults(res.data.list || []);
                  })
                  .catch(() => setEditInviterResults([]))
                  .finally(() => setIsSearchingEditInviter(false));
          } else {
              setEditInviterResults([]);
          }
      }, 500);
      return () => clearTimeout(handler);
  }, [editSearchInviterQuery]);

  useEffect(() => {
      const handler = setTimeout(() => {
          if (editSearchInviteCode && editSearchInviteCode.length >= 2) {
              setIsSearchingEditInviter(true);
              axios.get(`/api/admin/users?query=${encodeURIComponent(editSearchInviteCode)}&pageSize=5`)
                  .then(res => {
                      setEditInviterResults(res.data.list || []);
                  })
                  .catch(() => {})
                  .finally(() => setIsSearchingEditInviter(false));
          }
      }, 500);
      return () => clearTimeout(handler);
  }, [editSearchInviteCode]);
  
  const selectEditInviter = (user: User) => {
        setSelectedEditInviter(user);
        // Use localId if available (for frequent agents which return uhdMemberId as id), otherwise use id
        setEditForm(prev => ({ ...prev, inviterId: String(user.localId || user.id) }));
        setEditSearchInviterQuery('');
        setEditInviterResults([]);
      
      // Auto-fill and lock invite code
      const inviteCode = user.inviteCode || '';
      setEditSearchInviteCode(inviteCode);
      if (inviteCode) {
          setEditInviteCodeCheckStatus('valid');
          setEditInviteCodeCheckMessage(`有效 (属于: ${user.username})`);
      } else {
          setEditInviteCodeCheckStatus('idle');
          setEditInviteCodeCheckMessage('');
      }
  };

  const [isExpandedAdmin, setIsExpandedAdmin] = useState(false);
  const [isExpandedAgent, setIsExpandedAgent] = useState(false);

  // Group users by role
  const normalUsers = users.filter(u => u.role !== 'admin' && u.role !== 'agent');
  
  const fetchUsers = (silent = false, currentPage = page, currentQuery = debouncedQuery, currentFilter = filter, currentSort = sortOrder, currentSortBy = sortBy) => {
    if (!silent) setLoading(true);
    setError(null);
    // Stale-response guard: a slow earlier request must never overwrite the
    // results of a newer one (deep link, or fast typing in the search box).
    const seq = (fetchSeqRef.current += 1);
    axios.get(`/api/admin/users?page=${currentPage}&pageSize=${pageSize}&query=${encodeURIComponent(currentQuery)}&filter=${currentFilter}&expiringDays=${expiringDays}&sortBy=${currentSortBy}&order=${currentSort}`)
        .then(res => {
            if (seq !== fetchSeqRef.current) return;
            if (res.data.list) {
                setUsers(res.data.list);
                if (res.data.admins) {
                    setAdminUsers(res.data.admins);
                }
                if (res.data.agents) {
                    setAgentUsers(res.data.agents);
                }
                setTotal(res.data.total || 0);
                if (res.data.missingPasswordCount !== undefined) {
                    setMissingPasswordCount(res.data.missingPasswordCount);
                }
                if (res.data.lifecycleStats) {
                    setLifecycleStats(res.data.lifecycleStats);
                    if (res.data.lifecycleStats.expiringDays) setExpiringDays(res.data.lifecycleStats.expiringDays);
                }
                if (res.data.latestBackupTime) {
                    setLatestBackupTime(res.data.latestBackupTime);
                }
            } else {
                setUsers(Array.isArray(res.data) ? res.data : []);
            }
        })
        .catch(err => {
            console.error('Failed to fetch users:', err);
            // Upstream's list error state copy is 「加载失败，请刷新重试」; a server
            // message (e.g. 403) still wins when there is one.
            const listError = err.response?.data?.error || '加载失败，请刷新重试';
            setError(listError);
            if (!silent) toast.error(listError);
        })
        .finally(() => {
            if (!silent && seq === fetchSeqRef.current) setLoading(false);
        });
  };

  /**
   * Deep link from 兑换记录 (clicking a username): `?user_id=<local id>`.
   * Upstream passes the id through router state; we use a query param. Read
   * after mount so the server render stays param-free and hydration matches.
   */
  useEffect(() => {
      const userId = new URLSearchParams(window.location.search).get('user_id');
      if (userId && /^\d+$/.test(userId)) {
          setSearchQuery(userId);
      }
      setDeepLinkApplied(true);
  }, []);

  // Debounce search query
  useEffect(() => {
      const handler = setTimeout(() => {
          setDebouncedQuery(searchQuery);
          setPage(1); // Reset to first page on search
          
          // 只有当有搜索内容时才立即触发搜索
          if (searchQuery) {
              fetchUsers(false, 1, searchQuery, filter, sortOrder, sortBy);
          }
      }, 500); // 500ms delay
      return () => clearTimeout(handler);
  }, [searchQuery, sortOrder, sortBy]); // Add sortBy to dependency

  // Poll for sync and refresh
  useEffect(() => {
      // Hold the very first fetch until the deep link is applied (see above).
      if (!deepLinkApplied) return;
      // 如果正在搜索（searchQuery 不为空），则不进行自动轮询刷新，防止搜索结果被覆盖
      if (searchQuery) return;

      fetchUsers(false, page, debouncedQuery, filter, sortOrder, sortBy);
      
      // Trigger silent background sync on mount
      axios.post('/api/admin/sync-users').catch(e => console.error('Initial background sync failed', e));

      // 3. 减少轮询频率
      // Poll for local updates every 30 seconds (silent refresh) - increased from 10s to 30s
      const refreshInterval = setInterval(() => {
          if (!searchQuery && !loading) {
            fetchUsers(true, page, debouncedQuery, filter, sortOrder, sortBy);
          }
      }, 30000);

      // 4. 移除或增加后台同步间隔
      // const syncInterval = setInterval(() => {
      //    axios.post('/api/admin/sync-users').catch(e => console.error('Periodic background sync failed', e));
      // }, 600000); // 10 minutes

      return () => {
          clearInterval(refreshInterval);
          // clearInterval(syncInterval);
      };
  }, [page, pageSize, debouncedQuery, filter, searchQuery, sortOrder, sortBy, expiringDays, deepLinkApplied]); // Re-run effect when params change

  const handleSort = (field: string) => {
      if (sortBy === field) {
          setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
      } else {
          setSortBy(field);
          setSortOrder('desc');
      }
  };

  const SortableHeader = ({ field, label, width, className }: { field: string, label: string, width?: string, className?: string }) => (
      <th 
          className={`px-6 py-3 text-left text-sm font-medium text-gray-500 uppercase tracking-wider cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700/50 transition-colors select-none whitespace-nowrap ${width || ''} ${className || ''}`}
          onClick={() => handleSort(field)}
      >
          <div className="flex items-center gap-1">
              {label}
              <div className="flex flex-col">
                  <ChevronUp className={`w-3 h-3 -mb-1 ${sortBy === field && sortOrder === 'asc' ? 'text-blue-600' : 'text-gray-300'}`} />
                  <ChevronDown className={`w-3 h-3 ${sortBy === field && sortOrder === 'desc' ? 'text-blue-600' : 'text-gray-300'}`} />
              </div>
          </div>
      </th>
  );

  const [showAgentModal, setShowAgentModal] = useState(false);
  const [agentForm, setAgentForm] = useState({ discount: 80 });
  const [showUserConfirmModal, setShowUserConfirmModal] = useState(false);

  const openAgentModal = (user: User) => {
      setSelectedUser(user);
      setAgentForm({ discount: user.agentDiscount || 80 });
      setShowAgentModal(true);
  };

  const openUserConfirmModal = (user: User) => {
      setSelectedUser(user);
      setShowUserConfirmModal(true);
  };

  const handleAgentSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!selectedUser) return;
      
      try {
          await axios.put('/api/admin/users', { 
              id: selectedUser.localId || selectedUser.id, 
              role: 'agent', 
              agentDiscount: agentForm.discount 
          });
          toast.success('设置代理商成功');
          setShowAgentModal(false);
          await autoSync();
          fetchUsers(true);
      } catch (e) {
          toast.error('设置失败');
      }
  };

  const [showAdminConfirmModal, setShowAdminConfirmModal] = useState(false);
  const [showRevokeAdminModal, setShowRevokeAdminModal] = useState(false);

  const openAdminConfirmModal = (user: User) => {
      setSelectedUser(user);
      setShowAdminConfirmModal(true);
  };

  const openRevokeAdminModal = (user: User) => {
      setSelectedUser(user);
      setShowRevokeAdminModal(true);
  };

  const handleAdminConfirm = async () => {
      if (!selectedUser) return;
      try {
          await axios.put('/api/admin/users', { 
              id: selectedUser.localId || selectedUser.id, 
              role: 'admin', 
              agentDiscount: null 
          });
          toast.success('已设为管理员');
          setShowAdminConfirmModal(false);
          await autoSync();
          fetchUsers(true);
      } catch (e) {
          toast.error('设置失败');
      }
  };

  const handleRevokeAdmin = async () => {
      if (!selectedUser) return;
      try {
          await axios.put('/api/admin/users', { 
              id: selectedUser.localId || selectedUser.id, 
              role: 'user', 
              agentDiscount: null 
          });
          toast.success('已取消管理员权限');
          setShowRevokeAdminModal(false);
          await autoSync();
          fetchUsers(true);
      } catch (e) {
          toast.error('设置失败');
      }
  };

  const handleUserConfirm = async () => {
      if (!selectedUser) return;
      try {
          await axios.put('/api/admin/users', { 
              id: selectedUser.localId || selectedUser.id, 
              role: 'user', 
              agentDiscount: null 
          });
          toast.success('已降级为普通用户');
          setShowUserConfirmModal(false);
          await autoSync();
          fetchUsers(true);
      } catch (e) {
          toast.error('设置失败');
      }
  };

  const handleUpdate = async (id: string, role: string, rate: string) => {
    // Deprecated in favor of modals
  };

  // Upstream's user drawer: one Sheet, four tabs, opened from the row menu.
  const [drawerUser, setDrawerUser] = useState<DrawerUser | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('edit');
  const [drawerOpen, setDrawerOpen] = useState(false);

  /** Maps a list row onto the drawer's narrower view model. */
  const openDrawer = (user: User, tab: DrawerTab = 'edit') => {
    if (!user.localId) {
      toast.error('该用户尚未同步到本地，无法管理');
      return;
    }
    setDrawerUser({
      id: Number(user.localId),
      displayId: String(user.uhdMemberId || user.localId),
      name: user.username,
      balance: Number(user.balance) || 0,
      // The list shows '-' when the upstream mirror has no code yet.
      inviteCode: user.inviteCode && user.inviteCode !== '-' ? user.inviteCode : '',
      adminRole: user.adminRole ?? null,
      sessionCount: user.session_count ?? 0,
    });
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const closeDrawer = () => {
    setDrawerOpen(false);
    // Upstream unmounts the Sheet 300ms after it starts leaving.
    setTimeout(() => setDrawerUser(null), 300);
  };

  // Bulk Delete State
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [bulkDeleteMode, setBulkDeleteMode] = useState<'selected' | 'expired'>('selected');
  const [deleteProgress, setDeleteProgress] = useState({ total: 0, processed: 0 });
  const [isDeleting, setIsDeleting] = useState(false);

  const handleBulkDeleteSelected = () => {
      if (selectedUserIds.size === 0) {
          toast.error('请先选择用户');
          return;
      }
      setBulkDeleteMode('selected');
      setShowBulkDeleteModal(true);
  };

  const handleBulkDeleteExpired = () => {
      setBulkDeleteMode('expired');
      setShowBulkDeleteModal(true);
  };

  const confirmBulkDelete = async () => {
      setIsDeleting(true);
      setLoading(true);
      setDeleteProgress({ total: 0, processed: 0 });

      try {
          let idsToDelete: number[] = [];

          if (bulkDeleteMode === 'selected') {
              idsToDelete = Array.from(selectedUserIds).map(id => parseInt(id));
          } else {
              // Fetch only the IDs needed by the delete workflow. Sending the
              // full user rows to the browser would expose unrelated profile
              // fields and made pageSize effectively unbounded.
              try {
                  const res = await axios.get('/api/admin/users/expired-ids');
                  if (Array.isArray(res.data.ids)) {
                      idsToDelete = res.data.ids.filter((id: unknown): id is number => Number.isSafeInteger(id));
                  }
              } catch (e) {
                  toast.error('获取过期用户列表失败');
                  throw e;
              }
          }

          if (idsToDelete.length === 0) {
              toast.error('没有找到可删除的用户');
              setIsDeleting(false);
              setLoading(false);
              setShowBulkDeleteModal(false);
              return;
          }

          setDeleteProgress({ total: idsToDelete.length, processed: 0 });

          const CHUNK_SIZE = 20; // Delete 20 users per request
          let successCount = 0;
          let failCount = 0;

          for (let i = 0; i < idsToDelete.length; i += CHUNK_SIZE) {
              const chunk = idsToDelete.slice(i, i + CHUNK_SIZE);
              try {
                  const res = await axios.delete('/api/admin/users', { data: { ids: chunk } });
                  if (res.data.success) {
                      successCount += (res.data.count || chunk.length);
                      failCount += (res.data.failed || 0);
                  } else {
                      failCount += chunk.length;
                  }
              } catch (e) {
                  console.error('Chunk delete failed', e);
                  failCount += chunk.length;
              }
              
              // Update progress
              setDeleteProgress(prev => ({ ...prev, processed: Math.min(prev.total, i + CHUNK_SIZE) }));
              // Small delay for UI update and throttle requests (0.5s per chunk)
              await new Promise(resolve => setTimeout(resolve, 500));
          }

          toast.success(`批量删除完成: 成功 ${successCount} 个` + (failCount > 0 ? `，失败 ${failCount} 个` : ''));
          setSelectedUserIds(new Set());
          setShowBulkDeleteModal(false);
          await autoSync();
          fetchUsers(true);

      } catch (error: any) {
          console.error('Bulk delete failed:', error);
          toast.error(error.response?.data?.error || '批量删除失败');
      } finally {
          setLoading(false);
          setIsDeleting(false);
      }
  };

  // Export/Import State
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [openDropdown, setOpenDropdown] = useState<'export-all' | 'export-selected' | null>(null);

  const exportAllRef = useRef<HTMLDivElement>(null);
  const exportSelectedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        exportAllRef.current &&
        !exportAllRef.current.contains(event.target as Node) &&
        exportSelectedRef.current &&
        !exportSelectedRef.current.contains(event.target as Node)
      ) {
        setOpenDropdown(null);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const toggleSelectUser = (id: string | number) => {
      const strId = String(id);
      const newSet = new Set(selectedUserIds);
      if (newSet.has(strId)) newSet.delete(strId);
      else newSet.add(strId);
      setSelectedUserIds(newSet);
  };

  const toggleSelectAll = (targetUsers: User[]) => {
      const allSelected = targetUsers.length > 0 && targetUsers.every(u => selectedUserIds.has(String(u.id)));
      const newSet = new Set(selectedUserIds);
      targetUsers.forEach(u => {
          const strId = String(u.id);
          if (allSelected) newSet.delete(strId);
          else newSet.add(strId);
      });
      setSelectedUserIds(newSet);
  };

  const handleExport = async (selectedOnly = false, format: 'json' | 'csv' = 'json') => {
      setIsExporting(true);
      try {
          let url = '/api/admin/users/export';
          const params = new URLSearchParams();
          if (selectedOnly) {
              const ids = Array.from(selectedUserIds).join(',');
              if (!ids) {
                  toast.error('请先选择用户');
                  setIsExporting(false);
                  return;
              }
              params.append('ids', ids);
          }
          params.append('format', format);
          
          url += `?${params.toString()}`;
          
          // Trigger download
          window.location.href = url;
          toast.success('开始下载...');
      } catch (e) {
          toast.error('导出失败');
      } finally {
          setIsExporting(false);
      }
  };

  const handleImport = async (file: File) => {
      if (!file) return;
      setImporting(true);
      const reader = new FileReader();
      
      const processImport = async (data: any) => {
          try {
              // Pre-check data length
              const items = Array.isArray(data) ? data : [data];
              if (items.length === 0) {
                  toast.error('没有解析到任何用户数据');
                  setImporting(false);
                  return;
              }

              // Initialize progress
              setImportProgress({ current: 0, total: items.length });
              // Close file selection modal to show progress cleanly
              setIsImportModalOpen(false);

              let totalSuccess = 0;
              let totalSkipped = 0;
              let allErrors: string[] = [];
              
              const CHUNK_SIZE = 5; // Batch size to avoid timeout and track progress
              const chunks = [];
              for (let i = 0; i < items.length; i += CHUNK_SIZE) {
                  chunks.push(items.slice(i, i + CHUNK_SIZE));
              }

              for (let i = 0; i < chunks.length; i++) {
                  const chunk = chunks[i];
                  try {
                      const res = await axios.post('/api/admin/users/import', chunk);
                      if (res.data) {
                          totalSuccess += res.data.count || 0;
                          totalSkipped += res.data.skipped || 0;
                          if (res.data.errors) {
                              allErrors = [...allErrors, ...res.data.errors];
                          }
                      }
                  } catch (err: any) {
                      console.error('Chunk import failed:', err);
                      const errorMsg = err.response?.data?.error || err.message || '未知错误';
                      allErrors.push(`批次 ${i+1} 导入失败: ${errorMsg}`);
                  }
                  
                  // Update progress
                  setImportProgress(prev => ({ ...prev, current: Math.min(prev.total, (i + 1) * CHUNK_SIZE) }));
              }

              // Final result logic
              const finalResult: ImportResult = {
                  success: totalSuccess > 0,
                  count: totalSuccess,
                  skipped: totalSkipped,
                  errors: allErrors,
                  message: `成功处理 ${totalSuccess} 个用户，跳过/失败 ${totalSkipped} 个用户`
              };

              setImportResult(finalResult);
              
              // Refresh list immediately
              await fetchUsers(true);
              
              // Then sync (optional, since import now handles creation, but sync handles deletion/updates)
              // We can skip sync or run it silently
              try {
                  await axios.post('/api/admin/sync-users');
                  fetchUsers(true);
              } catch (e) {
                  console.warn('Post-import sync failed', e);
                  // Don't error toast here as we have the result modal
              }

          } catch (error: any) {
              console.error(error);
              setImportResult({
                  success: false,
                  count: 0,
                  skipped: 0,
                  errors: [error.message || '导入出错'],
                  message: '导入过程发生异常'
              });
          } finally {
              setImporting(false);
              setImportProgress({ current: 0, total: 0 }); // Reset progress
          }
      };

      reader.onload = async (e) => {
          let content = e.target?.result as string;
          if (!content) {
              setImporting(false);
              return;
          }

          // Remove BOM if present
          if (content.charCodeAt(0) === 0xFEFF) {
              content = content.slice(1);
          }

          if (file.name.endsWith('.csv')) {
              const Papa = (await import('papaparse')).default;
              Papa.parse(content, {
                  header: true,
                  skipEmptyLines: true,
                  complete: (results) => {
                      if (results.data.length === 0) {
                          toast.error('CSV 文件为空或格式错误');
                          setImporting(false);
                          return;
                      }

                      const data = results.data.map((row: any) => {
                          // Clean keys (trim spaces, remove quotes) and create a clean row
                          const cleanRow: any = {};
                          Object.keys(row).forEach(k => {
                              const cleanKey = k.trim().replace(/^"|"$/g, '');
                              cleanRow[cleanKey] = row[k];
                          });

                          // Basic type conversion for critical fields
                          if (cleanRow.id) cleanRow.id = parseInt(cleanRow.id);
                          if (cleanRow.balance) cleanRow.balance = parseFloat(cleanRow.balance);
                          if (cleanRow.commissionBalance) cleanRow.commissionBalance = parseFloat(cleanRow.commissionBalance);
                          if (cleanRow.trafficUsed) cleanRow.trafficUsed = parseFloat(cleanRow.trafficUsed);
                          if (cleanRow.trafficLimit) cleanRow.trafficLimit = parseFloat(cleanRow.trafficLimit);
                          if (cleanRow.inviterId) cleanRow.inviterId = cleanRow.inviterId ? parseInt(cleanRow.inviterId) : null;
                          if (cleanRow.planId) cleanRow.planId = cleanRow.planId ? parseInt(cleanRow.planId) : null;
                          if (cleanRow.agentDiscount) cleanRow.agentDiscount = cleanRow.agentDiscount ? parseFloat(cleanRow.agentDiscount) : null;
                          if (cleanRow.trafficResetDay) cleanRow.trafficResetDay = cleanRow.trafficResetDay ? parseInt(cleanRow.trafficResetDay) : null;
                          
                          return cleanRow;
                      });
                      
                      // Validation check: ensure username exists
                      const validData = data.filter((row: any) => row.username);
                      if (validData.length === 0 && data.length > 0) {
                          toast.error('CSV 格式错误：未找到有效的 username 列。请检查表头是否正确。');
                          setImporting(false);
                          return;
                      }

                      processImport(data);
                  },
                  error: (error: any) => {
                      console.error('CSV Parse Error:', error);
                      toast.error('CSV 解析失败: ' + error.message);
                      setImporting(false);
                  }
              });
          } else {
              try {
                  const json = JSON.parse(content);
                  processImport(json);
              } catch (error: any) {
                  console.error('JSON Parse Error:', error);
                  toast.error('JSON 解析失败');
                  setImporting(false);
              }
          }
      };
      reader.readAsText(file);
  };

  const handleManualSync = async () => {
      setIsSyncing(true);
      try {
          await axios.post('/api/admin/sync-users');
          toast.success('同步指令已发送');
          fetchUsers(true);
      } catch (error) {
          toast.error('同步失败');
      } finally {
          setIsSyncing(false);
      }
  }

  const [showCreateSuccessModal, setShowCreateSuccessModal] = useState(false);
  const [createdUser, setCreatedUser] = useState<any>(null);
  const [temporaryPassword, setTemporaryPassword] = useState('');

  const handleCreateSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      
      // Password length validation
      if (createForm.username.length < 3 || createForm.username.length > 16) {
          toast.error('用户名长度必须在 3-16 个字符之间');
          return;
      }
      if (createForm.password.length < 8 || createForm.password.length > 32) {
          toast.error('密码长度必须在 8-32 个字符之间');
          return;
      }

      // Invite Code Validation
      if (createForm.inviteCode && inviteCodeCheckStatus === 'invalid') {
          toast.error('填写的邀请码无效，请修正或留空');
          return;
      }
      if (createForm.inviteCode && inviteCodeCheckStatus === 'checking') {
          toast.error('正在验证邀请码，请稍候');
          return;
      }

      setLoading(true);
      try {
          const newUserInfo = {
              username: createForm.username,
              plainPassword: createForm.password,
              trafficLimit: createForm.trafficLimit,
              expireDate: createForm.expireDate || new Date(Date.now() + (typeof createForm.days === 'number' ? createForm.days : 30) * 24 * 60 * 60 * 1000).toISOString(),
              trafficResetDay: new Date().getDate()
          };

          const res = await axios.post('/api/admin/users', createForm);
          toast.success('用户创建成功');
          setShowCreateModal(false);
          const now = new Date();
          const offset = now.getTimezoneOffset() * 60000;
          const localDate = new Date(now.getTime() - offset);
          const formattedDate = localDate.toISOString().slice(0, 16);

          setCreateForm({ 
              username: '', 
              password: '', 
              days: 0, 
              expireDate: formattedDate,
              trafficLimit: 300, 
              inviteCode: '',
              email: '',
              balance: 0,
              note: ''
          });
          setUsernameCheckStatus('idle');
          setUsernameCheckMessage('');
          setPasswordCheckStatus('idle');
          setSelectedInviter(null);
          
          // Show success modal
          const passwordForOneTimeDisplay = createForm.password;
          if (res.data.user) {
              setCreatedUser({
                  ...res.data.user,
                  hasRecoverablePassword: true
              });
          } else {
              setCreatedUser(newUserInfo);
          }
          // The API intentionally never echoes credentials. Keep the value only
          // in this component's memory for the one-time success dialog.
          setTemporaryPassword(passwordForOneTimeDisplay);
          setShowCreateSuccessModal(true);

          await autoSync();
          fetchUsers(true);

      } catch (error: any) {
          toast.error(error.response?.data?.error || '创建失败');
      } finally {
          setLoading(false);
      }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!selectedUser) return;

      // Password length validation (only if password is being changed)
      if (editForm.username && (editForm.username.length < 3 || editForm.username.length > 16)) {
          toast.error('用户名长度必须在 3-16 个字符之间');
          return;
      }
      if (editForm.password && (editForm.password.length < 8 || editForm.password.length > 32)) {
          toast.error('密码长度必须在 8-32 个字符之间');
          return;
      }

      // Invite Code Validation
      if (editForm.inviteCode && editForm.inviteCode !== selectedUser.inviteCode) {
          if (!/^[A-Z0-9]{6}$/.test(editForm.inviteCode)) {
              toast.error('邀请码格式错误：必须为6位大写字母或数字');
              return;
          }
      }

      setLoading(true);
      try {
          const updateData: any = {};
          
          // Invite Code Validation for Binding
          if (editSearchInviteCode) {
              if (editInviteCodeCheckStatus === 'invalid') {
                  toast.error('填写的绑定邀请码无效，请修正或留空');
                  setLoading(false);
                  return;
              }
              if (editInviteCodeCheckStatus === 'checking') {
                  toast.error('正在验证邀请码，请稍候');
                  setLoading(false);
                  return;
              }
              // Add bindInviteCode if user entered one and didn't select an inviter by ID
              if (!editForm.inviterId) {
                 updateData.bindInviteCode = editSearchInviteCode;
              }
          }

          if (editForm.username && editForm.username !== selectedUser.username) {
              updateData.username = editForm.username;
          }
          if (editForm.password) updateData.password = editForm.password;
          
          if (editForm.email !== (selectedUser.email || '')) updateData.email = editForm.email;
          if (editForm.balance !== (selectedUser.balance || 0)) updateData.balance = editForm.balance;
          if (editForm.commissionBalance !== (selectedUser.commissionBalance || 0)) updateData.commissionBalance = editForm.commissionBalance;
          
          // Dates
          if (editForm.createdAt) updateData.createdAt = new Date(editForm.createdAt).toISOString();
          
          // Logic: If days is provided (relative adjustment), use days and let backend handle "reset if expired" logic.
          // If days is 0 (manual date selection), use expireDate.
          if (typeof editForm.days === 'number' && editForm.days !== 0) {
              updateData.days = editForm.days;
          } else if (editForm.expireDate) {
              updateData.expireDate = new Date(editForm.expireDate).toISOString();
          }

          // Inviter & Invite Code
          if (editForm.inviterId && editForm.inviterId !== (selectedUser.inviter?.id ? String(selectedUser.inviter.id) : '')) {
              updateData.inviterId = parseInt(editForm.inviterId);
          } else if (editForm.inviterId === '' && selectedUser.inviter?.id) {
              updateData.inviterId = null; // Explicitly remove inviter if cleared
          }
          
          if (editForm.inviteCode !== (selectedUser.inviteCode || '')) updateData.inviteCode = editForm.inviteCode;
          
          if (editForm.trafficLimit !== (selectedUser.trafficLimit || 0)) updateData.trafficLimit = editForm.trafficLimit;
          if (editForm.trafficUsed !== (selectedUser.trafficUsed || 0)) updateData.trafficUsed = editForm.trafficUsed;
          
          // Note update logic - explicit comparison
          const currentNote = selectedUser.note || '';
          const newNote = editForm.note || '';
          if (newNote !== currentNote) {
              updateData.note = newNote;
          }

          const targetId = selectedUser.localId || selectedUser.id;
          await axios.put(`/api/admin/users/${targetId}`, updateData);
          toast.success('用户更新成功');
          setShowEditModal(false);
          await autoSync();
          fetchUsers(true);
      } catch (error: any) {
          toast.error(error.response?.data?.error || '更新失败');
      } finally {
          setLoading(false);
      }
  };

  const openEditModal = (user: User) => {
      setSelectedUser(user);
      setEditForm({
          username: user.username,
          password: '',
          email: user.email || '',
          balance: user.balance || 0,
          commissionBalance: user.commissionBalance || 0,
          createdAt: user.createdAt ? new Date(user.createdAt).toISOString().slice(0, 16) : '',
          inviterId: user.inviter?.id ? String(user.inviter.id) : '',
          inviteCode: user.inviteCode || '',
          days: 0,
          expireDate: user.expireDate ? new Date(user.expireDate).toISOString().slice(0, 16) : '',
          trafficLimit: user.trafficLimit || 0,
          trafficUsed: user.trafficUsed || 0,
          note: user.note || ''
      });
      
      setEditSearchInviterQuery('');
      setEditInviterResults([]);
      setSelectedEditInviter((user.inviter as any) || null);
      setEditSearchInviteCode('');

      setEditUsernameCheckStatus('idle');
      setEditUsernameCheckMessage('');
      setEditPasswordCheckStatus('idle');
      setUserInviteCodeCheckStatus('idle');
      setUserInviteCodeCheckMessage('');
      setShowEditModal(true);
      
      if (user.localId || user.id) {
          axios.get(`/api/admin/users/${user.localId || user.id}`)
              .then(res => {
                  const freshUser = res.data;
                  if (freshUser) {
                      setEditForm(prev => ({
                          ...prev,
                          trafficLimit: freshUser.trafficLimit || 0,
                          trafficUsed: freshUser.trafficUsed || 0,
                          username: freshUser.username,
                          email: freshUser.email || '',
                          balance: freshUser.balance || 0,
                          commissionBalance: freshUser.commissionBalance || 0,
                          createdAt: freshUser.createdAt ? new Date(freshUser.createdAt).toISOString().slice(0, 16) : '',
                          inviterId: freshUser.inviter?.id ? String(freshUser.inviter.id) : '',
                          inviteCode: freshUser.inviteCode || '',
                          expireDate: freshUser.expireDate ? new Date(freshUser.expireDate).toISOString().slice(0, 16) : '',
                          note: freshUser.note || ''
                      }));
                      setSelectedUser(prev => prev ? { ...prev, ...freshUser } : freshUser);
                      // Update inviter display
                      setSelectedEditInviter((freshUser.inviter as any) || null);
                  }
              })
              .catch(err => console.error('Failed to fetch fresh user details:', err));
      }
  };

  const copyToClipboard = async (text: string, message = '已复制到剪贴板') => {
      const copied = await copyText(text);
      copied ? toast.success(message) : toast.error('复制失败，请手动复制');
  };

  const createDialogRef = useDialogAccessibility(showCreateModal, () => setShowCreateModal(false));
  const editDialogRef = useDialogAccessibility(showEditModal, () => setShowEditModal(false));
  const agentDialogRef = useDialogAccessibility(showAgentModal, () => setShowAgentModal(false));
  const userConfirmDialogRef = useDialogAccessibility(showUserConfirmModal, () => setShowUserConfirmModal(false));
  const adminConfirmDialogRef = useDialogAccessibility(showAdminConfirmModal, () => setShowAdminConfirmModal(false));
  const revokeAdminDialogRef = useDialogAccessibility(showRevokeAdminModal, () => setShowRevokeAdminModal(false));
  const createSuccessDialogRef = useDialogAccessibility(showCreateSuccessModal, () => setShowCreateSuccessModal(false));
  const importDialogRef = useDialogAccessibility(isImportModalOpen, () => setIsImportModalOpen(false));
  const bulkDeleteDialogRef = useDialogAccessibility(showBulkDeleteModal, () => {
      if (!isDeleting) setShowBulkDeleteModal(false);
  });

  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "never"}>
    <div className="space-y-6 w-full">
      {/* Header Section */}
      {missingPasswordCount > 0 && (
          <motion.div 
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-900/30 p-4 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-4"
          >
              <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-yellow-100 dark:bg-yellow-900/40 flex items-center justify-center shrink-0">
                      <AlertCircle className="w-5 h-5 text-yellow-600 dark:text-yellow-400" />
                  </div>
                  <div>
                      <h3 className="text-sm font-semibold text-yellow-800 dark:text-yellow-300">
                          发现 {missingPasswordCount} 位用户缺失密码记录
                      </h3>
                      <p className="text-xs text-yellow-600 dark:text-yellow-400 mt-0.5">
                          这些用户的密码未存储在本地数据库中，无法自动同步到上游。建议尽快手动补充。
                      </p>
                  </div>
              </div>
              <button 
                  onClick={() => {
                      if (filter === 'missing_password') {
                          setFilter('');
                          setPage(1);
                      } else {
                          setFilter('missing_password');
                          setPage(1);
                      }
                  }}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                      filter === 'missing_password'
                          ? 'bg-yellow-200 dark:bg-yellow-800 text-yellow-900 dark:text-yellow-100'
                          : 'bg-white dark:bg-gray-800 border border-yellow-200 dark:border-yellow-900/30 text-yellow-700 dark:text-yellow-300 hover:bg-yellow-50 dark:hover:bg-yellow-900/20'
                  }`}
              >
                  {filter === 'missing_password' ? '显示所有用户' : '查看这些用户'}
              </button>
          </motion.div>
      )}

      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white dark:bg-gray-800 p-6 rounded-2xl shadow-sm border border-gray-100 dark:border-gray-700">
        <div>
           <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white flex items-center gap-2">
               <Users className="w-6 h-6 text-blue-600 dark:text-blue-400" />
               用户管理
           </h1>
           <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">管理后台所有用户账户</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3 w-full md:w-auto items-center">
            {/* Search */}
            <div className="relative group w-full sm:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 group-focus-within:text-blue-500 transition-colors" />
                <input 
                    type="text" 
                    placeholder="搜索用户名/ID/邮箱" 
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-10 pr-4 py-2 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 w-full transition-all"
                />
            </div>
            
            {/* Buttons */}
            <div className="flex items-center gap-2 w-full sm:w-auto">
                <button 
                    onClick={() => setShowCreateModal(true)} 
                    disabled={loading}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-medium hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all shadow-sm"
                >
                    <UserIcon className="w-4 h-4" />
                    <span className="hidden sm:inline">新增用户</span>
                </button>

                <button 
                    onClick={handleManualSync} 
                    disabled={isSyncing || loading}
                    title="刷新用户列表"
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/50 focus:outline-none focus:ring-2 focus:ring-gray-200 dark:focus:ring-gray-700 transition-all disabled:opacity-50 shadow-sm"
                >
                    <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
                    <span className="hidden sm:inline">同步</span>
                </button>



                <button
                    onClick={() => setShowNotifyModal(true)}
                    className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-all shadow-sm whitespace-nowrap focus:outline-none focus:ring-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700/50 focus:ring-gray-200 dark:focus:ring-gray-700"
                    title="按生命周期批量发送到期提醒"
                >
                    <Bell className="w-4 h-4" />
                    <span>到期通知</span>
                </button>
            </div>
        </div>
      </div>

      {/* Lifecycle Segment Bar */}
      <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 p-4 flex flex-col lg:flex-row lg:items-center gap-3"
      >
          <div className="flex flex-wrap items-center gap-2">
              {[
                  { key: '', label: '全部用户', count: null, icon: Users, tone: 'blue' },
                  { key: 'active', label: '有效订阅', count: lifecycleStats?.active ?? null, icon: Check, tone: 'emerald' },
                  { key: 'expiring', label: `即将到期`, count: lifecycleStats?.expiring ?? null, icon: Clock, tone: 'amber' },
                  { key: 'expired', label: '已到期', count: lifecycleStats?.expired ?? null, icon: AlertCircle, tone: 'red' },
                  { key: 'never', label: '从未设置到期', count: lifecycleStats?.never ?? null, icon: UserMinus, tone: 'gray' },
              ].map((item) => {
                  const activeChip = filter === item.key && !(item.key === '' && filter === 'missing_password');
                  const Icon = item.icon;
                  const tones: Record<string, string> = {
                      blue: 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/60 dark:bg-blue-900/30 dark:text-blue-300',
                      emerald: 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-500/60 dark:bg-emerald-900/30 dark:text-emerald-300',
                      amber: 'border-amber-500 bg-amber-50 text-amber-700 dark:border-amber-500/60 dark:bg-amber-900/30 dark:text-amber-300',
                      red: 'border-red-500 bg-red-50 text-red-700 dark:border-red-500/60 dark:bg-red-900/30 dark:text-red-300',
                      gray: 'border-gray-400 bg-gray-100 text-gray-700 dark:border-gray-500 dark:bg-gray-700 dark:text-gray-200',
                  };
                  return (
                      <button
                          key={item.key || 'all'}
                          onClick={() => { setFilter(item.key); setPage(1); setSelectedUserIds(new Set()); }}
                          className={clsx(
                              'flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition-all shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20',
                              activeChip
                                  ? tones[item.tone]
                                  : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700/50'
                          )}
                          aria-pressed={activeChip}
                      >
                          <Icon className="w-4 h-4" />
                          <span>{item.label}</span>
                          {item.count !== null && (
                              <span className={clsx(
                                  'rounded-full px-1.5 py-0.5 text-xs font-mono',
                                  activeChip ? 'bg-white/70 dark:bg-black/20' : 'bg-gray-100 dark:bg-gray-700'
                              )}>{item.count}</span>
                          )}
                      </button>
                  );
              })}
          </div>

          <div className="flex flex-wrap items-center gap-3 lg:ml-auto text-sm text-gray-500 dark:text-gray-400">
              <label className="flex items-center gap-2">
                  <span>即将到期窗口</span>
                  <input
                      type="number"
                      min={1}
                      max={90}
                      value={expiringDays}
                      onChange={(e) => setExpiringDays(Math.min(90, Math.max(1, Number(e.target.value) || 1)))}
                      className="w-20 px-2 py-1.5 bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg text-sm text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                      aria-label="即将到期窗口天数"
                  />
                  <span>天</span>
              </label>
              {filter === 'expiring' && (
                  <button
                      onClick={() => setShowNotifyModal(true)}
                      className="flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-700 border border-amber-200 transition-colors hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800 dark:hover:bg-amber-900/50"
                  >
                      <Bell className="w-4 h-4" />
                      批量提醒这批用户
                  </button>
              )}
          </div>
      </motion.div>

      {/* Table Section */}
      <div className="w-full max-w-full bg-white dark:bg-gray-800 rounded-2xl shadow-sm border border-gray-200 dark:border-gray-700 flex flex-col">
         {/* Stats Bar */}
         <div className="px-6 py-4 border-b border-gray-100 dark:border-gray-700 flex flex-wrap justify-between items-center gap-4 bg-gray-50/50 dark:bg-gray-800/50 rounded-t-2xl">
             <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                <span>总用户数:</span>
                <span className="font-mono font-bold text-gray-900 dark:text-white">{total}</span>
                {adminUsers.length > 0 && (
                    <>
                        <span className="mx-2 text-gray-300">|</span>
                        <span>管理员:</span>
                        <span className="font-mono font-bold text-red-600 dark:text-red-400">{adminUsers.length}</span>
                    </>
                )}
                {agentUsers.length > 0 && (
                    <>
                        <span className="mx-2 text-gray-300">|</span>
                        <span>代理商:</span>
                        <span className="font-mono font-bold text-purple-600 dark:text-purple-400">{agentUsers.length}</span>
                    </>
                )}
                {latestBackupTime && (() => {
                    const date = new Date(latestBackupTime);
                    const now = new Date();
                    const diffTime = Math.abs(now.getTime() - date.getTime());
                    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
                    
                    let colorClass = 'text-green-600 dark:text-green-400';
                    if (diffDays > 7) {
                        colorClass = 'text-red-600 dark:text-red-400';
                    } else if (diffDays > 3) {
                        colorClass = 'text-orange-600 dark:text-orange-400';
                    }

                    const timeStr = date.toLocaleString('zh-CN', {
                        year: 'numeric',
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: false
                    }).replace(/\//g, '-');

                    return (
                        <>
                            <span className="mx-2 text-gray-300">|</span>
                            <span>最新数据备份:</span>
                            <span className={`font-mono font-bold ${colorClass}`}>
                                {timeStr}
                                <span className="ml-1 text-xs opacity-95 font-normal">
                                    ({diffDays === 0 ? '今天' : `${diffDays}天前`})
                                </span>
                            </span>
                        </>
                    );
                })()}
             </div>
             <div className="flex items-center gap-2 ml-auto">
                 <div className="flex items-center gap-2">
                    {/* Bulk Delete Actions */}
                    {selectedUserIds.size > 0 && (
                        <button 
                            onClick={handleBulkDeleteSelected}
                            className="px-3 py-2 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/30 rounded-xl text-sm font-medium hover:bg-red-100 dark:hover:bg-red-900/30 transition-colors shadow-sm flex items-center gap-1"
                        >
                            <Trash2 className="w-4 h-4" />
                            <span>删除选中 ({selectedUserIds.size})</span>
                        </button>
                    )}

                    {filter === 'expired' && selectedUserIds.size === 0 && (
                         <button 
                            onClick={handleBulkDeleteExpired}
                            className="px-3 py-2 bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-900/30 rounded-xl text-sm font-medium hover:bg-red-100 dark:hover:bg-red-900/30 transition-colors shadow-sm flex items-center gap-1"
                        >
                            <Trash2 className="w-4 h-4" />
                            <span>清空已到期</span>
                        </button>
                    )}

                    {/* Export All Dropdown */}
                    <div className="relative" ref={exportAllRef}>
                        <button 
                            className="px-3 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-700/50 flex items-center gap-1 transition-colors shadow-sm"
                            disabled={isExporting}
                            data-dropdown-trigger="export-all"
                            onClick={(e) => {
                                e.stopPropagation();
                                setOpenDropdown(openDropdown === 'export-all' ? null : 'export-all');
                            }}
                        >
                            <span>导出全部</span>
                            <ChevronDown className="w-3 h-3" />
                        </button>
                        <AnimatePresence>
                            {openDropdown === 'export-all' && (
                                <motion.div 
                                    initial={{ opacity: 0, y: -10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -10 }}
                                    transition={{ duration: 0.2 }}
                                    className="absolute top-full left-0 mt-2 w-32 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg overflow-hidden z-30"
                                    data-dropdown-content="export-all"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <button 
                                        onClick={() => {
                                            handleExport(false, 'json');
                                            setOpenDropdown(null);
                                        }}
                                        className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-gray-700 dark:text-gray-200"
                                    >
                                        JSON 格式
                                    </button>
                                    <button 
                                        onClick={() => {
                                            handleExport(false, 'csv');
                                            setOpenDropdown(null);
                                        }}
                                        className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-gray-700 dark:text-gray-200 border-t border-gray-100 dark:border-gray-700"
                                    >
                                        CSV 格式
                                    </button>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    {/* Export Selected Dropdown */}
                    <div className="relative" ref={exportSelectedRef}>
                        <button 
                            className="px-3 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-700/50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1 transition-colors shadow-sm"
                            disabled={isExporting || selectedUserIds.size === 0}
                            data-dropdown-trigger="export-selected"
                            onClick={(e) => {
                                e.stopPropagation();
                                setOpenDropdown(openDropdown === 'export-selected' ? null : 'export-selected');
                            }}
                        >
                            <span>导出选中</span>
                            <ChevronDown className="w-3 h-3" />
                        </button>
                        <AnimatePresence>
                            {openDropdown === 'export-selected' && (
                                <motion.div 
                                    initial={{ opacity: 0, y: -10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -10 }}
                                    transition={{ duration: 0.2 }}
                                    className="absolute top-full left-0 mt-2 w-32 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-lg overflow-hidden z-30"
                                    data-dropdown-content="export-selected"
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    <button 
                                        onClick={() => {
                                            handleExport(true, 'json');
                                            setOpenDropdown(null);
                                        }}
                                        className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-gray-700 dark:text-gray-200"
                                    >
                                        JSON 格式
                                    </button>
                                    <button 
                                        onClick={() => {
                                            handleExport(true, 'csv');
                                            setOpenDropdown(null);
                                        }}
                                        className="w-full px-4 py-2 text-left text-sm hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors text-gray-700 dark:text-gray-200 border-t border-gray-100 dark:border-gray-700"
                                    >
                                        CSV 格式
                                    </button>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                    <button 
                        onClick={() => setIsImportModalOpen(true)} 
                        className="px-3 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-sm font-medium hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors shadow-sm"
                        title="导入用户数据"
                    >
                        导入
                    </button>
                 </div>
                 {loading && <div className="admin-sync-hint soft-pulse text-xs ml-2 motion-reduce:animate-none">正在更新数据...</div>}
             </div>
         </div>

         {/* Error Message */}
         {error && (
             <div className="p-4 bg-red-50 dark:bg-red-900/10 border-b border-red-100 dark:border-red-900/20 flex items-center gap-3 text-red-600 dark:text-red-400 text-sm animate-in fade-in slide-in-from-top-2">
                 <AlertCircle className="w-4 h-4 flex-shrink-0" />
                 <p>{error}</p>
                 <button onClick={() => fetchUsers()} className="underline hover:text-red-800 dark:hover:text-red-300 ml-auto font-medium">重新加载</button>
             </div>
         )}

         {/* Main Table */}
         <div className="w-full">
             {/* Admin Section */}
             {adminUsers.length > 0 && (
                <div className="mb-4 bg-red-50/50 dark:bg-red-900/10 border-b border-red-100 dark:border-red-900/20">
                    <button
                        type="button"
                        className="w-full px-6 py-3 flex items-center justify-between text-left hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                        onClick={() => setIsExpandedAdmin(!isExpandedAdmin)}
                        aria-expanded={isExpandedAdmin}
                    >
                        <div className="flex items-center gap-2">
                            <Shield className="w-4 h-4 text-red-600 dark:text-red-400" />
                            <span className="text-sm font-bold text-red-800 dark:text-red-300">管理员列表 ({adminUsers.length})</span>
                        </div>
                        <motion.div
                            animate={{ rotate: isExpandedAdmin ? 90 : 0 }}
                            transition={{ duration: 0.2 }}
                        >
                            <ChevronRight className="w-4 h-4 text-red-400" />
                        </motion.div>
                    </button>
                    
                    <AnimatePresence>
                        {isExpandedAdmin && (
                            <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: "easeInOut" }}
                                className="overflow-hidden"
                            >
                                <div className="w-full overflow-x-auto relative custom-scrollbar">
             <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="border-b border-gray-100 dark:border-gray-700 text-sm uppercase text-gray-500 dark:text-gray-400 font-semibold bg-gray-50/30 dark:bg-gray-800/80">
                                            <SortableHeader field="id" label="ID" />
                                            <SortableHeader field="username" label="用户名/远程ID" />
                                            <th className="px-6 py-4 whitespace-nowrap w-full">邮箱</th>
                                            <SortableHeader field="role" label="角色" />
                                            <th className="px-6 py-4 whitespace-nowrap">订阅信息</th>
                                            <SortableHeader field="balance" label="钱包余额" />
                                            <SortableHeader field="trafficUsed" label="流量使用" />
                                            <SortableHeader field="expireDate" label="有效期" />
                                            <th className="px-6 py-4 whitespace-nowrap">邀请码</th>
                                            <SortableHeader field="commissionBalance" label="返利佣金" />
                                            <SortableHeader field="inviter" label="上级" />
                                            <SortableHeader field="createdAt" label="创建日期" />
                                            <th className="px-6 py-4 text-right whitespace-nowrap sticky right-0 bg-gray-50 dark:bg-gray-800 z-20 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">操作</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                        {adminUsers.map((u, i) => {
                                            const daysRemaining = getRemainingDays(u.expireDate || u.expireAt);
                                            const isExpired = typeof daysRemaining === 'number' && daysRemaining <= 0;
                                            const isExpiringSoon = typeof daysRemaining === 'number' && daysRemaining > 0 && daysRemaining < 7;
                                            const trafficLimit = u.trafficLimit || 0; // GB
                                            const trafficUsed = (u.trafficUsed || 0) / 1024; // GB
                                            const trafficPercentage = trafficLimit > 0 ? (trafficUsed / trafficLimit) * 100 : 0;
                                            const isTrafficHigh = trafficPercentage > 80;

                                            return (
                                            <motion.tr 
                                                key={u.id}
                                                initial={{ opacity: 0, x: -20 }}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: i * 0.05 }}
                                                className="group hover:bg-gray-50/50 dark:hover:bg-gray-700/30 transition-colors"
                                            >
                                        <td className="px-6 py-4 whitespace-nowrap w-[100px]">
                                            <span className="font-mono text-sm font-bold text-blue-600 dark:text-blue-400">{u.localId || '0'}</span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[200px]">
                                            <div className="flex items-center gap-3">
                                                <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white shadow-sm shrink-0 bg-gradient-to-br from-red-600 to-pink-700">
                                                    {u.username.charAt(0).toUpperCase()}
                                                </div>
                                                <div className="flex flex-col">
                                                    <span className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                                        {u.username}
                                                        {u.note && <span className="text-xs font-bold text-red-500 dark:text-red-400">({u.note})</span>}
                                                        <Shield className="w-3 h-3 text-red-500" />
                                                    </span>
                                                    <div 
                                                        className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 cursor-pointer hover:text-blue-500 transition-colors group/id"
                                                        onClick={() => copyToClipboard(String(u.uhdMemberId || u.id), '已复制 ID')}
                                                        title="点击复制 ID"
                                                    >
                                                        <span className="font-mono break-all">{maskId(String(u.uhdMemberId || u.id))}</span>
                                                        <Copy className="w-3 h-3 opacity-0 group-hover/id:opacity-100 transition-opacity" />
                                                    </div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[150px]">
                                            <span className="text-sm text-gray-600 dark:text-gray-300 break-all">{u.email || '-'}</span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[100px]">
                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border bg-red-100 dark:bg-red-900/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800">
                                                <Shield className="w-3 h-3" />
                                                管理员
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <span className="text-xs text-gray-400">{u.planName || '暂无订阅'}</span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                                <span className="text-gray-400">{walletSymbol}</span>
                                                {u.balance.toFixed(2)}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[200px]">
                                            <div className="flex flex-col gap-1.5 w-full max-w-[140px]">
                                                <div className="flex justify-between text-xs mb-1">
                                                    <span className={isTrafficHigh ? "text-red-500 font-bold" : "text-gray-600 dark:text-gray-300"}>
                                                        {trafficUsed.toFixed(2)} GB
                                                    </span>
                                                    <span className="text-gray-400">
                                                        / {trafficLimit > 0 ? `${trafficLimit} GB` : '∞'}
                                                    </span>
                                                </div>
                                                <div className="h-1.5 w-full bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                                                    <div 
                                                        className={`h-full rounded-full ${isTrafficHigh ? 'bg-red-500' : 'bg-blue-500'}`}
                                                        style={{ width: `${Math.min(trafficPercentage, 100)}%` }}
                                                    />
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[150px]">
                                             <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ${
                                                isExpired
                                                    ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border-red-200 dark:border-red-800'
                                                    : isExpiringSoon 
                                                    ? 'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800'
                                                    : 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border-green-200 dark:border-green-800'
                                            }`}>
                                                <Clock className="w-3 h-3" />
                                                {isExpired ? `已过期 ${Math.abs(daysRemaining as number)} 天` : `${daysRemaining} 天`}
                                            </div>
                                            <div className="text-[10px] text-gray-400 mt-1 pl-1">
                                                {u.expireDate ? new Date(u.expireDate).toLocaleDateString() : '-'}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div 
                                                className={`font-mono text-xs bg-gray-100 dark:bg-gray-700/50 px-2 py-1 rounded text-gray-600 dark:text-gray-300 w-fit ${u.inviteCode ? 'cursor-pointer hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors active:scale-95' : ''}`}
                                                onClick={() => u.inviteCode && copyToClipboard(u.inviteCode, '已复制邀请码')}
                                                title={u.inviteCode ? "点击复制邀请码" : ""}
                                            >
                                                {u.inviteCode || '-'}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                                <span className="text-gray-400">{walletSymbol}</span>
                                                {(u.commissionBalance || 0).toFixed(2)}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            {u.inviter ? (
                                                <div className="flex flex-col">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
                                                            {u.inviter.username}
                                                        </span>
                                                        {u.inviter.note && (
                                                            <span className="text-xs font-bold text-red-500 dark:text-red-400">({u.inviter.note})</span>
                                                        )}
                                                    </div>
                                                    <span className="text-[10px] text-gray-400 font-mono">ID: {u.inviter.id}</span>
                                                </div>
                                            ) : (
                                                <span className="text-xs text-gray-400">-</span>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[150px]">
                                            <span className="font-medium text-sm text-gray-900 dark:text-white">
                                                {u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-CA') : '-'}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-right sticky right-0 bg-white dark:bg-gray-800 z-10 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">
                                            <div className="flex items-center justify-end">
                                                <ActionMenu 
                                                    user={u}
                                                    onManage={() => openDrawer(u, 'edit')}
                                                    onEdit={() => openEditModal(u)}
                                                    onSetAgent={() => openAgentModal(u)}
                                                    onSetUser={() => openUserConfirmModal(u)}
                                                    onDelete={() => openDrawer(u, 'delete')}
                                                    onSetAdmin={() => openAdminConfirmModal(u)}
                                                    onRevokeAdmin={() => openRevokeAdminModal(u)}
                                                />
                                            </div>
                                        </td>
                                            </motion.tr>
                                        );})}
                                    </tbody>
                                </table>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
             )}

             {/* Agent Section */}
             {agentUsers.length > 0 && (
                <div className="mb-4 bg-purple-50/50 dark:bg-purple-900/10 border-b border-purple-100 dark:border-purple-900/20">
                    <button
                        type="button"
                        className="w-full px-6 py-3 flex items-center justify-between text-left hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors"
                        onClick={() => setIsExpandedAgent(!isExpandedAgent)}
                        aria-expanded={isExpandedAgent}
                    >
                        <div className="flex items-center gap-2">
                            <Users className="w-4 h-4 text-purple-600 dark:text-purple-400" />
                            <span className="text-sm font-bold text-purple-800 dark:text-purple-300">代理商列表 ({agentUsers.length})</span>
                        </div>
                        <motion.div
                            animate={{ rotate: isExpandedAgent ? 90 : 0 }}
                            transition={{ duration: 0.2 }}
                        >
                            <ChevronRight className="w-4 h-4 text-purple-400" />
                        </motion.div>
                    </button>
                    
                    <AnimatePresence>
                        {isExpandedAgent && (
                            <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.3, ease: "easeInOut" }}
                                className="overflow-hidden"
                            >
                                <div className="w-full overflow-x-auto relative custom-scrollbar">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="border-b border-gray-100 dark:border-gray-700 text-sm uppercase text-gray-500 dark:text-gray-400 font-semibold bg-gray-50/30 dark:bg-gray-800/80">
                                            <SortableHeader field="id" label="ID" />
                                            <SortableHeader field="username" label="用户名/远程ID" />
                                            <th className="px-6 py-4 whitespace-nowrap w-full">邮箱</th>
                                            <SortableHeader field="role" label="角色" />
                                            <th className="px-6 py-4 whitespace-nowrap">订阅信息</th>
                                            <SortableHeader field="balance" label="钱包余额" />
                                            <SortableHeader field="trafficUsed" label="流量使用" />
                                            <SortableHeader field="expireDate" label="有效期" />
                                            <SortableHeader field="agentDiscount" label="折扣/下级" />
                                            <th className="px-6 py-4 whitespace-nowrap">邀请码</th>
                                            <SortableHeader field="commissionBalance" label="返利佣金" />
                                            <SortableHeader field="inviter" label="上级" />
                                            <SortableHeader field="createdAt" label="创建日期" />
                                            <th className="px-6 py-4 text-right whitespace-nowrap sticky right-0 bg-gray-50 dark:bg-gray-800 z-20 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">操作</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                                        {agentUsers.map((u, i) => {
                                            const daysRemaining = getRemainingDays(u.expireDate || u.expireAt);
                                            const isExpired = typeof daysRemaining === 'number' && daysRemaining <= 0;
                                            const isExpiringSoon = typeof daysRemaining === 'number' && daysRemaining > 0 && daysRemaining < 7;
                                            const trafficLimit = u.trafficLimit || 0; // GB
                                            const trafficUsed = (u.trafficUsed || 0) / 1024; // GB
                                            const trafficPercentage = trafficLimit > 0 ? (trafficUsed / trafficLimit) * 100 : 0;
                                            const isTrafficHigh = trafficPercentage > 80;

                                            return (
                                            <motion.tr 
                                                key={u.id}
                                                initial={{ opacity: 0, x: -20 }}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: i * 0.05 }}
                                                className="group hover:bg-gray-50/50 dark:hover:bg-gray-700/30 transition-colors"
                                            >
                                        <td className="px-6 py-4 whitespace-nowrap w-[100px]">
                                            <span className="font-mono text-sm font-bold text-blue-600 dark:text-blue-400">{u.localId || '-'}</span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[200px]">
                                            <div className="flex items-center gap-3">
                                                <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white shadow-sm shrink-0 bg-gradient-to-br from-purple-600 to-indigo-700">
                                                    {u.username.charAt(0).toUpperCase()}
                                                </div>
                                                <div className="flex flex-col">
                                                    <span className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                                        {u.username}
                                                        {u.note && <span className="text-xs font-bold text-red-500 dark:text-red-400">({u.note})</span>}
                                                        <Users className="w-3 h-3 text-purple-500" />
                                                    </span>
                                                    <div 
                                                        className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 cursor-pointer hover:text-blue-500 transition-colors group/id"
                                                        onClick={() => copyToClipboard(String(u.uhdMemberId || u.id), '已复制 ID')}
                                                        title="点击复制 ID"
                                                    >
                                                        <span className="font-mono break-all">{maskId(String(u.uhdMemberId || u.id))}</span>
                                                        <Copy className="w-3 h-3 opacity-0 group-hover/id:opacity-100 transition-opacity" />
                                                    </div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[150px]">
                                            <span className="text-sm text-gray-600 dark:text-gray-300 break-all">{u.email || '-'}</span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[100px]">
                                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800">
                                                <Users className="w-3 h-3" />
                                                代理商
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <span className="text-xs text-gray-400">{u.planName || '暂无订阅'}</span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                                <span className="text-gray-400">{walletSymbol}</span>
                                                {u.balance.toFixed(2)}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="flex flex-col gap-1.5 w-full max-w-[140px]">
                                                <div className="flex justify-between text-xs mb-1">
                                                    <span className={isTrafficHigh ? "text-red-500 font-bold" : "text-gray-600 dark:text-gray-300"}>
                                                        {trafficUsed.toFixed(2)} GB
                                                    </span>
                                                    <span className="text-gray-400">
                                                        / {trafficLimit > 0 ? `${trafficLimit} GB` : '∞'}
                                                    </span>
                                                </div>
                                                <div className="h-1.5 w-full bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                                                    <div 
                                                        className={`h-full rounded-full ${isTrafficHigh ? 'bg-red-500' : 'bg-blue-500'}`}
                                                        style={{ width: `${Math.min(trafficPercentage, 100)}%` }}
                                                    />
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="flex flex-col">
                                                <div className={`flex items-center gap-1.5 font-medium text-sm ${
                                                    isExpired ? 'text-red-600 dark:text-red-400' : isExpiringSoon ? 'text-amber-600 dark:text-amber-400' : 'text-green-600 dark:text-green-400'
                                                }`}>
                                                    <Clock className="w-3.5 h-3.5" />
                                                    {isExpired ? `已过期 ${Math.abs(daysRemaining as number)} 天` : `${daysRemaining} 天剩余`}
                                                </div>
                                                <span className="text-xs text-gray-400 mt-0.5">
                                                    {u.expireDate 
                                                        ? new Date(u.expireDate).toLocaleDateString('en-CA') 
                                                        : (u.expireAt ? new Date(u.expireAt).toLocaleDateString('en-CA') : '无期限')}
                                                </span>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="text-xs">
                                                <span className="text-gray-500 dark:text-gray-400">拿货折扣: </span>
                                                <span className="font-bold text-purple-600 dark:text-purple-400">{u.agentDiscount || 100}%</span>
                                            </div>
                                            <div className="text-xs mt-1">
                                                <span className="text-gray-500 dark:text-gray-400">下级数: </span>
                                                <span className="font-bold text-gray-900 dark:text-white">{u.inviteCount || 0}</span>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]" colSpan={1}>
                                            <div 
                                                className={`font-mono text-xs bg-gray-100 dark:bg-gray-700/50 px-2 py-1 rounded text-gray-600 dark:text-gray-300 w-fit ${u.inviteCode ? 'cursor-pointer hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors active:scale-95' : ''}`}
                                                onClick={() => u.inviteCode && copyToClipboard(u.inviteCode, '已复制邀请码')}
                                                title={u.inviteCode ? "点击复制邀请码" : ""}
                                            >
                                                {u.inviteCode || '-'}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]">
                                            <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                                <span className="text-gray-400">{walletSymbol}</span>
                                                {(u.commissionBalance || 0).toFixed(2)}
                                            </div>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[120px]" colSpan={1}>
                                            {u.inviter ? (
                                                <div className="flex flex-col">
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
                                                            {u.inviter.username}
                                                        </span>
                                                        {u.inviter.note && (
                                                            <span className="text-xs font-bold text-red-500 dark:text-red-400">({u.inviter.note})</span>
                                                        )}
                                                    </div>
                                                    <span className="text-[10px] text-gray-400 font-mono">ID: {u.inviter.id}</span>
                                                </div>
                                            ) : (
                                                <span className="text-xs text-gray-400 ml-2">-</span>
                                            )}
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap min-w-[150px]">
                                            <span className="font-medium text-sm text-gray-900 dark:text-white">
                                                {u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-CA') : '-'}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4 whitespace-nowrap text-right sticky right-0 bg-white dark:bg-gray-800 z-10 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">
                                            <div className="flex items-center justify-end">
                                                <ActionMenu 
                                                    user={u}
                                                    onManage={() => openDrawer(u, 'edit')}
                                                    onEdit={() => openEditModal(u)}
                                                    onSetAgent={() => openAgentModal(u)}
                                                    onSetUser={() => openUserConfirmModal(u)}
                                                    onDelete={() => openDrawer(u, 'delete')}
                                                    onSetAdmin={() => openAdminConfirmModal(u)}
                                                    onRevokeAdmin={() => openRevokeAdminModal(u)}
                                                />
                                            </div>
                                        </td>
                                            </motion.tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
             )}

             {/* Mobile Card View for Users */}
             <div className="md:hidden grid grid-cols-1 gap-4 p-4">
                {loading && users.length === 0 ? (
                    <div className="text-center py-8 text-gray-500">加载中...</div>
                ) : (
                    normalUsers.map((u) => {
                        const daysRemaining = getRemainingDays(u.expireDate || u.expireAt);
                        const isExpired = typeof daysRemaining === 'number' && daysRemaining <= 0;
                        const trafficLimit = u.trafficLimit || 0; 
                        const trafficUsed = (u.trafficUsed || 0) / 1024; 
                        const trafficPercentage = trafficLimit > 0 ? (trafficUsed / trafficLimit) * 100 : 0;
                        const isTrafficHigh = trafficPercentage > 80;

                        return (
                            <div key={u.id} className="bg-white dark:bg-gray-800 p-4 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 space-y-3">
                                <div className="flex justify-between items-start">
                                    <div className="flex items-center gap-3">
                                        <div className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white shadow-sm shrink-0 bg-gradient-to-br from-blue-600 to-cyan-700`}>
                                            {u.username.charAt(0).toUpperCase()}
                                        </div>
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="font-bold text-gray-900 dark:text-white">{u.username}</span>
                                                <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400 font-medium">用户</span>
                                            </div>
                                            <div className="text-xs text-gray-500 dark:text-gray-400 font-mono mt-0.5">ID: {u.localId || u.id}</div>
                                        </div>
                                    </div>
                                    <Checkbox 
                                        checked={selectedUserIds.has(String(u.id))}
                                        onChange={() => toggleSelectUser(String(u.id))}
                                    />
                                </div>
                                
                                <div className="grid grid-cols-2 gap-2 text-sm">
                                    <div className="bg-gray-50 dark:bg-gray-900 p-2 rounded-lg">
                                        <div className="text-xs text-gray-500 mb-1">余额</div>
                                        <div className="font-bold">{walletSymbol}{u.balance.toFixed(2)}</div>
                                    </div>
                                    <div className="bg-gray-50 dark:bg-gray-900 p-2 rounded-lg">
                                        <div className="text-xs text-gray-500 mb-1">有效期</div>
                                        <div className={isExpired ? 'text-red-500' : 'text-gray-900 dark:text-white'}>
                                            {typeof daysRemaining === 'number' ? (daysRemaining > 0 ? `${daysRemaining}天` : '已过期') : '无期限'}
                                        </div>
                                    </div>
                                </div>

                                <div className="space-y-1">
                                    <div className="flex justify-between text-xs text-gray-500">
                                        <span>流量使用</span>
                                        <span>{formatTraffic(u.trafficUsed || 0)} / {u.trafficLimit ? `${u.trafficLimit}GB` : '∞'}</span>
                                    </div>
                                    <div className="h-1.5 w-full bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                                        <div 
                                            className={`h-full rounded-full ${isTrafficHigh ? 'bg-red-500' : 'bg-blue-500'}`}
                                            style={{ width: `${Math.min(trafficPercentage, 100)}%` }}
                                        />
                                    </div>
                                </div>

                                <div className="flex justify-end gap-2 pt-2 border-t border-gray-100 dark:border-gray-700">
                                    <ActionMenu 
                                        user={u}
                                        onManage={() => openDrawer(u, 'edit')}
                                        onEdit={() => openEditModal(u)}
                                        onSetAgent={() => openAgentModal(u)}
                                        onSetUser={() => openUserConfirmModal(u)}
                                        onDelete={() => openDrawer(u, 'delete')}
                                        onSetAdmin={() => openAdminConfirmModal(u)}
                                        onRevokeAdmin={() => openRevokeAdminModal(u)}
                                    />
                                </div>
                            </div>
                        );
                    })
                )}
             </div>

             <div className="hidden md:block w-full overflow-x-auto relative custom-scrollbar">
             <table className="w-full text-left border-collapse">
                 <thead>
                    <tr className="border-b border-gray-100 dark:border-gray-700 text-sm uppercase text-gray-500 dark:text-gray-400 font-semibold bg-gray-50/30 dark:bg-gray-800/80">
                        <th className="px-6 py-3 w-[50px]">
                            <Checkbox 
                                checked={normalUsers.length > 0 && normalUsers.every(u => selectedUserIds.has(String(u.id)))}
                                onChange={() => toggleSelectAll(normalUsers)}
                            />
                        </th>
                        <SortableHeader field="id" label="ID" />
                        <SortableHeader field="username" label="用户名/远程ID" />
                        <th className="px-6 py-4 whitespace-nowrap w-full">邮箱</th>
                        <SortableHeader field="role" label="角色" />
                        <th className="px-6 py-4 whitespace-nowrap">订阅信息</th>
                        <SortableHeader field="balance" label="钱包余额" />
                        <SortableHeader field="trafficUsed" label="流量使用" />
                        <SortableHeader field="expireDate" label="有效期" />
                        <th className="px-6 py-4 whitespace-nowrap">邀请码</th>
                        <SortableHeader field="commissionBalance" label="返利佣金" />
                        <SortableHeader field="inviter" label="上级" />
                        <SortableHeader field="createdAt" label="创建日期" />
                        <th className="px-6 py-4 text-right whitespace-nowrap sticky right-0 bg-gray-50 dark:bg-gray-800 z-20 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]">操作</th>
                    </tr>
                </thead>
                 <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                    {loading && users.length === 0 ? (
                        Array.from({ length: 5 }).map((_, i) => (
                            <tr key={`skeleton-${i}`} className="animate-pulse">
                                <td className="p-6 w-[50px]"><div className="h-4 w-4 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-4 w-8 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="flex items-center gap-3"><div className="w-10 h-10 rounded-full bg-gray-200 dark:bg-gray-700" /><div className="space-y-2"><div className="h-4 w-24 bg-gray-200 dark:bg-gray-700 rounded" /><div className="h-3 w-32 bg-gray-200 dark:bg-gray-700 rounded" /></div></div></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-4 w-32 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-6 w-16 bg-gray-200 dark:bg-gray-700 rounded-full" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-20 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-16 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-2 w-full bg-gray-200 dark:bg-gray-700 rounded-full" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-20 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-16 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-16 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-16 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap"><div className="h-5 w-24 bg-gray-200 dark:bg-gray-700 rounded" /></td>
                                <td className="p-6 whitespace-nowrap sticky right-0 bg-white dark:bg-gray-800 z-10 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] w-[100px]"><div className="h-8 w-8 bg-gray-200 dark:bg-gray-700 rounded ml-auto" /></td>
                            </tr>
                        ))
                    ) : (
                        normalUsers.map((u) => {
                            const daysRemaining = getRemainingDays(u.expireDate || u.expireAt);
                            const isExpired = typeof daysRemaining === 'number' && daysRemaining <= 0;
                            const isExpiringSoon = typeof daysRemaining === 'number' && daysRemaining > 0 && daysRemaining < 7;
                            const trafficLimit = u.trafficLimit || 0; // GB
                            const trafficUsed = (u.trafficUsed || 0) / 1024; // GB
                            const trafficPercentage = trafficLimit > 0 ? (trafficUsed / trafficLimit) * 100 : 0;
                            const isTrafficHigh = trafficPercentage > 80;

                            return (
                                <tr key={u.id} className="group hover:bg-gray-50/50 dark:hover:bg-gray-700/30 transition-colors">
                                    <td className="px-6 py-4 w-[50px]">
                                        <Checkbox 
                                            checked={selectedUserIds.has(String(u.id))}
                                            onChange={() => toggleSelectUser(String(u.id))}
                                        />
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <span className="font-mono text-sm font-bold text-blue-600 dark:text-blue-400">{u.localId || '-'}</span>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="flex items-center gap-3">
                                            <div className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold text-white shadow-sm shrink-0 ${
                                                u.role === 'admin' ? 'bg-gradient-to-br from-red-600 to-pink-700' :
                                                u.role === 'agent' ? 'bg-gradient-to-br from-purple-600 to-indigo-700' :
                                                'bg-gradient-to-br from-blue-600 to-cyan-700'
                                            }`}>
                                                {u.username.charAt(0).toUpperCase()}
                                            </div>
                                            <div className="flex flex-col">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="font-medium text-gray-900 dark:text-white">{u.username}</span>
                                                    {u.note && <span className="text-xs font-bold text-red-500 dark:text-red-400">({u.note})</span>}
                                                    {!u.hasRecoverablePassword && u.role === 'user' && (
                                                        <div className="group/pwd relative">
                                                            <AlertCircle className="w-4 h-4 text-yellow-500 cursor-help" />
                                                            <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 px-2 py-1 bg-gray-900 text-white text-xs rounded opacity-0 group-hover/pwd:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-10">
                                                                未记录密码
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                                <div 
                                                    className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400 cursor-pointer hover:text-blue-500 transition-colors group/id"
                                                    onClick={() => copyToClipboard(String(u.uhdMemberId || u.id), '已复制 ID')}
                                                    title="点击复制 ID"
                                                >
                                                    <span className="font-mono break-all">{maskId(u.uhdMemberId || u.id)}</span>
                                                    <Copy className="w-3 h-3 opacity-0 group-hover/id:opacity-100 transition-opacity" />
                                                </div>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <span className="text-sm text-gray-600 dark:text-gray-300 break-all">{u.email || '-'}</span>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
                                            u.role === 'admin' 
                                            ? 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border-red-100 dark:border-red-900/30' 
                                            : u.role === 'agent' 
                                                ? 'bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 border-purple-100 dark:border-purple-900/30' 
                                                : 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 border-blue-100 dark:border-blue-900/30'
                                        }`}>
                                            {u.role === 'admin' && <Shield className="w-3 h-3" />}
                                            {u.role === 'agent' && <Users className="w-3 h-3" />}
                                            {u.role !== 'admin' && u.role !== 'agent' && <UserIcon className="w-3 h-3" />}
                                            {u.role === 'admin' ? '管理员' : u.role === 'agent' ? '代理商' : '用户'}
                                        </span>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <span className="text-xs text-gray-400">{u.planName || '暂无订阅'}</span>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                            <span className="text-gray-400">{walletSymbol}</span>
                                            {u.balance.toFixed(2)}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="w-full max-w-[180px] space-y-1.5">
                                            <div className="flex justify-between text-xs font-medium">
                                                <span className={isTrafficHigh ? 'text-orange-500' : 'text-gray-600 dark:text-gray-300'}>
                                                    {formatTraffic(u.trafficUsed || 0)}
                                                </span>
                                                <span className="text-gray-400">
                                                    / {u.trafficLimit ? `${u.trafficLimit} GB` : '∞'}
                                                </span>
                                            </div>
                                            <div className="h-1.5 w-full bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                                                <motion.div 
                                                    initial={{ width: 0 }}
                                                    animate={{ width: `${Math.min(trafficPercentage, 100)}%` }}
                                                    className={`h-full rounded-full ${
                                                        trafficPercentage > 90 ? 'bg-red-500' :
                                                        trafficPercentage > 70 ? 'bg-orange-500' :
                                                        'bg-blue-500'
                                                    }`}
                                                />
                                            </div>
                                            <div className="text-[10px] text-gray-400 flex items-center gap-1">
                                                <RotateCcw className="w-3 h-3" />
                                                每月 {u.trafficResetDay || 1} 号重置
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="flex flex-col">
                                            <div className={`flex items-center gap-1.5 font-medium text-sm ${
                                                isExpired ? 'text-red-600 dark:text-red-400' : isExpiringSoon ? 'text-amber-600 dark:text-amber-400' : 'text-green-600 dark:text-green-400'
                                            }`}>
                                                <Clock className="w-3.5 h-3.5" />
                                                {isExpired ? `已过期 ${Math.abs(daysRemaining as number)} 天` : `${daysRemaining} 天剩余`}
                                            </div>
                                            <span className="text-xs text-gray-400 mt-0.5">
                                                {u.expireDate 
                                                    ? new Date(u.expireDate).toLocaleDateString('en-CA') 
                                                    : (u.expireAt ? new Date(u.expireAt).toLocaleDateString('en-CA') : '无期限')}
                                            </span>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div 
                                            className={`font-mono text-xs bg-gray-100 dark:bg-gray-700/50 px-2 py-1 rounded text-gray-600 dark:text-gray-300 w-fit ${u.inviteCode ? 'cursor-pointer hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors active:scale-95' : ''}`}
                                            onClick={() => u.inviteCode && copyToClipboard(u.inviteCode, '已复制邀请码')}
                                            title={u.inviteCode ? "点击复制邀请码" : ""}
                                        >
                                            {u.inviteCode || '-'}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="font-medium text-gray-900 dark:text-white flex items-center gap-1">
                                            <span className="text-gray-400">{walletSymbol}</span>
                                            {(u.commissionBalance || 0).toFixed(2)}
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        {u.inviter ? (
                                            <div className="flex flex-col">
                                                <div className="flex items-center gap-1.5">
                                                    <div className="w-5 h-5 rounded-full bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-[10px] font-bold text-gray-600 dark:text-gray-300 shrink-0">
                                                        {u.inviter.username.charAt(0).toUpperCase()}
                                                    </div>
                                                    <span className="text-sm font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer">
                                                        {u.inviter.username}
                                                    </span>
                                                    {u.inviter.note && (
                                                        <span className="text-xs font-bold text-red-500 dark:text-red-400">({u.inviter.note})</span>
                                                    )}
                                                </div>
                                                <span className="text-[10px] text-gray-400 ml-6.5 font-mono">ID: {u.inviter.id}</span>
                                            </div>
                                        ) : (
                                            <span className="text-xs text-gray-400 ml-2">-</span>
                                        )}
                                    </td>
                                    <td className="px-6 py-4 whitespace-nowrap">
                                        <div className="flex flex-col">
                                            <span className="font-medium text-sm text-gray-900 dark:text-white">
                                                {u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-CA') : '-'}
                                            </span>
                                        </div>
                                    </td>
                                    <td className="px-6 py-4 text-right whitespace-nowrap sticky right-0 bg-white dark:bg-gray-800 z-10 border-l border-gray-100 dark:border-gray-700 shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.1)] dark:shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.4)] transition-colors w-[100px]">
                                        <div className="flex items-center justify-end">
                                            <ActionMenu 
                                                user={u}
                                                onManage={() => openDrawer(u, 'edit')}
                                                onEdit={() => openEditModal(u)}
                                                onSetAgent={() => openAgentModal(u)}
                                                onSetUser={() => openUserConfirmModal(u)}
                                                onDelete={() => openDrawer(u, 'delete')}
                                                onSetAdmin={() => openAdminConfirmModal(u)}
                                                onRevokeAdmin={() => openRevokeAdminModal(u)}
                                            />
                                        </div>
                                    </td>
                                </tr>
                            );
                        })
                    )}
                    {users.length === 0 && !loading && !error && (
                        <tr>
                            <td colSpan={14} className="p-12 text-center">
                                <div className="flex flex-col items-center justify-center text-gray-400">
                                    <Users className="w-12 h-12 mb-3 opacity-20" />
                                    <p>暂无用户数据</p>
                                </div>
                            </td>
                        </tr>
                    )}
                 </tbody>
             </table>
             </div>
         </div>

         {/* Pagination */}
        <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onChangePage={setPage}
            onChangePageSize={setPageSize}
            selectedCount={selectedUserIds.size}
            loading={loading}
        />
        <div className="hidden">
           <div className="flex items-center gap-4 text-sm text-gray-500 dark:text-gray-400">
                <span className="font-medium">共 {total} 条</span>
                <div className="flex items-center gap-2 relative">
                    <span>每页</span>
                    <select 
                        value={pageSize}
                        onChange={(e) => {
                            setPageSize(Number(e.target.value));
                            setPage(1);
                        }}
                        className="appearance-none bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg pl-3 pr-8 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 hover:border-blue-500/50 transition-colors cursor-pointer shadow-sm"
                    >
                        <option value="10">10</option>
                        <option value="20">20</option>
                        <option value="50">50</option>
                        <option value="100">100</option>
                    </select>
                    <ChevronLeft className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400 rotate-[-90deg] pointer-events-none" />
                </div>
            </div>
            
            <div className="flex items-center gap-2 bg-white dark:bg-gray-700 p-1 rounded-xl border border-gray-200 dark:border-gray-600 shadow-sm">
                <button
                    onClick={() => setPage(1)}
                    disabled={page === 1 || loading}
                    className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
                    title="首页"
                >
                    <ChevronsLeft className="w-4 h-4" />
                </button>
                <button
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    disabled={page === 1 || loading}
                    className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
                    title="上一页"
                >
                    <ChevronLeft className="w-4 h-4" />
                </button>
                
                <div className="flex items-center gap-2 px-2 border-x border-gray-100 dark:border-gray-600 mx-1">
                    <span className="text-sm text-gray-500 dark:text-gray-400">第</span>
                    <input 
                        type="number" 
                        min="1"
                        max={Math.ceil(total / pageSize)}
                        value={page}
                        onChange={(e) => {
                            const val = parseInt(e.target.value);
                            if (!isNaN(val) && val >= 1) {
                                setPage(val);
                            }
                        }}
                        className="w-10 text-center bg-transparent font-medium text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-0 p-0" 
                    />
                    <span className="text-sm text-gray-500 dark:text-gray-400">/ {Math.ceil(total / pageSize) || 1} 页</span>
                </div>

                <button
                    onClick={() => setPage(p => p + 1)}
                    disabled={page * pageSize >= total || loading}
                    className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
                    title="下一页"
                >
                    <ChevronRight className="w-4 h-4" />
                </button>
                <button
                    onClick={() => setPage(Math.ceil(total / pageSize) || 1)}
                    disabled={page * pageSize >= total || loading}
                    className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
                    title="末页"
                >
                    <ChevronsRight className="w-4 h-4" />
                </button>
            </div>
         </div>
      </div>
      {/* Create User Modal */}
      {showCreateModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowCreateModal(false)}
              />
              <motion.div 
                  ref={createDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="新增用户"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center shrink-0">
                      <h3 className="text-lg font-bold text-gray-900 dark:text-white">新增用户</h3>
                      <button onClick={() => setShowCreateModal(false)} className="p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                          <X className="w-5 h-5 text-gray-500" />
                      </button>
                  </div>
                  <form onSubmit={handleCreateSubmit} className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-4">
                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                              用户名 <span className="text-red-500">*</span>
                          </label>
                          <div className="relative">
                              <input 
                                  type="text" 
                                  required
                                  minLength={3}
                                  maxLength={16}
                                  value={createForm.username}
                                  onChange={e => {
                                      setCreateForm({...createForm, username: e.target.value});
                                      if (usernameCheckStatus !== 'idle') {
                                          setUsernameCheckStatus('idle');
                                          setUsernameCheckMessage('');
                                      }
                                  }}
                                  onBlur={() => checkUsername(createForm.username)}
                                  className={`w-full px-3 py-2 border rounded-lg bg-gray-50 dark:bg-gray-700 outline-none transition-colors ${
                                      usernameCheckStatus === 'available' ? 'border-green-500 focus:border-green-500 focus:ring-2 focus:ring-green-500/20' :
                                      usernameCheckStatus === 'taken' || usernameCheckStatus === 'error' ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20' :
                                      'border-gray-200 dark:border-gray-600 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20'
                                  }`}
                              />
                              <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                  {usernameCheckStatus === 'checking' && <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />}
                                  {usernameCheckStatus === 'available' && <Check className="w-4 h-4 text-green-500" />}
                                  {usernameCheckStatus === 'taken' && <X className="w-4 h-4 text-red-500" />}
                              </div>
                          </div>
                          {usernameCheckMessage ? (
                              <p className={`text-xs mt-1 ${
                                  usernameCheckStatus === 'available' ? 'text-green-600 dark:text-green-400' : 
                                  'text-red-600 dark:text-red-400'
                              }`}>
                                  {usernameCheckMessage}
                              </p>
                          ) : (
                              <p className="text-xs text-gray-500 mt-1">长度要求 3-16 个字符</p>
                          )}
                      </div>
                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                              密码 <span className="text-red-500">*</span>
                          </label>
                          <div className="relative">
                              <input 
                                type="text" 
                                required
                                minLength={8}
                                maxLength={32}
                                value={createForm.password}
                                onChange={e => {
                                    const val = e.target.value;
                                    setCreateForm({...createForm, password: val});
                                    if (val.length >= 8 && val.length <= 32) {
                                        setPasswordCheckStatus('valid');
                                    } else if (val.length > 0) {
                                        setPasswordCheckStatus('invalid');
                                    } else {
                                        setPasswordCheckStatus('idle');
                                    }
                                }}
                                className={`w-full px-3 py-2 border rounded-lg bg-gray-50 dark:bg-gray-700 outline-none transition-colors ${
                                    passwordCheckStatus === 'valid' ? 'border-green-500 focus:border-green-500 focus:ring-2 focus:ring-green-500/20' :
                                    passwordCheckStatus === 'invalid' ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20' :
                                    'border-gray-200 dark:border-gray-600 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20'
                                }`}
                            />
                              <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                  {passwordCheckStatus === 'valid' && <Check className="w-4 h-4 text-green-500" />}
                                  {passwordCheckStatus === 'invalid' && <X className="w-4 h-4 text-red-500" />}
                              </div>
                          </div>
                          <p className={`text-xs mt-1 ${
                              passwordCheckStatus === 'valid' ? 'text-green-600 dark:text-green-400' : 
                              passwordCheckStatus === 'invalid' ? 'text-red-600 dark:text-red-400' :
                              'text-gray-500'
                          }`}>
                              {passwordCheckStatus === 'invalid' ? '密码长度必须在 8-32 个字符之间' : '长度要求 8-32 个字符'}
                          </p>
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">邮箱</label>
                              <input 
                                  type="email" 
                                  value={createForm.email}
                                  onChange={e => setCreateForm({...createForm, email: e.target.value})}
                                  placeholder="可留空，用于接收通知"
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">钱包余额 ({walletUnitLabel})</label>
                              <input 
                                  type="number" 
                                  step="0.01"
                                  value={createForm.balance}
                                  onChange={e => setCreateForm({...createForm, balance: parseFloat(e.target.value)})}
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                      </div>

                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                              总流量 (GB) <span className="text-red-500">*</span>
                          </label>
                          <input 
                              type="number" 
                              required
                              min="0"
                              value={createForm.trafficLimit}
                              onChange={e => setCreateForm({...createForm, trafficLimit: parseInt(e.target.value)})}
                              className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                          />
                      </div>

                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                              有效期至 <span className="text-red-500">*</span>
                          </label>
                          <DateTimePicker 
                              value={createForm.expireDate}
                              onChange={val => {
                                  if (!val) {
                                      const now = new Date();
                                      const offset = now.getTimezoneOffset() * 60000;
                                      const localDate = new Date(now.getTime() - offset);
                                      const formattedDate = localDate.toISOString().slice(0, 16);
                                      setCreateForm({...createForm, expireDate: formattedDate, days: 0});
                                  } else {
                                      setCreateForm({...createForm, expireDate: val, days: 0});
                                  }
                              }}
                              placeholder="选择有效期"
                          />
                      </div>

                      <div className="p-4 bg-blue-50 dark:bg-blue-900/10 rounded-xl space-y-4">
                          <h4 className="text-sm font-semibold text-blue-800 dark:text-blue-300">有效期调整</h4>
                          
                          <div className="flex flex-col gap-3">
                              {/* Quick Adjustment Buttons */}
                              <div className="grid grid-cols-4 gap-2">
                                {[30, 90, 180, 365].map(days => (
                                    <button
                                        key={days}
                                        type="button"
                                        onClick={() => {
                                            if (createForm.days === days) {
                                                const baseDate = new Date();
                                                const offset = baseDate.getTimezoneOffset() * 60000;
                                                const localDate = new Date(baseDate.getTime() - offset);
                                                const formattedDate = localDate.toISOString().slice(0, 16);
                                                
                                                setCreateForm(prev => ({ 
                                                    ...prev, 
                                                    days: 0,
                                                    expireDate: formattedDate
                                                }));
                                            } else {
                                                const baseDate = new Date();
                                                const targetDate = new Date(baseDate);
                                                targetDate.setDate(targetDate.getDate() + days);
                                                const offset = targetDate.getTimezoneOffset() * 60000;
                                                const localDate = new Date(targetDate.getTime() - offset);
                                                const formattedDate = localDate.toISOString().slice(0, 16);
                                                
                                                setCreateForm(prev => ({ 
                                                    ...prev, 
                                                    days: days,
                                                    expireDate: formattedDate
                                                }));
                                            }
                                        }}
                                        className={`px-2 py-2 border rounded-lg text-sm font-medium transition-all shadow-sm active:scale-95 ${
                                            createForm.days === days
                                            ? 'bg-blue-600 border-blue-600 text-white shadow-blue-500/30'
                                            : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-blue-900/20 hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-200 dark:hover:border-blue-800'
                                        }`}
                                    >
                                        +{days}天
                                    </button>
                                ))}
                            </div>

                            {/* Manual Input Display */}
                            <div className="relative w-full">
                                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-gray-500 dark:text-gray-400 pointer-events-none font-medium">
                                    总计调整
                                </div>
                                <input 
                                    type="number" 
                                    value={createForm.days === '' ? 0 : createForm.days}
                                    onChange={e => {
                                        const val = e.target.value;
                                        // Allow user to clear the input, but handle it as empty string in state temporarily
                                        // If the user clears it, we set days to '' and reset date to today
                                        if (val === '') {
                                            const baseDate = new Date();
                                            const offset = baseDate.getTimezoneOffset() * 60000;
                                            const localDate = new Date(baseDate.getTime() - offset);
                                            const formattedDate = localDate.toISOString().slice(0, 16);
                                            
                                            setCreateForm({...createForm, days: '', expireDate: formattedDate});
                                        } else {
                                            const days = parseInt(val);
                                            // Handle leading zeros or other parsing quirks if necessary, but parseInt is usually fine
                                            const baseDate = new Date();
                                            const targetDate = new Date(baseDate);
                                            targetDate.setDate(targetDate.getDate() + days);
                                            const offset = targetDate.getTimezoneOffset() * 60000;
                                            const localDate = new Date(targetDate.getTime() - offset);
                                            const formattedDate = localDate.toISOString().slice(0, 16);
                                            
                                            setCreateForm({...createForm, days: days, expireDate: formattedDate});
                                        }
                                    }}
                                      onBlur={() => {
                                          if (createForm.days === '') {
                                              setCreateForm({...createForm, days: 0});
                                          }
                                      }}
                                      className={`w-full pl-16 pr-8 py-2.5 text-center border rounded-lg outline-none text-sm font-bold shadow-sm transition-all ${
                                          typeof createForm.days === 'number' && createForm.days > 0 ? 'border-green-200 bg-green-50 text-green-700 dark:bg-green-900/20 dark:border-green-800 dark:text-green-400' :
                                          typeof createForm.days === 'number' && createForm.days < 0 ? 'border-red-200 bg-red-50 text-red-700 dark:bg-red-900/20 dark:border-red-800 dark:text-red-400' :
                                          'border-gray-200 bg-white text-gray-700 dark:bg-gray-800 dark:border-gray-600 dark:text-gray-300'
                                      }`}
                                  />
                                  <div className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-500 dark:text-gray-400 pointer-events-none font-medium">
                                      天
                                  </div>
                              </div>
                          </div>
                      </div>

                      <div className="bg-gray-50 dark:bg-gray-900/30 p-3 rounded-lg border border-gray-100 dark:border-gray-700/50">
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">管理员备注</label>
                          <input 
                              type="text" 
                              value={createForm.note}
                              onChange={(e) => setCreateForm({...createForm, note: e.target.value})}
                              placeholder="添加备注信息（仅管理员可见），可留空"
                              className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm"
                          />
                          <p className="text-xs text-gray-500 mt-1">备注内容将显示在用户列表的用户名旁边。</p>
                      </div>

                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">绑定上级 (可选)</label>
                          <div className="space-y-2">
                              {/* Selected Inviter Display */}
                              {selectedInviter ? (
                                  <div className="flex items-center justify-between p-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-900/30 rounded-lg">
                                      <div className="flex items-center gap-3">
                                          <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm text-white ${
                                              selectedInviter.role === 'agent' 
                                                  ? 'bg-purple-500 dark:bg-purple-600' 
                                                  : selectedInviter.role === 'admin' 
                                                      ? 'bg-red-500 dark:bg-red-600'
                                                      : 'bg-blue-500 dark:bg-blue-600'
                                          }`}>
                                              {selectedInviter.username.charAt(0).toUpperCase()}
                                          </div>
                                          <div>
                                              <p className={`text-sm font-medium ${
                                                  selectedInviter.role === 'agent' 
                                                      ? 'text-purple-600 dark:text-purple-400' 
                                                      : selectedInviter.role === 'admin' 
                                                          ? 'text-red-600 dark:text-red-400'
                                                          : 'text-gray-900 dark:text-white'
                                              }`}>
                                                  {selectedInviter.username}
                                                  {selectedInviter.role === 'agent' && <span className="ml-1 text-[10px] bg-purple-100 dark:bg-purple-900/30 px-1 rounded">代理</span>}
                                                  {selectedInviter.role === 'admin' && <span className="ml-1 text-[10px] bg-red-100 dark:bg-red-900/30 px-1 rounded">管理员</span>}
                                              </p>
                                              <p className="text-xs text-gray-500 dark:text-gray-400">ID: {selectedInviter.localId || selectedInviter.id}</p>
                                          </div>
                                      </div>
                                      <button 
                                          type="button"
                                          onClick={() => {
                                              setSelectedInviter(null);
                                              setCreateForm(prev => ({ ...prev, inviteCode: '' }));
                                              setInviteCodeCheckStatus('idle');
                                              setInviteCodeCheckMessage('');
                                          }}
                                          className="text-gray-400 hover:text-red-500 transition-colors"
                                      >
                                          <Trash2 className="w-4 h-4" />
                                      </button>
                                  </div>
                              ) : (
                                  !createForm.inviteCode && (
                                  <div className="relative">
                                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                      <input 
                                          type="text" 
                                          placeholder="搜索用户名/ID 来绑定上级"
                                          value={searchInviterQuery}
                                          onChange={(e) => setSearchInviterQuery(e.target.value)}
                                          onFocus={() => setShowInviterDropdown(true)}
                                          onBlur={() => setTimeout(() => setShowInviterDropdown(false), 200)}
                                          className="w-full pl-10 pr-4 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                                      />
                                      {isSearchingInviter && (
                                          <div className="absolute right-3 top-1/2 -translate-y-1/2">
                                              <RefreshCw className="w-4 h-4 text-blue-500 animate-spin" />
                                          </div>
                                      )}
                                      
                                      {/* Search Results Dropdown */}
                                      <AnimatePresence>
                                      {showInviterDropdown && (inviterResults.length > 0 || (isSearchingInviter === false && !searchInviterQuery && frequentAgents.length > 0)) && (
                                          <motion.div 
                                              initial={{ opacity: 0, y: -10 }}
                                              animate={{ opacity: 1, y: 0 }}
                                              exit={{ opacity: 0, y: -10 }}
                                              transition={{ duration: 0.2 }}
                                              className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-10 max-h-48 overflow-y-auto"
                                          >
                                              {/* Frequent Agents Section */}
                                              {!searchInviterQuery && frequentAgents.length > 0 && (
                                                  <>
                                                      <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/30 border-b border-gray-100 dark:border-gray-700">
                                                          常用代理
                                                      </div>
                                                      {frequentAgents.map(user => (
                                                          <button
                                                              key={`frequent-create-${user.id}`}
                                                              type="button"
                                                              onClick={() => selectInviter(user)}
                                                              className="w-full px-4 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center justify-between group border-b last:border-0 border-gray-100 dark:border-gray-700/50"
                                                          >
                                                              <div className="flex items-center gap-2">
                                                                  <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-white ${
                                                                      user.role === 'agent' 
                                                                          ? 'bg-purple-500 dark:bg-purple-600' 
                                                                          : user.role === 'admin' 
                                                                              ? 'bg-red-500 dark:bg-red-600'
                                                                              : 'bg-gray-400 dark:bg-gray-600'
                                                                  }`}>
                                                                      {user.username.charAt(0).toUpperCase()}
                                                                  </div>
                                                                  <div>
                                                                      <p className={`text-sm font-medium ${
                                                                          user.role === 'agent' 
                                                                              ? 'text-purple-600 dark:text-purple-400' 
                                                                              : user.role === 'admin' 
                                                                                  ? 'text-red-600 dark:text-red-400'
                                                                                  : 'text-gray-900 dark:text-white'
                                                                      }`}>
                                                                          {user.username}
                                                                          {user.role === 'agent' && <span className="ml-1 text-[10px] bg-purple-100 dark:bg-purple-900/30 px-1 rounded">代理</span>}
                                                                          {user.role === 'admin' && <span className="ml-1 text-[10px] bg-red-100 dark:bg-red-900/30 px-1 rounded">管理员</span>}
                                                                      </p>
                                                                      <p className="text-xs text-gray-500 dark:text-gray-400">ID: {user.localId || user.id}</p>
                                                                  </div>
                                                              </div>
                                                          </button>
                                                      ))}
                                                  </>
                                              )}

                                              {/* Search Results Section */}
                                              {inviterResults.map(user => (
                                                  <button
                                                      key={user.id}
                                                      type="button"
                                                      onClick={() => selectInviter(user)}
                                                      className="w-full px-4 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center justify-between group border-b last:border-0 border-gray-100 dark:border-gray-700/50"
                                                  >
                                                      <div className="flex items-center gap-2">
                                                          <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-white ${
                                                              user.role === 'agent' 
                                                                  ? 'bg-purple-500 dark:bg-purple-600' 
                                                                  : user.role === 'admin' 
                                                                      ? 'bg-red-500 dark:bg-red-600'
                                                                      : 'bg-gray-400 dark:bg-gray-600'
                                                          }`}>
                                                              {user.username.charAt(0).toUpperCase()}
                                                          </div>
                                                          <div>
                                                              <p className={`text-sm font-medium ${
                                                                  user.role === 'agent' 
                                                                      ? 'text-purple-600 dark:text-purple-400' 
                                                                      : user.role === 'admin' 
                                                                          ? 'text-red-600 dark:text-red-400'
                                                                          : 'text-gray-900 dark:text-white'
                                                              }`}>
                                                                  {user.username}
                                                                  {user.role === 'agent' && <span className="ml-1 text-[10px] bg-purple-100 dark:bg-purple-900/30 px-1 rounded">代理</span>}
                                                                  {user.role === 'admin' && <span className="ml-1 text-[10px] bg-red-100 dark:bg-red-900/30 px-1 rounded">管理员</span>}
                                                              </p>
                                                              <p className="text-xs text-gray-500 dark:text-gray-400">ID: {user.localId || user.id}</p>
                                                          </div>
                                                      </div>
                                                  </button>
                                              ))}
                                          </motion.div>
                                      )}
                                      </AnimatePresence>
                                  </div>
                                  )
                              )}
                              
                              <div className="relative">
                                  <input 
                                      type="text" 
                                      placeholder="或直接输入邀请码"
                                      value={createForm.inviteCode}
                                      disabled={!!selectedInviter}
                                      onChange={(e) => {
                                          let val = e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
                                          if (val.length > 6) val = val.slice(0, 6);
                                          setCreateForm({...createForm, inviteCode: val});
                                          
                                          if (inviteCodeCheckStatus !== 'idle') {
                                              setInviteCodeCheckStatus('idle');
                                              setInviteCodeCheckMessage('');
                                          }
                                      }}
                                      maxLength={6}
                                      onBlur={() => checkInviteCode(createForm.inviteCode)}
                                      className={`w-full pl-3 pr-10 py-2 border rounded-lg outline-none transition-colors ${
                                          !!selectedInviter ? 'bg-gray-100 text-gray-500 cursor-not-allowed border-gray-200 dark:border-gray-600 dark:bg-gray-800' :
                                          inviteCodeCheckStatus === 'valid' ? 'border-green-500 focus:border-green-500 focus:ring-2 focus:ring-green-500/20' :
                                          inviteCodeCheckStatus === 'invalid' ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20' :
                                          'border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500'
                                      }`}
                                  />
                                  <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                      {inviteCodeCheckStatus === 'checking' && <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />}
                                      {inviteCodeCheckStatus === 'valid' && <Check className="w-4 h-4 text-green-500" />}
                                      {inviteCodeCheckStatus === 'invalid' && <X className="w-4 h-4 text-red-500" />}
                                  </div>
                              </div>
                              {inviteCodeCheckMessage && (
                                  <p className={`text-xs mt-1 ml-1 ${
                                      inviteCodeCheckStatus === 'valid' ? 'text-green-600 dark:text-green-400' : 
                                      'text-red-600 dark:text-red-400'
                                  }`}>
                                      {inviteCodeCheckMessage}
                                  </p>
                              )}
                          </div>
                      </div>

                      <div className="pt-4 flex justify-end gap-3">
                          <button 
                              type="button" 
                              onClick={() => setShowCreateModal(false)}
                              className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg text-sm font-medium"
                          >
                              取消
                          </button>
                          <button 
                              type="submit" 
                              disabled={loading}
                              className="px-4 py-2 bg-blue-600 text-white hover:bg-blue-700 rounded-lg text-sm font-medium disabled:opacity-50"
                          >
                              {loading ? '创建中...' : '确认创建'}
                          </button>
                      </div>
                  </form>
              </motion.div>
          </div>
      )}

      {/* Edit User Modal */}
      {showEditModal && selectedUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowEditModal(false)}
              />
              <motion.div 
                  ref={editDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="编辑用户"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center shrink-0">
                      <h3 className="text-lg font-bold text-gray-900 dark:text-white">编辑用户: {selectedUser.username}</h3>
                  </div>
                  <form onSubmit={handleEditSubmit} className="flex flex-col flex-1 overflow-hidden">
                      <div className="p-6 space-y-4 overflow-y-auto custom-scrollbar flex-1">
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">用户名</label>
                          <div className="relative">
                              <input 
                                  type="text" 
                                  required
                                  minLength={3}
                                  maxLength={16}
                                  value={editForm.username}
                                  onChange={e => {
                                      setEditForm({...editForm, username: e.target.value});
                                      if (editUsernameCheckStatus !== 'idle') {
                                          setEditUsernameCheckStatus('idle');
                                          setEditUsernameCheckMessage('');
                                      }
                                  }}
                                  onBlur={() => checkEditUsername(editForm.username, selectedUser.username)}
                                  className={`w-full px-3 py-2 border rounded-lg bg-gray-50 dark:bg-gray-700 outline-none transition-colors ${
                                      editUsernameCheckStatus === 'available' ? 'border-green-500 focus:border-green-500 focus:ring-2 focus:ring-green-500/20' :
                                      editUsernameCheckStatus === 'taken' || editUsernameCheckStatus === 'error' ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20' :
                                      'border-gray-200 dark:border-gray-600 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20'
                                  }`}
                              />
                              <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                  {editUsernameCheckStatus === 'checking' && <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />}
                                  {editUsernameCheckStatus === 'available' && <Check className="w-4 h-4 text-green-500" />}
                                  {editUsernameCheckStatus === 'taken' && <X className="w-4 h-4 text-red-500" />}
                              </div>
                          </div>
                          {editUsernameCheckMessage ? (
                              <p className={`text-xs mt-1 ${
                                  editUsernameCheckStatus === 'available' ? 'text-green-600 dark:text-green-400' : 
                                  'text-red-600 dark:text-red-400'
                              }`}>
                                  {editUsernameCheckMessage}
                              </p>
                          ) : (
                              <p className="text-xs text-gray-500 mt-1">长度要求 3-16 个字符</p>
                          )}
                          <p className="text-xs text-orange-500 mt-1">注意：修改用户名将重置该用户的上游媒体账号，建议仅在必要时修改。</p>
                      </div>

                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">修改密码</label>
                          <div className="relative">
                              <input 
                                type="text" 
                                value={editForm.password}
                                onChange={e => {
                                    setEditForm({...editForm, password: e.target.value});
                                    setEditPasswordCheckStatus(checkPasswordValidity(e.target.value));
                                }}
                                placeholder="留空则不修改"
                                className={`w-full px-3 py-2 border rounded-lg bg-gray-50 dark:bg-gray-700 outline-none transition-colors ${
                                    editPasswordCheckStatus === 'invalid' ? 'border-red-300 focus:border-red-500' : 
                                    editPasswordCheckStatus === 'valid' ? 'border-green-300 focus:border-green-500' :
                                    'border-gray-200 dark:border-gray-600 focus:border-blue-500'
                                }`}
                            />
                              <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                  {editPasswordCheckStatus === 'valid' && <Check className="w-4 h-4 text-green-500" />}
                                  {editPasswordCheckStatus === 'invalid' && <X className="w-4 h-4 text-red-500" />}
                              </div>
                          </div>
                          <p className={`text-xs mt-1 ${
                              editPasswordCheckStatus === 'valid' ? 'text-green-600 dark:text-green-400' : 
                              editPasswordCheckStatus === 'invalid' ? 'text-red-600 dark:text-red-400' :
                              'text-gray-500'
                          }`}>
                              {editPasswordCheckStatus === 'invalid' ? '密码长度必须在 8-32 个字符之间' : '长度要求 8-32 个字符'}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                              {selectedUser.hasRecoverablePassword
                                  ? '系统已安全留存可恢复凭据；出于安全原因不再向前端显示。'
                                  : '系统未留存可恢复凭据；如需修改上游账号信息，请同时设置新密码。'}
                          </p>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">邮箱</label>
                              <input 
                                  type="email" 
                                  value={editForm.email}
                                  onChange={e => setEditForm({...editForm, email: e.target.value})}
                                  placeholder="可留空，用于接收通知"
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">邀请码</label>
                              <div className="relative">
                                  <input 
                                      type="text" 
                                      value={editForm.inviteCode}
                                      onChange={e => {
                                          let val = e.target.value.toUpperCase();
                                          // Only allow alphanumeric characters
                                          val = val.replace(/[^A-Z0-9]/g, '');
                                          
                                          // Enforce 6 characters limit
                                          if (val.length > 6) {
                                              val = val.slice(0, 6);
                                          }
                                          
                                          setEditForm({...editForm, inviteCode: val});
                                          
                                          if (val === (selectedUser.inviteCode || '')) {
                                              setUserInviteCodeCheckStatus('idle');
                                              setUserInviteCodeCheckMessage('');
                                          } else if (val.length === 6) {
                                              checkUserInviteCode(val, selectedUser.inviteCode || '');
                                          } else {
                                              setUserInviteCodeCheckStatus('error');
                                              setUserInviteCodeCheckMessage('邀请码必须为6位大写字母或数字');
                                          }
                                      }}
                                      maxLength={6}
                                      className={`w-full px-3 py-2 border rounded-lg bg-gray-50 dark:bg-gray-700 outline-none transition-colors ${
                                          userInviteCodeCheckStatus === 'valid' ? 'border-green-500 focus:border-green-500 focus:ring-2 focus:ring-green-500/20' :
                                          userInviteCodeCheckStatus === 'taken' || userInviteCodeCheckStatus === 'error' ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20' :
                                          'border-gray-200 dark:border-gray-600 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20'
                                      }`}
                                  />
                                  <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                      {userInviteCodeCheckStatus === 'checking' && <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />}
                                      {userInviteCodeCheckStatus === 'valid' && <Check className="w-4 h-4 text-green-500" />}
                                      {userInviteCodeCheckStatus === 'taken' && <X className="w-4 h-4 text-red-500" />}
                                  </div>
                              </div>
                              {userInviteCodeCheckMessage && (
                                  <p className={`text-xs mt-1 ${
                                      userInviteCodeCheckStatus === 'valid' ? 'text-green-600 dark:text-green-400' : 
                                      'text-red-600 dark:text-red-400'
                                  }`}>
                                      {userInviteCodeCheckMessage}
                                  </p>
                              )}
                          </div>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">钱包余额 ({walletUnitLabel})</label>
                              <input 
                                  type="number" 
                                  step="0.01"
                                  value={editForm.balance}
                                  onChange={e => setEditForm({...editForm, balance: parseFloat(e.target.value)})}
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">返利佣金 ({walletUnitLabel})</label>
                              <input 
                                  type="number" 
                                  step="0.01"
                                  value={editForm.commissionBalance}
                                  onChange={e => setEditForm({...editForm, commissionBalance: parseFloat(e.target.value)})}
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                      </div>

                      <div>
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">上级 (绑定代理)</label>
                              
                              {/* Display Selected Inviter */}
                              {selectedEditInviter ? (
                                  <div className="flex items-center justify-between p-2 mb-2 bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800 rounded-lg">
                                      <div className="flex items-center gap-2">
                                          <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-white ${
                                              (selectedEditInviter as any).role === 'agent' 
                                                  ? 'bg-purple-500 dark:bg-purple-600' 
                                                  : 'bg-gray-400 dark:bg-gray-600'
                                          }`}>
                                              {selectedEditInviter.username?.charAt(0).toUpperCase()}
                                          </div>
                                          <div>
                                              <p className="text-sm font-medium text-gray-900 dark:text-white">
                                                  {selectedEditInviter.username}
                                                  <span className="ml-1 text-xs text-gray-500">(ID: {selectedEditInviter.id})</span>
                                              </p>
                                          </div>
                                      </div>
                                      <button 
                                          type="button" 
                                          onClick={() => {
                                              setSelectedEditInviter(null);
                                              setEditForm({...editForm, inviterId: ''});
                                              // Clear and unlock invite code
                                              setEditSearchInviteCode('');
                                              setEditInviteCodeCheckStatus('idle');
                                              setEditInviteCodeCheckMessage('');
                                          }}
                                          className="p-1 hover:bg-red-100 dark:hover:bg-red-900/30 rounded-full text-gray-400 hover:text-red-500 transition-colors"
                                      >
                                          <X className="w-4 h-4" />
                                      </button>
                                  </div>
                              ) : (
                                  !editSearchInviteCode && (
                                  <div className="relative mb-2">
                                      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                                      <input 
                                          type="text" 
                                          placeholder="搜索用户名/ID 绑定上级"
                                          value={editSearchInviterQuery}
                                          onChange={(e) => setEditSearchInviterQuery(e.target.value)}
                                          onFocus={() => setShowEditInviterDropdown(true)}
                                          onBlur={() => setTimeout(() => setShowEditInviterDropdown(false), 200)}
                                          className="w-full pl-10 pr-4 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm"
                                      />
                                      {isSearchingEditInviter && (
                                          <div className="absolute right-3 top-1/2 -translate-y-1/2">
                                              <RefreshCw className="w-4 h-4 text-blue-500 animate-spin" />
                                          </div>
                                      )}
                                      
                                      {/* Search Results Dropdown */}
                                      <AnimatePresence>
                                      {showEditInviterDropdown && (editInviterResults.length > 0 || (isSearchingEditInviter === false && !editSearchInviterQuery && frequentAgents.length > 0)) && (
                                          <motion.div 
                                              initial={{ opacity: 0, y: -10 }}
                                              animate={{ opacity: 1, y: 0 }}
                                              exit={{ opacity: 0, y: -10 }}
                                              transition={{ duration: 0.2 }}
                                              className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg z-20 max-h-48 overflow-y-auto"
                                          >
                                              {/* Frequent Agents Section */}
                                              {!editSearchInviterQuery && frequentAgents.length > 0 && (
                                                  <>
                                                      <div className="px-3 py-1.5 text-xs font-semibold text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/30 border-b border-gray-100 dark:border-gray-700">
                                                          常用代理
                                                      </div>
                                                      {frequentAgents.map(user => (
                                                          <button
                                                              key={`frequent-${user.id}`}
                                                              type="button"
                                                              onClick={() => selectEditInviter(user)}
                                                              className="w-full px-4 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center justify-between group border-b last:border-0 border-gray-100 dark:border-gray-700/50"
                                                          >
                                                              <div className="flex items-center gap-2">
                                                                  <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-white ${
                                                                      user.role === 'agent' 
                                                                          ? 'bg-purple-500 dark:bg-purple-600' 
                                                                          : user.role === 'admin' 
                                                                              ? 'bg-red-500 dark:bg-red-600'
                                                                              : 'bg-gray-400 dark:bg-gray-600'
                                                                  }`}>
                                                                      {user.username.charAt(0).toUpperCase()}
                                                                  </div>
                                                                  <div>
                                                                      <p className={`text-sm font-medium ${
                                                                          user.role === 'agent' 
                                                                              ? 'text-purple-600 dark:text-purple-400' 
                                                                              : user.role === 'admin' 
                                                                                  ? 'text-red-600 dark:text-red-400'
                                                                                  : 'text-gray-900 dark:text-white'
                                                                      }`}>
                                                                          {user.username}
                                                                          {user.role === 'agent' && <span className="ml-1 text-[10px] bg-purple-100 dark:bg-purple-900/30 px-1 rounded">代理</span>}
                                                                          {user.role === 'admin' && <span className="ml-1 text-[10px] bg-red-100 dark:bg-red-900/30 px-1 rounded">管理员</span>}
                                                                      </p>
                                                                      <p className="text-xs text-gray-500 dark:text-gray-400">ID: {user.localId || user.id}</p>
                                                                  </div>
                                                              </div>
                                                          </button>
                                                      ))}
                                                  </>
                                              )}
                                              
                                              {/* Search Results Section */}
                                              {editInviterResults.map(user => (
                                                  <button
                                                      key={user.id}
                                                      type="button"
                                                      onClick={() => selectEditInviter(user)}
                                                      className="w-full px-4 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center justify-between group border-b last:border-0 border-gray-100 dark:border-gray-700/50"
                                                  >
                                                      <div className="flex items-center gap-2">
                                                          <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-white ${
                                                              user.role === 'agent' 
                                                                  ? 'bg-purple-500 dark:bg-purple-600' 
                                                                  : user.role === 'admin' 
                                                                      ? 'bg-red-500 dark:bg-red-600'
                                                                      : 'bg-gray-400 dark:bg-gray-600'
                                                          }`}>
                                                              {user.username.charAt(0).toUpperCase()}
                                                          </div>
                                                          <div>
                                                              <p className={`text-sm font-medium ${
                                                                  user.role === 'agent' 
                                                                      ? 'text-purple-600 dark:text-purple-400' 
                                                                      : user.role === 'admin' 
                                                                          ? 'text-red-600 dark:text-red-400'
                                                                          : 'text-gray-900 dark:text-white'
                                                              }`}>
                                                                  {user.username}
                                                                  {user.role === 'agent' && <span className="ml-1 text-[10px] bg-purple-100 dark:bg-purple-900/30 px-1 rounded">代理</span>}
                                                                  {user.role === 'admin' && <span className="ml-1 text-[10px] bg-red-100 dark:bg-red-900/30 px-1 rounded">管理员</span>}
                                                              </p>
                                                              <p className="text-xs text-gray-500 dark:text-gray-400">ID: {user.localId || user.id}</p>
                                                          </div>
                                                      </div>
                                                  </button>
                                              ))}
                                          </motion.div>
                                      )}
                                      </AnimatePresence>
                                  </div>
                                  )
                              )}

                              {/* Manual Invite Code Input */}
                              <div className="relative">
                                  <input 
                                      type="text" 
                                      placeholder="或直接输入邀请码"
                                      value={editSearchInviteCode}
                                      maxLength={6}
                                      disabled={!!selectedEditInviter} // Lock if inviter selected
                                      onChange={(e) => {
                                          let val = e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
                                          if (val.length > 6) val = val.slice(0, 6);
                                          setEditSearchInviteCode(val);
                                          if (editInviteCodeCheckStatus !== 'idle') {
                                              setEditInviteCodeCheckStatus('idle');
                                              setEditInviteCodeCheckMessage('');
                                          }
                                      }}
                                      onBlur={() => checkEditInviteCode(editSearchInviteCode)}
                                      className={`w-full pl-3 pr-10 py-2 border rounded-lg outline-none transition-colors ${
                                          !!selectedEditInviter ? 'bg-gray-100 text-gray-500 cursor-not-allowed border-gray-200 dark:border-gray-600 dark:bg-gray-800' :
                                          editInviteCodeCheckStatus === 'valid' ? 'border-green-500 focus:border-green-500 focus:ring-2 focus:ring-green-500/20' :
                                          editInviteCodeCheckStatus === 'invalid' ? 'border-red-500 focus:border-red-500 focus:ring-2 focus:ring-red-500/20' :
                                          'border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500'
                                      }`}
                                  />
                                  <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
                                      {editInviteCodeCheckStatus === 'checking' && <Loader2 className="w-4 h-4 text-blue-500 animate-spin" />}
                                      {editInviteCodeCheckStatus === 'valid' && <Check className="w-4 h-4 text-green-500" />}
                                      {editInviteCodeCheckStatus === 'invalid' && <X className="w-4 h-4 text-red-500" />}
                                  </div>
                              </div>
                              {editInviteCodeCheckMessage && (
                                  <p className={`text-xs mt-1 ml-1 ${
                                      editInviteCodeCheckStatus === 'valid' ? 'text-green-600 dark:text-green-400' : 
                                      'text-red-600 dark:text-red-400'
                                  }`}>
                                      {editInviteCodeCheckMessage}
                                  </p>
                              )}

                              {/* Manual ID Input (Small fallback) - Removed as per request */}
                          </div>
                          <div className="mt-4">
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">创建日期</label>
                              <DateTimePicker 
                                  value={editForm.createdAt}
                                  onChange={val => setEditForm({...editForm, createdAt: val})}
                                  placeholder="选择创建日期"
                              />
                          </div>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                          <div>
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">总流量 (GB)</label>
                              <input 
                                  type="number" 
                                  min="0"
                                  value={editForm.trafficLimit}
                                  onChange={e => setEditForm({...editForm, trafficLimit: parseInt(e.target.value)})}
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                          <div>
                              <div className="flex justify-between items-center mb-1">
                                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">已用流量 (MB)</label>
                                  {editForm.trafficUsed > 0 && (
                                      <span className="text-xs text-blue-600 dark:text-blue-400 font-medium bg-blue-50 dark:bg-blue-900/20 px-1.5 py-0.5 rounded">
                                          ≈ {(editForm.trafficUsed / 1024).toFixed(2)} GB
                                      </span>
                                  )}
                              </div>
                              <input 
                                  type="number" 
                                  min="0"
                                  value={editForm.trafficUsed}
                                  onChange={e => setEditForm({...editForm, trafficUsed: parseInt(e.target.value) || 0})}
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none"
                              />
                          </div>
                      </div>

                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">有效期至</label>
                          <DateTimePicker 
                              value={editForm.expireDate}
                              onChange={val => {
                                  // Update date and reset days or recalculate days? 
                                  // Let's reset days to 0 as we are setting absolute date
                                  setEditForm({...editForm, expireDate: val, days: 0});
                              }}
                              placeholder="选择有效期"
                          />
                      </div>

                      <div className="p-4 bg-blue-50 dark:bg-blue-900/10 rounded-xl space-y-4">
                          <h4 className="text-sm font-semibold text-blue-800 dark:text-blue-300">有效期调整</h4>
                          
                          <div className="flex flex-col gap-3">
                              {/* Quick Adjustment Buttons */}
                              <div className="grid grid-cols-4 gap-2">
                                {[30, 90, 180, 365].map(days => (
                                    <button
                                        key={days}
                                        type="button"
                                        onClick={() => {
                                            if (editForm.days === days) {
                                                const baseDate = (selectedUser?.expireDate && new Date(selectedUser.expireDate) > new Date()) 
                                                    ? new Date(selectedUser.expireDate) 
                                                    : new Date();
                                                // Reset to base date (0 days added)
                                                const offset = baseDate.getTimezoneOffset() * 60000;
                                                const localDate = new Date(baseDate.getTime() - offset);
                                                const formattedDate = localDate.toISOString().slice(0, 16);
                                                
                                                setEditForm(prev => ({ 
                                                    ...prev, 
                                                    days: 0,
                                                    expireDate: formattedDate
                                                }));
                                            } else {
                                                const baseDate = (selectedUser?.expireDate && new Date(selectedUser.expireDate) > new Date()) 
                                                    ? new Date(selectedUser.expireDate) 
                                                    : new Date();
                                                const targetDate = new Date(baseDate);
                                                targetDate.setDate(targetDate.getDate() + days);
                                                const offset = targetDate.getTimezoneOffset() * 60000;
                                                const localDate = new Date(targetDate.getTime() - offset);
                                                const formattedDate = localDate.toISOString().slice(0, 16);
                                                
                                                setEditForm(prev => ({ 
                                                    ...prev, 
                                                    days: days,
                                                    expireDate: formattedDate
                                                }));
                                            }
                                        }}
                                        className={`px-2 py-2 border rounded-lg text-sm font-medium transition-all shadow-sm active:scale-95 ${
                                            editForm.days === days
                                            ? 'bg-blue-600 border-blue-600 text-white shadow-blue-500/30'
                                            : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-blue-50 dark:hover:bg-blue-900/20 hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-200 dark:hover:border-blue-800'
                                        }`}
                                    >
                                        +{days}天
                                    </button>
                                ))}
                            </div>

                            {/* Manual Input Display */}
                            <div className="relative w-full">
                                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-gray-500 dark:text-gray-400 pointer-events-none font-medium">
                                    总计调整
                                </div>
                                <input 
                                    type="number" 
                                    value={editForm.days}
                                    onChange={e => {
                                        const val = e.target.value;
                                        if (val === '') {
                                            setEditForm({...editForm, days: ''});
                                        } else {
                                            const days = parseInt(val);
                                            const baseDate = (selectedUser?.expireDate && new Date(selectedUser.expireDate) > new Date()) 
                                                ? new Date(selectedUser.expireDate) 
                                                : new Date();
                                            const targetDate = new Date(baseDate);
                                            targetDate.setDate(targetDate.getDate() + days);
                                            const offset = targetDate.getTimezoneOffset() * 60000;
                                            const localDate = new Date(targetDate.getTime() - offset);
                                            const formattedDate = localDate.toISOString().slice(0, 16);
                                            
                                            setEditForm({...editForm, days: days, expireDate: formattedDate});
                                        }
                                    }}
                                      onBlur={() => {
                                          if (editForm.days === '') {
                                              const baseDate = (selectedUser?.expireDate && new Date(selectedUser.expireDate) > new Date()) 
                                                  ? new Date(selectedUser.expireDate) 
                                                  : new Date();
                                              // Handle timezone offset for consistency
                                              const offset = baseDate.getTimezoneOffset() * 60000;
                                              const localDate = new Date(baseDate.getTime() - offset);
                                              const formattedDate = localDate.toISOString().slice(0, 16);
                                              
                                              setEditForm({...editForm, days: 0, expireDate: formattedDate});
                                          }
                                      }}
                                      className={`w-full pl-16 pr-8 py-2.5 text-center border rounded-lg outline-none text-sm font-bold shadow-sm transition-all ${
                                          typeof editForm.days === 'number' && editForm.days > 0 ? 'border-green-200 bg-green-50 text-green-700 dark:bg-green-900/20 dark:border-green-800 dark:text-green-400' :
                                          typeof editForm.days === 'number' && editForm.days < 0 ? 'border-red-200 bg-red-50 text-red-700 dark:bg-red-900/20 dark:border-red-800 dark:text-red-400' :
                                          'border-gray-200 bg-white text-gray-700 dark:bg-gray-800 dark:border-gray-600 dark:text-gray-300'
                                      }`}
                                  />
                                  <div className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-gray-500 dark:text-gray-400 pointer-events-none font-medium">
                                      天
                                  </div>
                              </div>
                          </div>
                          
                          <div className="bg-white/50 dark:bg-black/20 rounded-lg p-3 border border-blue-100 dark:border-blue-800/30 flex justify-between items-center text-xs">
                              <div className="flex flex-col gap-0.5">
                                  <span className="text-gray-500 dark:text-gray-400">当前到期</span>
                                  <span className="font-medium text-gray-700 dark:text-gray-300">
                                      {selectedUser.expireDate ? new Date(selectedUser.expireDate).toLocaleDateString('en-CA') : '无期限'}
                                  </span>
                              </div>
                              
                              <div className="flex items-center gap-2 text-blue-300">
                                  <ChevronRight className="w-4 h-4" />
                              </div>

                              <div className="flex flex-col gap-0.5 text-right">
                                  <span className="text-gray-500 dark:text-gray-400">预计到期</span>
                                  <span className={`font-medium ${editForm.days && editForm.days !== 0 ? 'text-blue-600 dark:text-blue-400' : 'text-gray-700 dark:text-gray-300'}`}>
                                       {
                                           selectedUser.expireDate 
                                           ? new Date(new Date(selectedUser.expireDate).getTime() + (typeof editForm.days === 'number' ? editForm.days : 0) * 24 * 60 * 60 * 1000).toLocaleDateString('en-CA')
                                           : '无期限'
                                       }
                                  </span>
                              </div>
                          </div>
                      </div>

                      <div className="bg-gray-50 dark:bg-gray-900/30 p-3 rounded-lg border border-gray-100 dark:border-gray-700/50">
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">管理员备注</label>
                          <input 
                              type="text" 
                              value={editForm.note}
                              onChange={(e) => setEditForm({...editForm, note: e.target.value})}
                              placeholder="添加备注信息（仅管理员可见），可留空"
                              className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 outline-none text-sm"
                          />
                          <p className="text-xs text-gray-500 mt-1">备注内容将显示在用户列表的用户名旁边。</p>
                      </div>

                      </div>
                      <div className="p-4 border-t border-gray-100 dark:border-gray-700 flex justify-end gap-3 bg-gray-50/50 dark:bg-gray-800/50 shrink-0">
                          <button 
                              type="button" 
                              onClick={() => setShowEditModal(false)}
                              className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg text-sm font-medium"
                          >
                              取消
                          </button>
                          <button 
                              type="submit" 
                              disabled={loading}
                              className="px-4 py-2 bg-blue-600 text-white hover:bg-blue-700 rounded-lg text-sm font-medium disabled:opacity-50"
                          >
                              {loading ? '保存中...' : '保存更改'}
                          </button>
                      </div>
                  </form>
              </motion.div>
          </div>
      )}
      {/* Set Agent Modal */}
      {showAgentModal && selectedUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowAgentModal(false)}
              />
              <motion.div 
                  ref={agentDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="设置代理商"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 border-b border-gray-100 dark:border-gray-700 flex justify-between items-center shrink-0">
                      <h3 className="text-lg font-bold text-gray-900 dark:text-white">设置代理商</h3>
                      <button onClick={() => setShowAgentModal(false)} className="p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors">
                          <X className="w-5 h-5 text-gray-500" />
                      </button>
                  </div>
                  <form onSubmit={handleAgentSubmit} className="p-6 space-y-4 overflow-y-auto custom-scrollbar flex-1">
                      <div className="flex items-center gap-3 mb-4">
                           <div className="w-12 h-12 rounded-full bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center shrink-0">
                               <Users className="w-6 h-6 text-purple-600 dark:text-purple-400" />
                           </div>
                           <div>
                               <p className="font-medium text-gray-900 dark:text-white">即将设置 {selectedUser.username} 为代理商</p>
                               <p className="text-xs text-gray-500 dark:text-gray-400">请设置该代理商的拿货折扣（百分比）</p>
                           </div>
                      </div>

                      <div>
                          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">拿货折扣 (%)</label>
                          <div className="relative">
                              <input 
                                  type="number" 
                                  required
                                  min="1"
                                  max="100"
                                  value={agentForm.discount}
                                  onChange={e => setAgentForm({ discount: parseInt(e.target.value) })}
                                  className="w-full px-3 py-2 border border-gray-200 dark:border-gray-600 rounded-lg bg-gray-50 dark:bg-gray-700 focus:ring-2 focus:ring-purple-500/20 focus:border-purple-500 outline-none pr-8"
                              />
                              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400">%</span>
                          </div>
                          <p className="text-xs text-gray-500 mt-1">例如设置 80 表示 8折，代理商购买商品时只需支付原价的 80%</p>
                      </div>

                      <div className="pt-4 flex justify-end gap-3">
                          <button 
                              type="button" 
                              onClick={() => setShowAgentModal(false)}
                              className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg text-sm font-medium"
                          >
                              取消
                          </button>
                          <button 
                              type="submit" 
                              className="px-4 py-2 bg-purple-600 text-white hover:bg-purple-700 rounded-lg text-sm font-medium"
                          >
                              确认设置
                          </button>
                      </div>
                  </form>
              </motion.div>
          </div>
      )}

      {/* Set User Confirm Modal */}
      {showUserConfirmModal && selectedUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowUserConfirmModal(false)}
              />
              <motion.div 
                  ref={userConfirmDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="确认降级为普通用户"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                      <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center mb-4 mx-auto">
                          <UserIcon className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                      </div>
                      <h3 className="text-xl font-bold text-center text-gray-900 dark:text-white mb-2">确认降级为普通用户?</h3>
                      <p className="text-center text-gray-500 dark:text-gray-400 mb-6">
                          您即将把 <span className="font-bold text-gray-900 dark:text-white">{selectedUser.username}</span> 降级为普通用户。<br/>
                          该用户将失去代理商权限，且不再获得佣金。
                      </p>
                      
                      <div className="flex gap-3">
                          <button 
                              onClick={() => setShowUserConfirmModal(false)}
                              className="flex-1 px-4 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                          >
                              取消
                          </button>
                          <button 
                              onClick={handleUserConfirm}
                              className="flex-1 px-4 py-2.5 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors"
                          >
                              确认降级
                          </button>
                      </div>
                </div>
            </motion.div>
          </div>
      )}

      {/* Set Admin Confirm Modal */}
      {showAdminConfirmModal && selectedUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowAdminConfirmModal(false)}
              />
              <motion.div 
                  ref={adminConfirmDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="确认设为管理员"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                      <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-4 mx-auto">
                          <Shield className="w-6 h-6 text-red-600 dark:text-red-400" />
                      </div>
                      <h3 className="text-xl font-bold text-center text-gray-900 dark:text-white mb-2">确认设为管理员?</h3>
                      <p className="text-center text-gray-500 dark:text-gray-400 mb-6">
                          您即将把 <span className="font-bold text-gray-900 dark:text-white">{selectedUser.username}</span> 设为管理员。<br/>
                          该用户将拥有系统的<span className="text-red-600 dark:text-red-400 font-bold">最高权限</span>，包括管理用户、订单和系统设置。
                      </p>
                      
                      <div className="flex gap-3">
                          <button 
                              onClick={() => setShowAdminConfirmModal(false)}
                              className="flex-1 px-4 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                          >
                              取消
                          </button>
                          <button 
                              onClick={handleAdminConfirm}
                              className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-xl font-medium hover:bg-red-700 transition-colors"
                          >
                              确认设置
                          </button>
                      </div>
                  </div>
              </motion.div>
          </div>
      )}

      {/* Revoke Admin Confirm Modal */}
      {showRevokeAdminModal && selectedUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowRevokeAdminModal(false)}
              />
              <motion.div 
                  ref={revokeAdminDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="确认取消管理员权限"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                      <div className="w-12 h-12 rounded-full bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center mb-4 mx-auto">
                          <UserMinus className="w-6 h-6 text-orange-600 dark:text-orange-400" />
                      </div>
                      <h3 className="text-xl font-bold text-center text-gray-900 dark:text-white mb-2">确认取消管理员权限?</h3>
                      <p className="text-center text-gray-500 dark:text-gray-400 mb-6">
                          您即将取消 <span className="font-bold text-gray-900 dark:text-white">{selectedUser.username}</span> 的管理员权限。<br/>
                          该用户将降级为普通用户，失去后台管理访问权限。
                      </p>
                      
                      <div className="flex gap-3">
                          <button 
                              onClick={() => setShowRevokeAdminModal(false)}
                              className="flex-1 px-4 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                          >
                              取消
                          </button>
                          <button 
                              onClick={handleRevokeAdmin}
                              className="flex-1 px-4 py-2.5 bg-orange-600 text-white rounded-xl font-medium hover:bg-orange-700 transition-colors"
                          >
                              确认取消
                          </button>
                      </div>
                  </div>
              </motion.div>
          </div>
      )}
      {/* Create User Success Modal */}
      {showCreateSuccessModal && createdUser && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setShowCreateSuccessModal(false)}
              />
              <motion.div 
                  ref={createSuccessDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="用户创建成功"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="overflow-y-auto custom-scrollbar flex-1">
                      <div className="p-6 text-center">
                      <div className="w-16 h-16 bg-green-100 dark:bg-green-900/30 rounded-full flex items-center justify-center mx-auto mb-4">
                          <Check className="w-8 h-8 text-green-600 dark:text-green-400" />
                      </div>
                      <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2">用户创建成功</h3>
                      <p className="text-gray-500 dark:text-gray-400">账号已同步至上游媒体服务</p>
                  </div>

                  <div className="px-6 pb-6 space-y-4">
                      <div className="bg-gray-50 dark:bg-gray-900/50 rounded-xl p-4 border border-gray-100 dark:border-gray-700 space-y-3">
                          <div className="flex justify-between items-center pb-3 border-b border-gray-100 dark:border-gray-700">
                              <span className="text-sm text-gray-500 dark:text-gray-400">用户名</span>
                              <span className="font-medium text-gray-900 dark:text-white">{createdUser.username}</span>
                          </div>
                          <div className="flex justify-between items-center pb-3 border-b border-gray-100 dark:border-gray-700">
                              <span className="text-sm text-gray-500 dark:text-gray-400">初始密码</span>
                              <span className="font-mono font-medium text-gray-900 dark:text-white bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">
                                  {temporaryPassword || '******'}
                              </span>
                          </div>
                          <div className="flex justify-between items-center pb-3 border-b border-gray-100 dark:border-gray-700">
                              <span className="text-sm text-gray-500 dark:text-gray-400">到期时间</span>
                              <span className="font-medium text-gray-900 dark:text-white">
                                  {createdUser.expireDate ? new Date(createdUser.expireDate).toLocaleDateString('zh-CN') : '无期限'}
                              </span>
                          </div>
                          <div className="flex justify-between items-center">
                              <span className="text-sm text-gray-500 dark:text-gray-400">总流量</span>
                              <span className="font-medium text-gray-900 dark:text-white">
                                  {createdUser.trafficLimit ? `${createdUser.trafficLimit} GB` : '∞'}
                              </span>
                          </div>
                      </div>

                      <div className="flex gap-3">
                          <button 
                              onClick={() => setShowCreateSuccessModal(false)}
                              className="flex-1 px-4 py-2 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                          >
                              关闭
                          </button>
                          <button 
                              onClick={() => {
                                  const trafficLimit = createdUser.trafficLimit ? `${createdUser.trafficLimit} GB` : '∞';
                                  const expireDate = createdUser.expireDate ? new Date(createdUser.expireDate).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-') : '无期限';
                                  const now = new Date();
                                  
                                  // Calculate remaining days
                                  let remainingDays = '无期限';
                                  if (createdUser.expireDate) {
                                      const end = new Date(createdUser.expireDate);
                                      const diffTime = Math.abs(end.getTime() - now.getTime());
                                      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)); 
                                      remainingDays = `${diffDays}天`;
                                  }

                                  const resetDay = createdUser.trafficResetDay ? `每月${createdUser.trafficResetDay}日` : "每月1日"; 

                                  const copyTime = now.toLocaleString('zh-CN', { 
                                      year: 'numeric', 
                                      month: '2-digit', 
                                      day: '2-digit', 
                                      hour: '2-digit', 
                                      minute: '2-digit', 
                                      second: '2-digit',
                                      hour12: false
                                  }).replace(/\//g, '-');
                    
                                  const info = [
                                      `用户创建成功`,
                                      `用户名: ${createdUser.username}`,
                                      `初始密码: ${temporaryPassword || '******'}`,
                                      `到期时间: ${expireDate}`,
                                      `剩余时长: ${remainingDays}`,
                                      `总流量: ${trafficLimit}/每月`,
                                      `流量重置日: ${resetDay}`,
                                      `当前用户信息复制时间: ${copyTime}`
                                  ].join('\n');
                    
                                  copyText(info)
                                      .then((copied) => {
                                          if (!copied) {
                                              toast.error('复制失败，请手动复制');
                                              return;
                                          }
                                          toast.success('已复制到剪贴板');
                                          setShowCreateSuccessModal(false);
                                      })
                                      .catch(() => toast.error('复制失败，请手动复制'));
                              }}
                              className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-xl font-medium hover:bg-blue-700 transition-colors shadow-sm flex items-center justify-center gap-2"
                          >
                              <Copy className="w-4 h-4" />
                            一键复制信息
                        </button>
                    </div>
                </div>
                </div>
            </motion.div>
        </div>
    )}
      {/* Import User Modal */}
      {isImportModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => setIsImportModalOpen(false)}
              />
              <motion.div 
                  ref={importDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="导入用户数据"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                      <div className="w-12 h-12 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center mb-4 mx-auto">
                          <Users className="w-6 h-6 text-blue-600 dark:text-blue-400" />
                      </div>
                      <h3 className="text-xl font-bold text-center text-gray-900 dark:text-white mb-2">导入用户数据</h3>
                      <p className="text-center text-gray-500 dark:text-gray-400 mb-6">
                          请上传之前导出的 JSON 或 CSV 文件。<br/>
                          系统将跳过已存在的用户名/邮箱。
                      </p>
                      
                      <div className="flex flex-col gap-4">
                          <input 
                              type="file" 
                              accept=".json,.csv"
                              onChange={(e) => {
                                  if (e.target.files?.[0]) {
                                      handleImport(e.target.files[0]);
                                  }
                              }}
                              className="block w-full text-sm text-gray-500
                                file:mr-4 file:py-2 file:px-4
                                file:rounded-full file:border-0
                                file:text-sm file:font-semibold
                                file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100
                                dark:file:bg-blue-900/40 dark:file:text-blue-200 dark:hover:file:bg-blue-900/60
                              "
                          />
                          {importing && (
                              <div className="flex items-center justify-center gap-2 text-blue-600">
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                  <span>导入中...</span>
                              </div>
                          )}
                          <button 
                              onClick={() => setIsImportModalOpen(false)}
                              className="w-full px-4 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                          >
                              取消
                          </button>
                      </div>
                  </div>
              </motion.div>
          </div>
      )}
      <ImportResultModal result={importResult} onClose={() => setImportResult(null)} />
      
      {/* Import Progress Modal */}
      {importProgress.total > 0 && (
        <div className="fixed inset-0 bg-black/50 z-[110] flex items-center justify-center p-4">
          <div className="bg-white dark:bg-gray-800 rounded-2xl w-full max-w-md shadow-2xl flex flex-col max-h-[90vh]">
            <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
            <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-4">正在导入用户...</h3>
            <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-4 mb-2 overflow-hidden">
              <div 
                className="bg-blue-600 h-4 rounded-full transition-all duration-300 ease-out"
                style={{ width: `${Math.min(100, (importProgress.current / importProgress.total) * 100)}%` }}
              ></div>
            </div>
            <div className="flex justify-between text-sm text-gray-500 dark:text-gray-400">
              <span>{importProgress.current} / {importProgress.total}</span>
              <span>{Math.round(Math.min(100, (importProgress.current / importProgress.total) * 100))}%</span>
            </div>
            <p className="text-xs text-gray-400 mt-4 text-center">
              正在同步远程数据，请勿关闭页面...
            </p>
          </div>
        </div>
      </div>
    )}

      {/* Expiry reminder workbench */}
      <UserNotifyDialog
          isOpen={showNotifyModal}
          onClose={() => setShowNotifyModal(false)}
          selectedIds={Array.from(selectedUserIds).map((id) => parseInt(id))}
          lifecycleStats={lifecycleStats}
          initialFilter={filter}
      />

      {/* Bulk Delete Modal */}
      {showBulkDeleteModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <div 
                  className="absolute inset-0 bg-black/50 backdrop-blur-sm"
                  onClick={() => !isDeleting && setShowBulkDeleteModal(false)}
              />
              <motion.div 
                  ref={bulkDeleteDialogRef}
                  role="dialog"
                  aria-modal="true"
                  aria-label="批量删除用户"
                  tabIndex={-1}
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="relative z-10 bg-white dark:bg-gray-800 rounded-2xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]"
              >
                  <div className="p-6 overflow-y-auto custom-scrollbar flex-1">
                      <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-4 mx-auto">
                          <Trash2 className="w-6 h-6 text-red-600 dark:text-red-400" />
                      </div>
                      <h3 className="text-xl font-bold text-center text-gray-900 dark:text-white mb-2">
                          {isDeleting ? '正在删除...' : (bulkDeleteMode === 'selected' ? '确认删除选中用户?' : '确认清空已到期用户?')}
                      </h3>
                      
                      {isDeleting ? (
                          <div className="py-4">
                             <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-4 mb-2 overflow-hidden">
                                <motion.div 
                                    className="bg-red-600 h-4 rounded-full"
                                    initial={{ width: 0 }}
                                    animate={{ width: `${deleteProgress.total > 0 ? (deleteProgress.processed / deleteProgress.total) * 100 : 0}%` }}
                                    transition={{ ease: "easeOut" }}
                                />
                             </div>
                             <div className="flex justify-between text-sm text-gray-500 dark:text-gray-400">
                                <span>{deleteProgress.processed} / {deleteProgress.total}</span>
                                <span>{deleteProgress.total > 0 ? Math.round((deleteProgress.processed / deleteProgress.total) * 100) : 0}%</span>
                             </div>
                             <p className="text-xs text-gray-400 mt-2 text-center">
                                正在同步删除远程账号，请勿关闭页面...
                             </p>
                          </div>
                      ) : (
                        <>
                          <p className="text-center text-gray-500 dark:text-gray-400 mb-6">
                              {bulkDeleteMode === 'selected' 
                                  ? `您即将删除选中的 ${selectedUserIds.size} 位用户。` 
                                  : '您即将删除所有已到期的用户。'}
                              <br/>
                              此操作将永久删除用户数据且<span className="text-red-600 dark:text-red-400 font-bold">不可恢复</span>。
                          </p>
                          
                          <div className="flex gap-3">
                              <button 
                                  onClick={() => setShowBulkDeleteModal(false)}
                                  className="flex-1 px-4 py-2.5 border border-gray-200 dark:border-gray-700 rounded-xl text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                              >
                                  取消
                              </button>
                              <button 
                                  onClick={confirmBulkDelete}
                                  disabled={loading}
                                  className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-xl font-medium hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
                              >
                                  {loading ? (
                                      <>
                                          <RefreshCw className="w-4 h-4 animate-spin" />
                                          准备中...
                                      </>
                                  ) : (
                                      '确认删除'
                                  )}
                              </button>
                          </div>
                        </>
                      )}
                  </div>
              </motion.div>
          </div>
      )}
      <UserDrawer
        user={drawerUser}
        open={drawerOpen}
        tab={drawerTab}
        onClose={closeDrawer}
        onChanged={() => fetchUsers(true)}
      />
    </div>
    </MotionConfig>
  );
}
