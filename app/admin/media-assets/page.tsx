'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  CircleAlert,
  Film,
  Loader2,
  MonitorPlay,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Subtitles,
  Trash2,
  Upload,
} from 'lucide-react';

import Button from '@/components/ui/Button';
import Input from '@/components/ui/Input';
import Modal from '@/components/ui/Modal';
import Switch from '@/components/ui/Switch';
import ActionButtons from '@/components/ui/ActionButtons';

type OwnerType = 'movie' | 'episode';

type MediaOwner = {
  owner_type: OwnerType;
  owner_id: string;
  title: string;
  subtitle: string;
  asset_count: number;
};

type SubtitleRow = {
  id?: string;
  url: string;
  language: string;
  name: string;
  format: string;
  ord: number;
};

type MediaAssetRow = {
  id: string;
  owner_type: OwnerType;
  owner_id: string;
  name: string;
  display_name: string;
  container: string;
  duration: number;
  file_size: number;
  bit_rate: number;
  width: number;
  height: number;
  resolution: string;
  encoding: string;
  profile: string;
  video_bit_rate: number;
  pix_fmt: string;
  frame_rate: string;
  color_space: string;
  color_transfer: string;
  color_primaries: string;
  bit_depth: number;
  video_range: string;
  audio_tracks: unknown[];
  subtitle_tracks: unknown[];
  play_path: string;
  download_path: string;
  enabled: boolean;
  ord: number;
  subtitles: SubtitleRow[];
};

type AssetForm = Omit<
  MediaAssetRow,
  'id' | 'audio_tracks' | 'subtitle_tracks' | 'subtitles'
> & {
  audio_tracks: string;
  subtitle_tracks: string;
  subtitles: SubtitleRow[];
};

const EMPTY_FORM: AssetForm = {
  owner_type: 'movie',
  owner_id: '',
  name: '',
  display_name: '',
  container: 'mp4',
  duration: 0,
  file_size: 0,
  bit_rate: 0,
  width: 0,
  height: 0,
  resolution: '',
  encoding: 'h264',
  profile: '',
  video_bit_rate: 0,
  pix_fmt: '',
  frame_rate: '',
  color_space: '',
  color_transfer: '',
  color_primaries: '',
  bit_depth: 8,
  video_range: 'SDR',
  play_path: '',
  download_path: '',
  enabled: true,
  ord: 0,
  audio_tracks: '[]',
  subtitle_tracks: '[]',
  subtitles: [],
};

function numberValue(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseTrackArray(value: string, label: string) {
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new Error(`${label}必须是合法的 JSON 数组`);
  }
}

