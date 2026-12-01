import MediaServiceShell from '@/components/media-service/MediaServiceShell';

export default function Layout({ children }: { children: React.ReactNode }) {
  return <MediaServiceShell>{children}</MediaServiceShell>;
}
