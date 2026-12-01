import StreamPlay from '@/components/media-service/StreamPlay';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ media?: string; ep?: string; asset?: string; line?: string }>;
}) {
  const { media, ep, asset, line } = await searchParams;
  return <StreamPlay mediaId={media} episodeId={ep} assetId={asset} lineId={line} />;
}
