'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import toast from 'react-hot-toast';
import { cn } from '@/lib/cn';
import { RechargeDialog } from './RechargeDialog';
import type { WalletUser } from './useWallet';
import { useSubscriptionCopy } from '@/context/useSubscriptionCopy';

interface RechargeButtonProps {
  /** Upstream's `ke()`: the email check runs before the dialog ever opens. */
  user: WalletUser | undefined;
  children?: ReactNode;
  className?: string;
}

export function RechargeButton({ user, children, className }: RechargeButtonProps) {
  const t = useSubscriptionCopy();
  const [open, setOpen] = useState(false);
  const router = useRouter();

  function handleClick() {
    if (user && !user.email) {
      toast.error(t.sub_email_required);
      router.push('/user/security');
      return;
    }
    setOpen(true);
  }

  return (
    <>
      <div onClick={handleClick} className={cn('inline-block cursor-pointer', className)}>
        {children}
      </div>
      <RechargeDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
