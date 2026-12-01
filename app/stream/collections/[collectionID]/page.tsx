import { Suspense } from 'react';
import CollectionPage from '@/components/media-service/CollectionPage';

export default async function Page({ params }: { params: Promise<{ collectionID: string }> }) {
  const { collectionID } = await params;
  return (
    <Suspense fallback={null}>
      <CollectionPage key={collectionID} id={collectionID} />
    </Suspense>
  );
}
