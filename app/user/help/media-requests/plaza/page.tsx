import { Suspense } from 'react';

import MediaRequestBrowse from '@/components/user-center/upstream/MediaRequestBrowse';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MediaRequestBrowse scope="all" />
    </Suspense>
  );
}
