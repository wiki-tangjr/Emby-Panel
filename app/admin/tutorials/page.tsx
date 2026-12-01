'use client';

import { useState, useEffect } from 'react';
import {
  Plus,
  Search,
  Trash2,
  Eye,
  ArrowUpDown,
  Settings,
} from 'lucide-react';
import { toast } from 'react-hot-toast';
import axios from 'axios';
import dayjs from 'dayjs';
import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import DateTimePicker from '@/components/ui/DateTimePicker';
import Select from '@/components/ui/Select';
import Switch from '@/components/ui/Switch';
import Modal from '@/components/ui/Modal';
import ActionButtons from '@/components/ui/ActionButtons';
import Pagination from '@/components/ui/Pagination';
import { TUTORIAL_ICONS, resolveTutorialIcon } from '@/lib/tutorial-icons';

// 图标映射来自 lib/tutorial-icons.ts，与会员侧渲染共用同一份：后台能选什么，
// 前台就渲染什么。两份各自维护迟早漂移，而漂移的方向恰好是"看起来正常"。
const ICON_MAP = TUTORIAL_ICONS;

/** `/api/admin/docs` 原样下发的 `Document` 行（只声明本页用到的字段）。 */
type AdminDoc = {
  id: number;
  title: string;
  category: string;
  content: string;
  icon?: string | null;
  views: number;
  baseViews: number;
  sortOrder: number;
  isVisible: boolean;
  createdAt: string;
  updatedAt: string;
};

/** 表格与编辑弹窗实际消费的行：接口字段已拍平成 `status`、阅读量已合并。 */
type TutorialRow = {
  id: number;
  title: string;
  category: string;
  content: string;
  icon: string;
  views: number;
  baseViews: number;
  realViews: number;
  sortOrder: number;
  createdAt: string;
  updated: string;
  status: 'active' | 'inactive';
};

