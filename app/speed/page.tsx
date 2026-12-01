import { SpeedShell, MediaServiceProvider } from '@/components/media-service/MediaServiceShell';
import SpeedTestPage from '@/components/media-service/SpeedTestPage';

/* Upstream renders /speed outside the stream shell: its own sticky `pg-chrome`
   header over the `spd-bg` gradient, with no section nav or tab bar. */
export default function Page() {
  return (
    <MediaServiceProvider>
      <SpeedShell>
        <SpeedTestPage />
      </SpeedShell>
    </MediaServiceProvider>
  );
}
