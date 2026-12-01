'use client';

import { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { 
  Plus, 
  Search, 
  Trash2, 
  AlertCircle,
  Info,
  ArrowUpDown,
  Edit3,
  Image as ImageIcon,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import clsx from 'clsx';
import 'react-markdown-editor-lite/lib/index.css';
import MarkdownIt from 'markdown-it';
import dayjs from 'dayjs';
import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import Select from '@/components/ui/Select';
import Switch from '@/components/ui/Switch';
import Modal from '@/components/ui/Modal';
import DateTimePicker from '@/components/ui/DateTimePicker';
import ActionButtons from '@/components/ui/ActionButtons';
import Pagination from '@/components/ui/Pagination';

const MdEditor = dynamic(() => import('react-markdown-editor-lite'), {
  ssr: false,
  loading: () => <div className="h-[400px] w-full bg-gray-50 dark:bg-gray-800 animate-pulse rounded-xl" />
});

const mdParser = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
});

export default function AdminNoticesPage() {
  const [notices, setNotices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editingNotice, setEditingNotice] = useState<any>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);

  // Pagination State
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Form State
  const [formData, setFormData] = useState({
    title: '',
    content: '',
    img_url: '',
    type: 'system',
    status: 'active',
    createdAt: ''
  });

  useEffect(() => {
    fetchNotices();
  }, []);

  const fetchNotices = async () => {
    try {
      const res = await fetch('/api/admin/notices');
      const data = await res.json();
      if (Array.isArray(data)) {
        setNotices(data);
      }
    } catch (error) {
      toast.error('获取公告列表失败');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenModal = (notice: any = null) => {
    if (notice) {
      setEditingNotice(notice);
      setFormData({
        title: notice.title,
        content: notice.content,
        img_url: notice.imgUrl || '',
        type: notice.type,
        status: notice.status,
        createdAt: dayjs(notice.createdAt).format('YYYY-MM-DDTHH:mm')
      });
    } else {
      setEditingNotice(null);
      setFormData({
        title: '',
        content: '',
        img_url: '',
        type: 'system',
        status: 'active',
        createdAt: dayjs().format('YYYY-MM-DDTHH:mm')
      });
    }
    setShowModal(true);
  };

  const handleSave = async () => {
    if (!formData.title || !formData.content) {
      toast.error('请填写完整信息');
      return;
    }

    setSaving(true);
    try {
      if (editingNotice) {
        const res = await fetch(`/api/admin/notices/${editingNotice.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(formData)
        });
        if (res.ok) {
            toast.success('更新成功');
            fetchNotices();
            setShowModal(false);
        } else {
            toast.error('更新失败');
        }
      } else {
        const res = await fetch('/api/admin/notices', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(formData)
        });
        if (res.ok) {
            toast.success('发布成功');
            fetchNotices();
            setShowModal(false);
        } else {
            toast.error('发布失败');
        }
      }
    } catch (error) {
      toast.error('操作出错');
    } finally {
      setSaving(false);
    }
  };

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<number | null>(null);

  const confirmDelete = (id: number) => {
    setDeleteTargetId(id);
    setDeleteModalOpen(true);
  };

  const handleDelete = async () => {
    if (deleteTargetId) {
      try {
          const res = await fetch(`/api/admin/notices/${deleteTargetId}`, { method: 'DELETE' });
          if (res.ok) {
              setNotices(prev => prev.filter(n => n.id !== deleteTargetId));
              toast.success('删除成功');
          } else {
              toast.error('删除失败');
          }
      } catch (error) {
          toast.error('操作出错');
      } finally {
        setDeleteModalOpen(false);
        setDeleteTargetId(null);
      }
    }
  };

  const handleToggleStatus = async (id: number, currentStatus: string) => {
      const newStatus = currentStatus === 'active' ? 'inactive' : 'active';
      // Optimistic update
      setNotices(prev => prev.map(n => n.id === id ? { ...n, status: newStatus } : n));
      
      try {
          const res = await fetch(`/api/admin/notices/${id}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ status: newStatus })
          });
          
          if (res.ok) {
              toast.success(newStatus === 'active' ? '已启用' : '已禁用');
          } else {
              // Revert on failure
              setNotices(prev => prev.map(n => n.id === id ? { ...n, status: currentStatus } : n));
              toast.error('更新状态失败');
          }
      } catch (error) {
          setNotices(prev => prev.map(n => n.id === id ? { ...n, status: currentStatus } : n));
          toast.error('操作出错');
      }
  };

  const filteredNotices = notices.filter(n => 
    n.title.toLowerCase().includes(searchTerm.toLowerCase()) || 
    n.content.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Pagination Logic
  const total = filteredNotices.length;
  const totalPages = Math.ceil(total / pageSize);
  const paginatedNotices = filteredNotices.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-gray-900 dark:text-white">公告管理</h1>
        <p className="text-base text-gray-500 dark:text-gray-400 mt-1">发布和管理系统公告通知</p>
      </div>

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row justify-between items-center gap-4">
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Button
            onClick={() => handleOpenModal()}
            className="flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            发布公告
          </Button>
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="搜索公告..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-[#161b22] rounded-xl border border-gray-200 dark:border-gray-800 shadow-sm">
        <div className="overflow-x-auto rounded-t-xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-gray-100 dark:border-gray-800">
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider w-20">
                    <div className="flex items-center gap-1 cursor-pointer hover:text-gray-700 dark:hover:text-gray-300">
                        ID <ArrowUpDown className="w-3 h-3" />
                    </div>
                </th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider w-24">启用</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">标题</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">类型</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">内容摘要</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {paginatedNotices.map((notice) => (
                <tr key={notice.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors group">
                  <td className="px-6 py-4 text-base text-gray-500 dark:text-gray-400 font-mono">
                    <div className="px-2 py-1 bg-gray-100 dark:bg-gray-800 rounded text-sm w-fit">
                        {notice.id}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <Switch
                        checked={notice.status === 'active'}
                        onCheckedChange={() => handleToggleStatus(notice.id, notice.status)}
                    />
                  </td>
                  <td className="px-6 py-4 text-base font-medium text-gray-900 dark:text-white">
                    {notice.title}
                  </td>
                  <td className="px-6 py-4 text-base text-gray-600 dark:text-gray-300">
                     <div className="flex items-center gap-2">
                         {notice.type === 'system' ? (
                             <span className="flex items-center gap-1.5 px-2 py-1 bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400 rounded-md text-sm font-medium">
                                 <Info className="w-3 h-3" /> 系统通知
                             </span>
                         ) : (
                             <span className="flex items-center gap-1.5 px-2 py-1 bg-orange-50 dark:bg-orange-900/20 text-orange-600 dark:text-orange-400 rounded-md text-sm font-medium">
                                 <AlertCircle className="w-3 h-3" /> 弹窗公告
                             </span>
                         )}
                         <span className="text-sm text-gray-400">
                             {dayjs(notice.createdAt).format('YYYY-MM-DD HH:mm')}
                         </span>
                     </div>
                  </td>
                  <td className="px-6 py-4 text-base text-gray-500 dark:text-gray-400 max-w-xs truncate" title={notice.content}>
                    {notice.content}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <ActionButtons
                      onEdit={() => handleOpenModal(notice)}
                      onDelete={() => confirmDelete(notice.id)}
                    />
                  </td>
                </tr>
              ))}
              {filteredNotices.length === 0 && (
                  <tr>
                      <td colSpan={6} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                          暂无公告
                      </td>
                  </tr>
              )}
            </tbody>
          </table>
        </div>
        
        {/* Pagination Footer */}
        <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            onChangePage={setPage}
            onChangePageSize={setPageSize}
            selectedCount={selectedIds.length}
            loading={loading}
        />
      </div>

      {/* Edit/Create Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title={editingNotice ? '编辑公告' : '发布公告'}
        size="5xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowModal(false)}>
              取消
            </Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving ? '保存中...' : '保存'}
            </Button>
          </>
        }
      >
        <div className="space-y-6 flex-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="公告标题"
                value={formData.title}
                onChange={(e) => setFormData({...formData, title: e.target.value})}
                placeholder="请输入公告标题"
              />
              
              <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="公告背景 (本地图片路径)"
                value={formData.img_url}
                onChange={(e) => setFormData({...formData, img_url: e.target.value})}
                placeholder="/assets/... 或 /uploads/..."
                icon={<ImageIcon className="w-4 h-4 text-gray-400" />}
              />

              <div className="col-span-1 md:col-span-2">
                <DateTimePicker
                    label="发布时间"
                    value={formData.createdAt}
                    onChange={(value) => setFormData({...formData, createdAt: value})}
                    description="如果不修改，默认为当前时间。"
                />
              </div>
          </div>

          <div>
            <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">公告内容</label>
            <div className="h-[400px] border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden">
                <MdEditor 
                    value={formData.content} 
                    style={{ height: '100%' }} 
                    renderHTML={text => mdParser.render(text)} 
                    onChange={({text}) => setFormData({...formData, content: text})}
                    config={{
                        view: {
                            menu: true,
                            md: true,
                            html: true
                        },
                        canView: {
                            menu: true,
                            md: true,
                            html: true,
                            fullScreen: true,
                            hideMenu: true,
                        }
                    }}
                />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6">
            <Select labelClassName="text-base" helperTextClassName="text-sm"
              label="公告类型"
              value={formData.type}
              onChange={(value) => setFormData({...formData, type: value})}
              options={[
                { value: 'system', label: '系统通知 (列表显示)' },
                { value: 'popup', label: '弹窗公告 (首页弹出)' }
              ]}
            />
            
            <div>
                <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">是否显示</label>
                <div className="flex items-center justify-between w-full px-4 py-2 bg-gray-50 dark:bg-gray-800/50 border border-gray-200 dark:border-gray-700 rounded-xl h-[46px]">
                    <span className="text-base text-gray-500 dark:text-gray-400">
                        {formData.type === 'popup' && formData.status === 'active' 
                            ? '启用后将自动关闭其他弹窗公告' 
                            : '控制该公告是否在前端可见'}
                    </span>
                    <Switch
                        checked={formData.status === 'active'}
                        onCheckedChange={() => setFormData({...formData, status: formData.status === 'active' ? 'inactive' : 'active'})}
                    />
                </div>
            </div>
          </div>
        </div>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="确认删除"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteModalOpen(false)}>
              取消
            </Button>
            <Button variant="danger" onClick={handleDelete}>
              删除
            </Button>
          </>
        }
      >
        <p className="text-gray-600 dark:text-gray-400">
          您确定要删除这条公告吗？此操作无法撤销。
        </p>
      </Modal>
    </div>
  );
}
