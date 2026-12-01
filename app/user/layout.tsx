import UserShellLayout from '@/components/user-center/UserShellLayout';

export default function Layout({ children }: { children: React.ReactNode }) {
  return <UserShellLayout>{children}</UserShellLayout>;
}
