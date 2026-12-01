import { Suspense } from 'react';

import MediaRequestSubmit from '@/components/user-center/upstream/MediaRequestSubmit';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <MediaRequestSubmit />
    </Suspense>
  );
}
