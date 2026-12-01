import StreamDetailPage from '@/components/media-service/StreamDetailPage';

export default async function Page({ params }: { params: Promise<{ tvID: string }> }) {
  const { tvID } = await params;
  return <StreamDetailPage key={tvID} id={tvID} type="tv" />;
}
