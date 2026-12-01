/**
 * 教程图标的**唯一**映射表。
 *
 * 后台「教程管理」给运营者 18 个图标可选（存进 `Document.icon`），公开接口也把它
 * 原样下发，但会员侧的教程卡片原先硬编码 `<BookOpen />` —— 运营者选了 Monitor /
 * Smartphone，会员永远看到同一本书，那个选择器于是是个彻底的死开关。
 *
 * 修法不是在前台再抄一份 map（两份迟早漂移，漂移的方向恰好是"看起来正常"），
 * 而是后台选择器与前台渲染共用这里这一份。`resolveTutorialIcon` 对未知/空值
 * 回落 `BookOpen`，于是历史行（`icon` 为 null 或拼错的）不会渲染成空白方块。
 */
import {
  BookOpen, Cast, Cpu, Download, FileText, Globe, HelpCircle, Info, Monitor,
  PlayCircle, Settings, Shield, Smartphone, Tablet, Terminal, Tv, Wifi, Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/** 后台选择器直接遍历它的 key，所以顺序就是运营者看到的顺序。 */
export const TUTORIAL_ICONS: Record<string, LucideIcon> = {
  BookOpen, FileText, Monitor, Smartphone, Tablet, Tv, Cast, PlayCircle,
  HelpCircle, Info, Settings, Zap, Shield, Globe, Wifi, Download, Terminal, Cpu,
};

export const DEFAULT_TUTORIAL_ICON = BookOpen;

export function resolveTutorialIcon(name: unknown): LucideIcon {
  if (typeof name !== 'string') return DEFAULT_TUTORIAL_ICON;
  return TUTORIAL_ICONS[name] ?? DEFAULT_TUTORIAL_ICON;
}
