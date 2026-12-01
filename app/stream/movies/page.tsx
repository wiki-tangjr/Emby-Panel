import { Suspense } from 'react';
import LibraryPage from '@/components/media-service/LibraryPage';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <LibraryPage mediaType="movie" />
    </Suspense>
  );
}
