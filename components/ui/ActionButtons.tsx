'use client';

import React from 'react';
import { Edit, Trash2 } from 'lucide-react';
import Button from '@/components/ui/Button';

interface ActionButtonsProps {
  onEdit?: () => void;
  onDelete?: () => void;
  editLabel?: string;
  deleteLabel?: string;
  className?: string;
}

export default function ActionButtons({
  onEdit,
  onDelete,
  editLabel = '编辑',
  deleteLabel = '删除',
  className
}: ActionButtonsProps) {
  return (
    <div className={`flex items-center justify-end gap-4 ${className || ''}`}>
      {onEdit && (
        <Button
          variant="ghost"
          size="icon"
          onClick={(e) => {
            e.stopPropagation();
            onEdit();
          }}
          title={editLabel}
          className="bg-blue-50 text-blue-600 hover:bg-blue-100 hover:text-blue-700 dark:bg-blue-900/20 dark:text-blue-400 dark:hover:bg-blue-900/40"
        >
          <Edit className="w-4 h-4" />
        </Button>
      )}
      {onDelete && (
        <Button
          variant="ghost"
          size="icon"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          title={deleteLabel}
          className="bg-red-50 text-red-600 hover:bg-red-100 hover:text-red-700 dark:bg-red-900/20 dark:text-red-400 dark:hover:bg-red-900/40"
        >
          <Trash2 className="w-4 h-4" />
        </Button>
      )}
    </div>
  );
}
