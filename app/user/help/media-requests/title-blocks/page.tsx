import { Suspense } from 'react';
import MediaRequestRestrictionPage from '@/components/user-center/upstream/MediaRequestRestrictions';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MediaRequestRestrictionPage kind="title" />
    </Suspense>
  );
}
