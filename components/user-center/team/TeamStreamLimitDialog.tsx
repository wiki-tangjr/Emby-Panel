'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Loader2 } from 'lucide-react';

import { UpButton, UpInput } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { UpSectionLabel } from '@/components/user-center/upstream/UpSectionLabel';
import { useTeamCopy } from '@/context/useTeamCopy';
import { translateTeamError } from './team-shared';

/**
 * Upstream `Ta`: 修改团队同时播放数. The save writes the plan value *and*
 * fans it out to every member (hence the 同步全部成员 wording), which is what
 * `PUT /api/team/settings` does server side.
 */
const DIALOG_CLASS = 'sm:max-w-md border-border/70 bg-popover/92 backdrop-blur-xl shadow-2xl';

interface TeamStreamLimitDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentLimit: number;
  onSaved?: () => void;
}

export default function TeamStreamLimitDialog({
  open,
  onOpenChange,
  currentLimit,
  onSaved,
}: TeamStreamLimitDialogProps) {
  const t = useTeamCopy();
  const [limit, setLimit] = useState<number | ''>(currentLimit);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (open) setLimit(currentLimit);
  }, [open, currentLimit]);

  async function save() {
    const value = Number(limit);
    if (limit === '' || !Number.isInteger(value) || value < 0 || value > 64) {
      toast.error(t.tm_stream_limit_error);
      return;
    }
    setPending(true);
    try {
      await axios.put('/api/team/settings', { activeVideoDeliveryLimit: value });
      onSaved?.();
      toast.success(t.tm_streams_updated);
      onOpenChange(false);
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_update_streams_failed));
    } finally {
      setPending(false);
    }
  }

  return (
    <UpDialogShell open={open} onOpenChange={onOpenChange} className={DIALOG_CLASS}>
      <UpDialogHeader>
        <UpDialogTitle>{t.tm_edit_team_streams_title}</UpDialogTitle>
        <UpDialogDescription>
          {t.tm_edit_team_streams_desc}
        </UpDialogDescription>
      </UpDialogHeader>
      <div className="space-y-1.5 py-4">
        <UpSectionLabel as="label">{t.tm_simultaneous_streams}</UpSectionLabel>
        <UpInput
          type="number"
          value={limit}
          onChange={(event) =>
            setLimit(event.target.value === '' ? '' : Number.parseInt(event.target.value, 10))
          }
          min={0}
          max={64}
          className="bg-foreground/5 border-foreground/5 rounded-xl h-11"
        />
        <p className="text-micro text-muted-foreground">{t.tm_no_limit_hint}</p>
      </div>
      <UpDialogFooter>
        <UpButton className="w-full rounded-xl" onClick={save} disabled={pending}>
          {pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {t.tm_save_sync_all_members}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}
