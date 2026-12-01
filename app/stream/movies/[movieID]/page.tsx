import StreamDetailPage from '@/components/media-service/StreamDetailPage';

export default async function Page({ params }: { params: Promise<{ movieID: string }> }) {
  const { movieID } = await params;
  return <StreamDetailPage key={movieID} id={movieID} type="movie" />;
}
