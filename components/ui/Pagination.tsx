'use client';

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import Select from './Select';

interface PaginationProps {
  page: number;
  pageSize: number;
  total: number;
  onChangePage: (page: number) => void;
  onChangePageSize: (pageSize: number) => void;
  selectedCount?: number;
  loading?: boolean;
}

export default function Pagination({
  page,
  pageSize,
  total,
  onChangePage,
  onChangePageSize,
  selectedCount = 0,
  loading = false
}: PaginationProps) {
  const totalPages = Math.ceil(total / pageSize) || 1;

  const pageSizeOptions = [
    { label: '10 条/页', value: 10 },
    { label: '20 条/页', value: 20 },
    { label: '50 条/页', value: 50 },
    { label: '100 条/页', value: 100 },
  ];

  return (
    <div className="ui-pagination flex flex-col sm:flex-row items-center justify-between p-4 border-t border-gray-100 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800/50 gap-4 rounded-b-2xl">
      <div className="flex items-center gap-4 text-sm text-gray-500 dark:text-gray-400">
        <span className="font-medium">
          {selectedCount > 0 ? `已选择 ${selectedCount} 项` : `共 ${total} 条`}
        </span>
        <div className="w-32">
            <Select
                value={pageSize}
                onChange={(val) => {
                    onChangePageSize(Number(val));
                    onChangePage(1);
                }}
                options={pageSizeOptions}
                size="sm"
            />
        </div>
      </div>
      
      <div className="flex items-center gap-2 bg-white dark:bg-gray-700 p-1 rounded-xl border border-gray-200 dark:border-gray-600 shadow-sm">
        <button
          onClick={() => onChangePage(1)}
          disabled={page === 1 || loading}
          className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
          title="首页"
        >
          <ChevronsLeft className="w-4 h-4" />
        </button>
        <button
          onClick={() => onChangePage(Math.max(1, page - 1))}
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
            max={totalPages}
            value={page}
            onChange={(e) => {
              const val = parseInt(e.target.value);
              if (!isNaN(val) && val >= 1 && val <= totalPages) {
                onChangePage(val);
              }
            }}
            className="w-10 text-center bg-transparent font-medium text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-0 p-0" 
          />
          <span className="text-sm text-gray-500 dark:text-gray-400">/ {totalPages} 页</span>
        </div>

        <button
          onClick={() => onChangePage(Math.min(totalPages, page + 1))}
          disabled={page >= totalPages || loading}
          className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
          title="下一页"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <button
          onClick={() => onChangePage(totalPages)}
          disabled={page >= totalPages || loading}
          className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-600 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-all active:scale-95"
          title="末页"
        >
          <ChevronsRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
