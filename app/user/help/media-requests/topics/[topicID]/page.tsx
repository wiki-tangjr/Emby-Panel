'use client';

import { Suspense, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';

import {
  UpNoSubscriptionGate,
  UpSpinner,
  useAdminRole,
  useSubscription,
} from '@/components/user-center/upstream/UpMediaPrimitives';
import { MediaRequestTopicDetail } from '@/components/user-center/upstream/MediaRequestTopicDetail';
import { TOPIC_FROM_KEY } from '@/components/user-center/upstream/useTopicDrawer';

/**
 * Upstream's mobile topic route (assets/help-media-request-topic-*.js): below
 * `sm` the drawer becomes a real page so the browser back button still works.
 * The return path is handed over in sessionStorage instead of router state.
 */
function TopicRoute() {
  const params = useParams<{ topicID: string }>();
  const router = useRouter();
  const subscription = useSubscription();
  const adminRole = useAdminRole();
  const topicID = params.topicID;

  const goBack = useCallback(() => {
    const from = sessionStorage.getItem(TOPIC_FROM_KEY);
    const target =
      typeof from === 'string' && from.startsWith('/user/help/media-requests')
        ? from
        : '/user/help/media-requests/plaza';
    router.push(target);
  }, [router]);

  if (subscription.isPending) return <UpSpinner />;
  if (!subscription.hasSubscription) return <UpNoSubscriptionGate />;
  if (!topicID) return null;

  return <MediaRequestTopicDetail topicID={topicID} adminRole={adminRole} onBack={goBack} />;
}

export default function Page() {
  return (
    <Suspense fallback={<UpSpinner />}>
      <TopicRoute />
    </Suspense>
  );
}
