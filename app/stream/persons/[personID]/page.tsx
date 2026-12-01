import { Suspense } from 'react';
import PersonPage from '@/components/media-service/PersonPage';

export default async function Page({ params }: { params: Promise<{ personID: string }> }) {
  const { personID } = await params;
  return (
    <Suspense fallback={null}>
      <PersonPage key={personID} id={personID} />
    </Suspense>
  );
}
