import { Suspense } from 'react';
import PublicAccountShell from '@/components/PublicAccountShell';
import RegisterForm from '@/app/pub/signup/RegisterForm';

export default function SignupPage() {
  return (
    <PublicAccountShell variant="signup">
      <Suspense>
        <RegisterForm />
      </Suspense>
    </PublicAccountShell>
  );
}
