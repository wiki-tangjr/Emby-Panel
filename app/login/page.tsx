import PublicAccountShell from '@/components/PublicAccountShell';
import LoginForm from '@/app/pub/login/LoginForm';

export default function LoginPage() {
  return (
    <PublicAccountShell variant="login">
      <LoginForm />
    </PublicAccountShell>
  );
}
