'use client';

import { useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { Loader2, Trash2 } from 'lucide-react';

import { UpButton } from '@/components/user-center/upstream/UpUi';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from '@/components/user-center/upstream/UpDialogShell';
import { useTeamCopy } from '@/context/useTeamCopy';
import { translateTeamError, type TeamMember } from './team-shared';

/**
 * Upstream `Sa`: the destructive 移除成员 confirm. The copy is hard-delete
 * wording on purpose - upstream drops the member account, its subscription and
 * every live session.
 */
const DIALOG_CLASS = 'sm:max-w-md border-border/70 bg-popover/92 backdrop-blur-xl shadow-2xl';

interface RemoveMemberDialogProps {
  member: TeamMember | null;
  onClose: () => void;
  onRemoved?: () => void;
}

export default function RemoveMemberDialog({ member, onClose, onRemoved }: RemoveMemberDialogProps) {
  const t = useTeamCopy();
  const [pending, setPending] = useState(false);

  async function remove() {
    if (!member) return;
    setPending(true);
    try {
      // The API resolves and authorizes the local member id; upstream IDs stay
      // server-side and are used only by the adapter.
      await axios.delete(`/api/members/${member.id}`);
      toast.success(t.tm_remove_member_success);
      onRemoved?.();
      onClose();
    } catch (error) {
      toast.error(translateTeamError(error, t, t.tm_remove_member_failed));
    } finally {
      setPending(false);
    }
  }

  return (
    <UpDialogShell
      open={Boolean(member)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      className={DIALOG_CLASS}
    >
      <UpDialogHeader>
        <UpDialogTitle className="flex items-center gap-2 text-destructive">
          <Trash2 className="h-5 w-5" />
          {t.tm_remove_member_title}
        </UpDialogTitle>
        <UpDialogDescription>
          {t.tm_remove_member_confirm_prefix}
          <strong>{member?.username}</strong>
          {t.tm_remove_member_confirm_suffix}
        </UpDialogDescription>
      </UpDialogHeader>
      <UpDialogFooter className="mt-6 flex gap-3 sm:justify-end">
        <UpButton
          variant="secondary"
          className="rounded-xl flex-1 sm:flex-none bg-foreground/5 hover:bg-foreground/10 border-0"
          onClick={onClose}
        >
          {t.tm_cancel}
        </UpButton>
        <UpButton
          variant="destructive"
          className="rounded-xl flex-1 sm:flex-none"
          onClick={remove}
          disabled={pending}
        >
          {pending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
          {t.tm_confirm_remove}
        </UpButton>
      </UpDialogFooter>
    </UpDialogShell>
  );
}
