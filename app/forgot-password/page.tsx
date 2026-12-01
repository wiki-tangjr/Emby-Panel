import PublicAccountShell from '@/components/PublicAccountShell';
import ForgotPasswordPanel from '@/app/pub/forgot-password/ForgotPasswordPanel';

export default function ForgotPasswordPage() {
  return (
    <PublicAccountShell variant="forgot">
      <ForgotPasswordPanel />
    </PublicAccountShell>
  );
}