export default function TutorialsPage() {
  const [tutorials, setTutorials] = useState<TutorialRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Categories State
  const [categories, setCategories] = useState<string[]>([]);
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [categoryInput, setCategoryInput] = useState('');

  // Pagination State
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<number | null>(null);

  // Edit/Create Modal State
  const [showModal, setShowModal] = useState(false);
  const [editingTutorial, setEditingTutorial] = useState<TutorialRow | null>(null);
  const [formData, setFormData] = useState({
    title: '',
    category: '',
    content: '',
    icon: 'BookOpen',
    baseViews: 0,
    sortOrder: 0,
    createdAt: dayjs().format('YYYY-MM-DDTHH:mm'),
    status: 'active'
  });

  const fetchCategories = async () => {
    try {
      const res = await axios.get('/api/admin/doc-categories');
      setCategories(res.data || []);
    } catch (err) {
      console.error('Failed to load categories', err);
    }
  };

  const fetchTutorials = async () => {
      setLoading(true);
      try {
          const res = await axios.get('/api/admin/docs');
          const formatted: TutorialRow[] = res.data.map((doc: AdminDoc) => ({
              id: doc.id,
              title: doc.title,
              category: doc.category,
              content: doc.content,
              icon: doc.icon || 'BookOpen',
              views: (doc.baseViews || 0) + (doc.views || 0),
              baseViews: doc.baseViews || 0,
              realViews: doc.views || 0,
              // 编辑弹窗只认这份 formatted 对象，而 handleSave 每次都会发送
              // sortOrder。这里若不带它，"编辑并保存"就会把原值写成 0 —— 一篇
              // 排在后面的教程会悄悄跳到列表最前面。
              sortOrder: doc.sortOrder ?? 0,
              createdAt: doc.createdAt,
              updated: new Date(doc.updatedAt).toLocaleDateString(),
              status: doc.isVisible ? 'active' : 'inactive'
          }));
          setTutorials(formatted);
      } catch (err) {
          toast.error('获取教程列表失败');
          console.error(err);
      } finally {
          setLoading(false);
      }
  };

  useEffect(() => {
      fetchCategories();
      fetchTutorials();
  }, []);

  const handleOpenCategoryModal = () => {
    // Clear input when opening
    setCategoryInput('');
    setCategoryModalOpen(true);
  };

  const handleAddCategory = async () => {
    if (!categoryInput.trim()) return;

    const newCategories = [...categories, categoryInput.trim()];
    // Remove duplicates
    const uniqueCategories = Array.from(new Set(newCategories));
    
    try {
      await axios.post('/api/admin/doc-categories', uniqueCategories);
      setCategories(uniqueCategories);
      setCategoryInput(''); // Clear input after adding
      toast.success('分类已添加');
    } catch (err) {
      toast.error('添加分类失败');
    }
  };

  const handleRemoveCategory = async (categoryToRemove: string) => {
    const newCategories = categories.filter(c => c !== categoryToRemove);
    
    try {
      await axios.post('/api/admin/doc-categories', newCategories);
      setCategories(newCategories);
      toast.success('分类已删除');
    } catch (err) {
      toast.error('删除分类失败');
    }
  };

  const handleOpenModal = (tutorial: TutorialRow | null = null) => {
    if (tutorial) {
      setEditingTutorial(tutorial);
      setFormData({
        title: tutorial.title,
        category: tutorial.category,
        content: tutorial.content || '',
        icon: tutorial.icon || 'BookOpen',
        baseViews: tutorial.baseViews || 0,
        sortOrder: tutorial.sortOrder ?? 0,
        // 必须用**本地**的 `YYYY-MM-DDTHH:mm`，不能 `toISOString().split('T')[0]`：
        // 后者先把时刻转成 UTC 再砍掉时分，于是（a）东八区凌晨 8 点前创建的教程
        // 会显示成前一天，（b）保存时 `new Date('2026-03-06')` 按 UTC 解析、
        // 而 DateTimePicker 自己吐的 `'2026-03-06T23:44'` 按本地解析 —— 同一个
        // 表单里两种时区语义，"打开编辑再保存"就会把 createdAt 挪走十几个小时。
        // 公告页 (`app/admin/notices/page.tsx`) 一直是这个格式，这里对齐它。
        createdAt: dayjs(tutorial.createdAt).format('YYYY-MM-DDTHH:mm'),
        status: tutorial.status
      });
    } else {
      setEditingTutorial(null);
      setFormData({
        title: '',
        category: categories[0] || '',
        content: '',
        icon: 'BookOpen',
        baseViews: 0,
        sortOrder: 0,
        createdAt: dayjs().format('YYYY-MM-DDTHH:mm'),
        status: 'active'
      });
    }
    setShowModal(true);
  };

  const handleSave = async () => {
    if (!formData.title || !formData.category) {
      toast.error('请填写完整信息');
      return;
    }

    try {
        // DateTimePicker 有个「清除」按钮，点了会回 `''`。`new Date('')` 不是
        // 无效值而是**抛 RangeError**，于是整次保存崩掉，运营者只看到一句
        // 「保存失败」——填得好好的表单，因为一个日期被清空就再也存不进去。
        // 日期无效就不发这个字段：新建时服务端落 `undefined` → 走 schema 的
        // `@default(now())`；编辑时 Prisma 忽略 undefined → 保留原值。两种结局
        // 都比"崩掉"和"悄悄改成 1970"诚实。
        const parsedCreatedAt = dayjs(formData.createdAt);
        const createdAt = parsedCreatedAt.isValid() ? parsedCreatedAt.toISOString() : undefined;

        const payload = {
            title: formData.title,
            category: formData.category,
            content: formData.content,
            icon: formData.icon,
            baseViews: Number(formData.baseViews),
            sortOrder: Number(formData.sortOrder) || 0,
            ...(createdAt ? { createdAt } : {}),
            isVisible: formData.status === 'active'
        };

        if (editingTutorial) {
            await axios.put('/api/admin/docs', { ...payload, id: editingTutorial.id });
            toast.success('更新成功');
        } else {
            await axios.post('/api/admin/docs', payload);
            toast.success('发布成功');
        }
        setShowModal(false);
        fetchTutorials();
    } catch (err) {
        toast.error('保存失败');
        console.error(err);
    }
  };

  const filteredTutorials = tutorials.filter(t => 
    t.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
    t.category.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Pagination Logic
  const total = filteredTutorials.length;
  const totalPages = Math.ceil(total / pageSize);
  const paginatedTutorials = filteredTutorials.slice((page - 1) * pageSize, page * pageSize);

  const handleToggleStatus = async (id: number) => {
      const tutorial = tutorials.find(t => t.id === id);
      if (!tutorial) return;

      const newStatus = tutorial.status === 'active' ? 'inactive' : 'active';
      const isVisible = newStatus === 'active';

      // Optimistic update
      setTutorials(prev => prev.map(t => t.id === id ? { ...t, status: newStatus } : t));

      try {
          await axios.put('/api/admin/docs', { id, isVisible });
          toast.success(isVisible ? '已启用' : '已禁用');
      } catch (err) {
          toast.error('状态更新失败');
          // Revert
          setTutorials(prev => prev.map(t => t.id === id ? { ...t, status: tutorial.status } : t));
      }
  };

  const confirmDelete = (id: number) => {
    setDeleteTargetId(id);
    setDeleteModalOpen(true);
  };

  const handleDelete = async () => {
    if (deleteTargetId) {
      try {
          await axios.delete(`/api/admin/docs?id=${deleteTargetId}`);
          toast.success('删除成功');
          setDeleteModalOpen(false);
          setDeleteTargetId(null);
          fetchTutorials();
      } catch (err) {
          toast.error('删除失败');
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-gray-900 dark:text-white">教程管理</h1>
        <p className="text-base text-gray-500 dark:text-gray-400 mt-1">管理用户帮助文档与教程。</p>
      </div>

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row justify-between items-center gap-4">
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Button 
            onClick={() => handleOpenModal()}
            className="flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            新建教程
          </Button>
          <Button 
            variant="secondary"
            onClick={handleOpenCategoryModal}
            className="flex items-center gap-2"
          >
            <Settings className="w-4 h-4" />
            分类管理
          </Button>
          <div className="relative flex-1 md:w-64">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              placeholder="搜索教程..."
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
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">分类</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">阅读量</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">更新时间</th>
                <th className="px-6 py-4 text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
              {loading ? (
                  <tr>
                      <td colSpan={7} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                          加载中...
                      </td>
                  </tr>
              ) : paginatedTutorials.map((t) => {
                const Icon = resolveTutorialIcon(t.icon);
                return (
                <tr key={t.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors group">
                  <td className="px-6 py-4 text-base text-gray-500 dark:text-gray-400 font-mono">
                    <div className="px-2 py-1 bg-gray-100 dark:bg-gray-800 rounded text-sm w-fit">
                        {t.id}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <Switch
                        checked={t.status === 'active'}
                        onCheckedChange={() => handleToggleStatus(t.id)}
                    />
                  </td>
                  <td className="px-6 py-4 font-medium text-gray-900 dark:text-white">
                    <div className="flex items-center gap-2">
                        <Icon size={16} className="text-gray-400" />
                        {t.title}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-gray-600 dark:text-gray-400">
                     <span className="px-2.5 py-1 bg-gray-100 dark:bg-gray-800 rounded-md text-sm font-medium border border-gray-200 dark:border-gray-700">
                        {t.category}
                     </span>
                  </td>
                  <td className="px-6 py-4 text-gray-600 dark:text-gray-400">
                     <div className="flex items-center gap-1.5 text-sm">
                        <Eye size={14} className="text-gray-400" /> {t.views}
                     </div>
                  </td>
                  <td className="px-6 py-4 text-gray-500 text-sm font-mono">
                    {t.updated}
                  </td>
                  <td className="px-6 py-4 text-right">
                    <ActionButtons
                      onEdit={() => handleOpenModal(t)}
                      onDelete={() => confirmDelete(t.id)}
                    />
                  </td>
                </tr>
              )})}
              {!loading && filteredTutorials.length === 0 && (
                  <tr>
                      <td colSpan={7} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                          暂无教程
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

      {/* Category Management Modal */}
      <Modal
        isOpen={categoryModalOpen}
        onClose={() => setCategoryModalOpen(false)}
        title="分类管理"
        footer={
          <Button onClick={() => setCategoryModalOpen(false)}>
            完成
          </Button>
        }
      >
        <div className="space-y-4">
          <p className="text-base text-gray-500 dark:text-gray-400">
            添加新的教程分类，或删除现有分类。
          </p>
          
          <div className="flex gap-2">
            <input
                type="text"
                value={categoryInput}
                onChange={(e) => setCategoryInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddCategory()}
                className="flex-1 px-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all"
                placeholder="输入新分类名称..."
            />
            <Button onClick={handleAddCategory} disabled={!categoryInput.trim()}>
                添加
            </Button>
          </div>

          <div className="mt-4 max-h-[300px] overflow-y-auto space-y-2">
            {categories.length === 0 ? (
                <div className="text-center py-8 text-gray-400 text-base border-2 border-dashed border-gray-100 dark:border-gray-800 rounded-xl">
                    暂无分类
                </div>
            ) : (
                categories.map((category, index) => (
                    <div 
                        key={index} 
                        className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800/50 rounded-lg border border-gray-100 dark:border-gray-800 group"
                    >
                        <span className="text-base font-medium text-gray-700 dark:text-gray-300">
                            {category}
                        </span>
                        <button 
                            onClick={() => handleRemoveCategory(category)}
                            className="text-gray-400 hover:text-red-500 p-1 rounded-md hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                            title="删除分类"
                        >
                            <Trash2 size={16} />
                        </button>
                    </div>
                ))
            )}
          </div>
        </div>
      </Modal>

      {/* Edit/Create Modal */}
      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title={editingTutorial ? '编辑教程' : '新建教程'}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setShowModal(false)}>
              取消
            </Button>
            <Button onClick={handleSave}>
              保存
            </Button>
          </>
        }
      >
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="教程标题"
                value={formData.title}
                onChange={(e) => setFormData({...formData, title: e.target.value})}
                placeholder="请输入教程标题"
            />
            
            <Select labelClassName="text-base" helperTextClassName="text-sm"
                label="分类"
                value={formData.category}
                onChange={(value) => setFormData({...formData, category: String(value)})}
                options={categories.map(c => ({ label: c, value: c }))}
                placeholder="选择分类"
            />

            <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="起始阅读数"
                type="number"
                value={formData.baseViews}
                onChange={(e) => setFormData({...formData, baseViews: Number(e.target.value)})}
                placeholder="0"
            />

            <Input labelClassName="text-base" helperTextClassName="text-sm"
                label="排序权重"
                type="number"
                value={formData.sortOrder}
                onChange={(e) => setFormData({...formData, sortOrder: Number(e.target.value)})}
                placeholder="0"
                helperText="数字越小越靠前，会员侧教程列表按它升序排列"
            />

            <DateTimePicker
                label="创建时间"
                value={formData.createdAt}
                onChange={(value) => setFormData({...formData, createdAt: value})}
            />
          </div>

          <div>
            <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-3">
              选择图标
            </label>
            <div className="grid grid-cols-6 sm:grid-cols-9 gap-3">
              {Object.keys(ICON_MAP).map((iconName) => {
                const Icon = ICON_MAP[iconName];
                const isSelected = formData.icon === iconName;
                return (
                  <button
                    type="button"
                    key={iconName}
                    onClick={() => setFormData({...formData, icon: iconName})}
                    aria-label={`选择图标 ${iconName}`}
                    aria-pressed={isSelected}
                    className={`
                      aspect-square rounded-lg flex items-center justify-center cursor-pointer transition-all
                      ${isSelected 
                        ? 'bg-blue-500 text-white shadow-md ring-2 ring-blue-500 ring-offset-2 dark:ring-offset-gray-900' 
                        : 'bg-gray-50 dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
                      }
                    `}
                    title={iconName}
                  >
                    <Icon size={20} />
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-base font-medium text-gray-700 dark:text-gray-300 mb-2">
              教程内容
            </label>
            <textarea
              value={formData.content}
              onChange={(e) => setFormData({...formData, content: e.target.value})}
              className="w-full h-40 px-4 py-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all resize-none"
              placeholder="请输入教程内容 (支持 Markdown)..."
            />
          </div>

          <Select labelClassName="text-base" helperTextClassName="text-sm"
            label="状态"
            value={formData.status}
            onChange={(value) => setFormData({...formData, status: String(value)})}
            options={[
              { value: 'active', label: '启用' },
              { value: 'inactive', label: '禁用' }
            ]}
          />
        </div>
      </Modal>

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
          您确定要删除这篇教程吗？此操作无法撤销。
        </p>
      </Modal>
    </div>
  );
}