function formatBytes(value: number) {
  if (!value) return '未知';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index > 2 ? 2 : 1)} ${units[index]}`;
}

function formatBitRate(value: number) {
  if (!value) return '未知码率';
  return value >= 1e6 ? `${(value / 1e6).toFixed(1)} Mbps` : `${Math.round(value / 1e3)} Kbps`;
}

function formatDuration(value: number) {
  if (!value) return '未知时长';
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const seconds = Math.floor(value % 60);
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function ownerToForm(owner: MediaOwner): AssetForm {
  const suffix = owner.owner_type === 'movie' ? '1080p WEB-DL.mp4' : '1080p WEB-DL.mp4';
  return {
    ...EMPTY_FORM,
    owner_type: owner.owner_type,
    owner_id: owner.owner_id,
    name: `${owner.title}${owner.subtitle ? ` - ${owner.subtitle}` : ''} - ${suffix}`,
    display_name: '1080p SDR H264',
    resolution: '1080p',
    width: 1920,
    height: 1080,
  };
}

function rowToForm(row: MediaAssetRow): AssetForm {
  return {
    ...row,
    audio_tracks: JSON.stringify(row.audio_tracks ?? [], null, 2),
    subtitle_tracks: JSON.stringify(row.subtitle_tracks ?? [], null, 2),
    subtitles: (row.subtitles ?? []).map((subtitle) => ({ ...subtitle })),
  };
}

export default function MediaAssetsPage() {
  const [query, setQuery] = useState('');
  const [owners, setOwners] = useState<MediaOwner[]>([]);
  const [ownersLoading, setOwnersLoading] = useState(true);
  const [selected, setSelected] = useState<MediaOwner | null>(null);
  const [assets, setAssets] = useState<MediaAssetRow[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<MediaAssetRow | null>(null);
  const [form, setForm] = useState<AssetForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [ingesting, setIngesting] = useState(false);
  const ingestInputRef = useRef<HTMLInputElement>(null);

  const loadOwners = useCallback(async (searchText: string) => {
    setOwnersLoading(true);
    try {
      const response = await axios.get<{ owners: MediaOwner[] }>('/api/admin/media-assets', {
        params: searchText.trim() ? { query: searchText.trim() } : undefined,
      });
      setOwners(response.data.owners ?? []);
    } catch (error) {
      console.error('Failed to load media owners:', error);
      toast.error('读取影片和剧集失败');
      setOwners([]);
    } finally {
      setOwnersLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadOwners(query), 250);
    return () => window.clearTimeout(timer);
  }, [loadOwners, query]);

  const loadAssets = useCallback(async (owner: MediaOwner, silent = false) => {
    if (!silent) setAssetsLoading(true);
    try {
      const response = await axios.get<{ owner_type: OwnerType; owner_id: string; assets: MediaAssetRow[] }>(
        '/api/admin/media-assets',
        { params: { owner_type: owner.owner_type, owner_id: owner.owner_id } }
      );
      setAssets(response.data.assets ?? []);
    } catch (error) {
      console.error('Failed to load media assets:', error);
      toast.error('读取媒体资产失败');
      setAssets([]);
    } finally {
      if (!silent) setAssetsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!selected) return;
    void loadAssets(selected);
  }, [loadAssets, selected]);

  const selectOwner = (owner: MediaOwner) => {
    setSelected(owner);
    setAssets([]);
  };

  const openCreate = () => {
    if (!selected) return;
    setEditing(null);
    setForm(ownerToForm(selected));
    setModalOpen(true);
  };

  const openEdit = (row: MediaAssetRow) => {
    setEditing(row);
    setForm(rowToForm(row));
    setModalOpen(true);
  };

  const updateForm = <K extends keyof AssetForm>(key: K, value: AssetForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const handleSave = async () => {
    if (!form.play_path.trim() || !form.name.trim() || !form.display_name.trim()) {
      toast.error('请填写文件名、版本名称和播放地址');
      return;
    }
    let audioTracks: unknown[];
    let subtitleTracks: unknown[];
    try {
      audioTracks = parseTrackArray(form.audio_tracks, '音轨');
      subtitleTracks = parseTrackArray(form.subtitle_tracks, '内嵌字幕');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '技术元数据格式错误');
      return;
    }

    const payload = {
      ...form,
      audio_tracks: audioTracks,
      subtitle_tracks: subtitleTracks,
      subtitles: form.subtitles
        .filter((subtitle) => subtitle.url.trim() && subtitle.name.trim() && subtitle.language.trim())
        .map((subtitle, index) => ({ ...subtitle, ord: index })),
    };

    setSaving(true);
    try {
      if (editing) await axios.put(`/api/admin/media-assets?id=${encodeURIComponent(editing.id)}`, payload);
      else await axios.post('/api/admin/media-assets', payload);
      toast.success(editing ? '媒体版本已更新' : '媒体版本已创建');
      setModalOpen(false);
      if (selected) {
        await loadAssets(selected, true);
        await loadOwners(query);
      }
    } catch (error) {
      const message = axios.isAxiosError(error)
        ? error.response?.data?.error || '保存媒体资产失败'
        : '保存媒体资产失败';
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (row: MediaAssetRow) => {
    if (!window.confirm(`确认删除“${row.display_name || row.name}”？此操作不可恢复。`)) return;
    setDeletingId(row.id);
    try {
      await axios.delete(`/api/admin/media-assets?id=${encodeURIComponent(row.id)}`);
      setAssets((current) => current.filter((asset) => asset.id !== row.id));
      toast.success('媒体版本已删除');
      if (selected) await loadOwners(query);
    } catch (error) {
      const message = axios.isAxiosError(error)
        ? error.response?.data?.error || '删除媒体资产失败'
        : '删除媒体资产失败';
      toast.error(message);
    } finally {
      setDeletingId(null);
    }
  };

  const handleIngestFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const sourceKey = window.prompt('请输入媒体库来源标识（例如 emby-main）', 'local-library')?.trim();
    if (!sourceKey) return;
    let payload: unknown;
    try {
      payload = JSON.parse(await file.text());
    } catch {
      toast.error('媒体库文件不是合法 JSON');
      return;
    }
    setIngesting(true);
    try {
      const response = await axios.post('/api/admin/media-ingest', {
        provider: 'snapshot',
        source_key: sourceKey,
        payload,
        reconcile_assets: true,
      });
      const result = response.data?.result;
      toast.success(`同步完成：${result?.items ?? 0} 个内容，${result?.assets ?? 0} 个播放版本`);
      await loadOwners(query);
      if (selected) await loadAssets(selected, true);
    } catch (error) {
      const message = axios.isAxiosError(error) ? error.response?.data?.error || '媒体库同步失败' : '媒体库同步失败';
      toast.error(message);
    } finally {
      setIngesting(false);
    }
  };

  const addSubtitle = () => {
    updateForm('subtitles', [
      ...form.subtitles,
      { url: '', language: 'zh', name: '简体中文', format: 'vtt', ord: form.subtitles.length },
    ]);
  };

  const updateSubtitle = (index: number, patch: Partial<SubtitleRow>) => {
    updateForm(
      'subtitles',
      form.subtitles.map((subtitle, current) => (current === index ? { ...subtitle, ...patch } : subtitle))
    );
  };

  const removeSubtitle = (index: number) => {
    updateForm(
      'subtitles',
      form.subtitles.filter((_, current) => current !== index).map((subtitle, ord) => ({ ...subtitle, ord }))
    );
  };

  const selectedTitle = useMemo(() => {
    if (!selected) return '请选择电影或剧集';
    return selected.owner_type === 'movie'
      ? selected.title
      : `${selected.title} · ${selected.subtitle}`;
  }, [selected]);

  return (
    <div className="space-y-5 pb-10">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">媒体资产</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400">管理影片与剧集的播放版本、技术参数和外挂字幕</p>
      </div>
      <div className="flex flex-col gap-4 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-gray-800 dark:bg-[#161b22] lg:flex-row lg:items-center lg:justify-between">
        <div className="relative w-full lg:max-w-md">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索电影或剧集名称"
            className="[&_.ui-input-control]:pl-10"
            aria-label="搜索电影或剧集"
          />
        </div>
        <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
          <MonitorPlay className="h-4 w-4 text-orange-500" />
          配置播放版本、技术参数和外挂字幕
          <input ref={ingestInputRef} type="file" accept="application/json,.json" className="hidden" onChange={(event) => void handleIngestFile(event)} />
          <Button variant="ghost" size="sm" onClick={() => ingestInputRef.current?.click()} disabled={ingesting} leftIcon={ingesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}>
            {ingesting ? '同步中' : '导入媒体库 JSON'}
          </Button>
          <Button variant="ghost" size="icon" onClick={() => void loadOwners(query)} title="刷新内容列表">
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(280px,380px)_1fr]">
        <section className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3.5 dark:border-gray-800">
            <div>
              <h2 className="font-semibold text-gray-900 dark:text-white">影片与剧集</h2>
              <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">最多显示 30 条结果</p>
            </div>
            <span className="rounded-full bg-orange-50 px-2.5 py-1 text-xs font-semibold text-orange-600 dark:bg-orange-400/10 dark:text-orange-300">
              {owners.length}
            </span>
          </div>
          <div className="max-h-[68vh] overflow-y-auto p-2">
            {ownersLoading ? (
              <div className="flex items-center justify-center gap-2 py-14 text-sm text-gray-500">
                <Loader2 className="h-4 w-4 animate-spin" /> 正在读取内容
              </div>
            ) : owners.length === 0 ? (
              <div className="px-5 py-14 text-center text-sm text-gray-500 dark:text-gray-400">
                <CircleAlert className="mx-auto mb-2 h-5 w-5" /> 没有匹配的影片或剧集
              </div>
            ) : (
              owners.map((owner) => {
                const active = selected?.owner_type === owner.owner_type && selected.owner_id === owner.owner_id;
                return (
                  <button
                    key={`${owner.owner_type}-${owner.owner_id}`}
                    type="button"
                    onClick={() => selectOwner(owner)}
                    className={`mb-1 flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors ${
                      active
                        ? 'bg-orange-50 text-orange-700 dark:bg-orange-400/10 dark:text-orange-200'
                        : 'text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <span className={`mt-0.5 rounded-lg p-2 ${active ? 'bg-orange-100 dark:bg-orange-400/15' : 'bg-gray-100 dark:bg-white/[0.06]'}`}>
                      {owner.owner_type === 'movie' ? <Film className="h-4 w-4" /> : <MonitorPlay className="h-4 w-4" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{owner.title}</span>
                      <span className="mt-0.5 block truncate text-xs text-gray-500 dark:text-gray-400">{owner.subtitle}</span>
                    </span>
                    <span className="shrink-0 rounded-full border border-gray-200 px-2 py-0.5 text-[11px] text-gray-500 dark:border-white/10 dark:text-gray-400">
                      {owner.asset_count}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <section className="min-w-0 overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-800 dark:bg-[#161b22]">
          <div className="flex flex-col gap-3 border-b border-gray-100 px-4 py-3.5 dark:border-gray-800 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="truncate font-semibold text-gray-900 dark:text-white">{selectedTitle}</h2>
              <p className="mt-0.5 truncate text-xs text-gray-500 dark:text-gray-400">
                {selected?.owner_id || '选择左侧内容后管理播放版本'}
              </p>
            </div>
            <Button size="sm" onClick={openCreate} disabled={!selected} leftIcon={<Plus className="h-4 w-4" />}>
              新增版本
            </Button>
          </div>

          {!selected ? (
            <div className="px-6 py-20 text-center text-sm text-gray-500 dark:text-gray-400">
              <MonitorPlay className="mx-auto mb-3 h-7 w-7 text-gray-400" />
              从左侧选择一部电影或一集剧集
            </div>
          ) : assetsLoading ? (
            <div className="flex items-center justify-center gap-2 px-6 py-20 text-sm text-gray-500">
              <Loader2 className="h-4 w-4 animate-spin" /> 正在读取播放版本
            </div>
          ) : assets.length === 0 ? (
            <div className="px-6 py-20 text-center text-sm text-gray-500 dark:text-gray-400">
              <CircleAlert className="mx-auto mb-3 h-7 w-7 text-gray-400" />
              尚未配置真实播放版本，当前会使用演示片回退
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {assets.map((asset) => (
                <article key={asset.id} className="p-4 transition-colors hover:bg-gray-50/70 dark:hover:bg-white/[0.025]">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate font-semibold text-gray-900 dark:text-white">{asset.display_name || asset.name}</h3>
                        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          asset.enabled
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-400/10 dark:text-emerald-300'
                            : 'bg-gray-100 text-gray-500 dark:bg-white/[0.06] dark:text-gray-400'
                        }`}>
                          {asset.enabled ? '已启用' : '已停用'}
                        </span>
                        <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] text-blue-700 dark:bg-blue-400/10 dark:text-blue-300">
                          排序 {asset.ord}
                        </span>
                      </div>
                      <p className="mt-1 break-all font-mono text-xs text-gray-500 dark:text-gray-400">{asset.play_path}</p>
                    </div>
                    {deletingId === asset.id ? (
                      <div className="flex h-9 w-[104px] items-center justify-center text-gray-400">
                        <Loader2 className="h-4 w-4 animate-spin" />
                      </div>
                    ) : (
                      <ActionButtons onEdit={() => openEdit(asset)} onDelete={() => void handleDelete(asset)} />
                    )}
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-6">
                    {[
                      ['分辨率', asset.resolution || '未知'],
                      ['动态范围', asset.video_range || '未知'],
                      ['编码', asset.encoding || '未知'],
                      ['总码率', formatBitRate(asset.bit_rate)],
                      ['文件', formatBytes(asset.file_size)],
                      ['时长', formatDuration(asset.duration)],
                      ['容器', asset.container || '未知'],
                      ['画面', asset.width && asset.height ? `${asset.width}×${asset.height}` : '未知'],
                      ['音轨', String(asset.audio_tracks?.length ?? 0)],
                      ['外挂字幕', String(asset.subtitles?.length ?? 0)],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-lg bg-gray-50 px-2.5 py-2 dark:bg-white/[0.035]">
                        <div className="text-[10px] uppercase tracking-wide text-gray-400">{label}</div>
                        <div className="mt-0.5 truncate font-medium text-gray-700 dark:text-gray-200" title={value}>{value}</div>
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
                    {asset.video_bit_rate ? <span>视频 {formatBitRate(asset.video_bit_rate)}</span> : null}
                    {asset.profile ? <span>Profile {asset.profile}</span> : null}
                    {asset.frame_rate ? <span>帧率 {asset.frame_rate}</span> : null}
                    {asset.bit_depth ? <span>{asset.bit_depth}-bit</span> : null}
                    {asset.subtitles?.length ? <span>字幕 {asset.subtitles.map((item) => item.language.toUpperCase()).join(' / ')}</span> : null}
                    {!asset.enabled ? <span className="text-amber-600 dark:text-amber-300">停用版本不会提供给播放器</span> : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>

      <Modal
        isOpen={modalOpen}
        onClose={() => !saving && setModalOpen(false)}
        title={editing ? '编辑媒体版本' : '新增媒体版本'}
        size="4xl"
        footer={(
          <div className="flex items-center justify-between gap-3">
            <Button variant="outline" size="sm" onClick={() => setModalOpen(false)} disabled={saving}>取消</Button>
            <Button size="sm" onClick={() => void handleSave()} isLoading={saving} leftIcon={<Save className="h-4 w-4" />}>
              保存版本
            </Button>
          </div>
        )}
      >
        <div className="space-y-6">
          <div className="rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-sm text-blue-800 dark:border-blue-900/40 dark:bg-blue-900/15 dark:text-blue-200">
            保存后，只要版本处于启用状态，前台播放器就会优先读取此版本、其字幕和播放地址；回退演示片只在没有任何启用版本时出现。
          </div>

          <section>
            <h3 className="mb-3 text-sm font-semibold text-gray-900 dark:text-white">基础信息</h3>
            <div className="grid gap-4 md:grid-cols-2">
              <Input label="文件名" value={form.name} onChange={(event) => updateForm('name', event.target.value)} />
              <Input label="版本名称" value={form.display_name} onChange={(event) => updateForm('display_name', event.target.value)} placeholder="例如 1080p SDR H264" />
              <Input label="播放地址" value={form.play_path} onChange={(event) => updateForm('play_path', event.target.value)} placeholder="/media/video.m3u8 或 https://..." />
              <Input label="下载地址（可选）" value={form.download_path} onChange={(event) => updateForm('download_path', event.target.value)} />
              <Input label="容器格式" value={form.container} onChange={(event) => updateForm('container', event.target.value)} placeholder="mp4 / mkv / hls" />
              <Input label="排序" type="number" value={form.ord} onChange={(event) => updateForm('ord', numberValue(event.target.value))} />
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-3 rounded-xl border border-gray-200 px-3 py-2 dark:border-white/10">
                <Switch checked={form.enabled} onChange={(checked) => updateForm('enabled', checked)} />
                <span className="text-sm text-gray-700 dark:text-gray-200">启用此版本</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!form.play_path.trim()}
                onClick={() => window.open(form.play_path, '_blank', 'noopener,noreferrer')}
                leftIcon={<Play className="h-4 w-4" />}
              >
                测试播放地址
              </Button>
            </div>
          </section>

          <section className="border-t border-gray-100 pt-5 dark:border-gray-800">
            <h3 className="mb-3 text-sm font-semibold text-gray-900 dark:text-white">画面与文件参数</h3>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Input label="分辨率标签" value={form.resolution} onChange={(event) => updateForm('resolution', event.target.value)} placeholder="1080p" />
              <Input label="动态范围" value={form.video_range} onChange={(event) => updateForm('video_range', event.target.value)} placeholder="SDR / HDR10 / Dolby Vision" />
              <Input label="视频编码" value={form.encoding} onChange={(event) => updateForm('encoding', event.target.value)} placeholder="h264 / hevc / av1" />
              <Input label="编码档位" value={form.profile} onChange={(event) => updateForm('profile', event.target.value)} placeholder="High / Main 10" />
              <Input label="宽度" type="number" value={form.width} onChange={(event) => updateForm('width', numberValue(event.target.value))} />
              <Input label="高度" type="number" value={form.height} onChange={(event) => updateForm('height', numberValue(event.target.value))} />
              <Input label="时长（秒）" type="number" value={form.duration} onChange={(event) => updateForm('duration', numberValue(event.target.value))} />
              <Input label="文件大小（字节）" type="number" value={form.file_size} onChange={(event) => updateForm('file_size', numberValue(event.target.value))} />
              <Input label="总码率（bps）" type="number" value={form.bit_rate} onChange={(event) => updateForm('bit_rate', numberValue(event.target.value))} />
              <Input label="视频码率（bps）" type="number" value={form.video_bit_rate} onChange={(event) => updateForm('video_bit_rate', numberValue(event.target.value))} />
              <Input label="帧率" value={form.frame_rate} onChange={(event) => updateForm('frame_rate', event.target.value)} placeholder="23.976 / 25 / 60" />
              <Input label="位深" type="number" value={form.bit_depth} onChange={(event) => updateForm('bit_depth', numberValue(event.target.value))} />
              <Input label="像素格式" value={form.pix_fmt} onChange={(event) => updateForm('pix_fmt', event.target.value)} placeholder="yuv420p" />
              <Input label="色彩空间" value={form.color_space} onChange={(event) => updateForm('color_space', event.target.value)} placeholder="bt709" />
              <Input label="色彩传递" value={form.color_transfer} onChange={(event) => updateForm('color_transfer', event.target.value)} />
              <Input label="色彩原色" value={form.color_primaries} onChange={(event) => updateForm('color_primaries', event.target.value)} />
            </div>
          </section>

          <section className="border-t border-gray-100 pt-5 dark:border-gray-800">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">外挂字幕</h3>
                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">字幕地址支持站内路径或 http(s) 地址</p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={addSubtitle} leftIcon={<Plus className="h-4 w-4" />}>添加字幕</Button>
            </div>
            {form.subtitles.length === 0 ? (
              <div className="rounded-xl border border-dashed border-gray-200 py-8 text-center text-sm text-gray-500 dark:border-white/10 dark:text-gray-400">
                <Subtitles className="mx-auto mb-2 h-5 w-5" /> 暂未配置外挂字幕
              </div>
            ) : (
              <div className="space-y-3">
                {form.subtitles.map((subtitle, index) => (
                  <div key={subtitle.id || index} className="grid gap-3 rounded-xl border border-gray-100 p-3 dark:border-white/8 md:grid-cols-[1.5fr_.5fr_1fr_.5fr_auto] md:items-end">
                    <Input label="字幕地址" value={subtitle.url} onChange={(event) => updateSubtitle(index, { url: event.target.value })} />
                    <Input label="语言" value={subtitle.language} onChange={(event) => updateSubtitle(index, { language: event.target.value })} placeholder="zh" />
                    <Input label="显示名称" value={subtitle.name} onChange={(event) => updateSubtitle(index, { name: event.target.value })} />
                    <Input label="格式" value={subtitle.format} onChange={(event) => updateSubtitle(index, { format: event.target.value })} placeholder="vtt / ass" />
                    <Button type="button" variant="ghost" size="icon" onClick={() => removeSubtitle(index)} title="移除此字幕" className="text-red-500">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <details className="border-t border-gray-100 pt-5 dark:border-gray-800">
            <summary className="cursor-pointer text-sm font-semibold text-gray-900 dark:text-white">高级：音轨与内嵌字幕元数据</summary>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                音轨 JSON 数组
                <textarea
                  value={form.audio_tracks}
                  onChange={(event) => updateForm('audio_tracks', event.target.value)}
                  spellCheck={false}
                  className="mt-1.5 min-h-32 w-full rounded-xl border border-gray-200 bg-gray-50 p-3 font-mono text-xs text-gray-800 outline-none transition focus:border-orange-400 focus:ring-2 focus:ring-orange-400/20 dark:border-white/10 dark:bg-white/[0.045] dark:text-gray-200"
                />
              </label>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                内嵌字幕 JSON 数组
                <textarea
                  value={form.subtitle_tracks}
                  onChange={(event) => updateForm('subtitle_tracks', event.target.value)}
                  spellCheck={false}
                  className="mt-1.5 min-h-32 w-full rounded-xl border border-gray-200 bg-gray-50 p-3 font-mono text-xs text-gray-800 outline-none transition focus:border-orange-400 focus:ring-2 focus:ring-orange-400/20 dark:border-white/10 dark:bg-white/[0.045] dark:text-gray-200"
                />
              </label>
            </div>
          </details>
        </div>
      </Modal>
    </div>
  );
}
