'use client';

import { useState } from 'react';

import UpSheet from '@/components/user-center/upstream/UpSheet';
import { MediaRequestTopicDetail } from '@/components/user-center/upstream/MediaRequestTopicDetail';
import { useUiCopy } from '@/context/useUiCopy';

interface MediaRequestTopicDrawerProps {
  topicID: string | null;
  adminRole: boolean;
  onClose: () => void;
}

/**
 * Upstream's `L` (assets/media-request-topic-drawer-*.js): a right-hand sheet
 * that keeps the last opened topic mounted so the slide-out can finish instead
 * of blanking. The content classes are the drawer's own overrides, and the
 * detail is rendered `embedded` so it drops the back button.
 */
export function MediaRequestTopicDrawer({ topicID, adminRole, onClose }: MediaRequestTopicDrawerProps) {
  const copy = useUiCopy();
  // The sheet must keep the previous topic mounted while AnimatePresence plays
  // its slide-out, so we mirror the id in state. Updating state during render
  // is React's documented pattern for deriving state from props; an effect
  // would blank the drawer for one frame and a ref write is not render-safe.
  const [mirror, setMirror] = useState<{ current: string | null; last: string | null }>({
    current: null,
    last: null,
  });
  if (topicID !== mirror.current) {
    setMirror({ current: topicID, last: topicID ?? mirror.last });
  }
  const mountedTopic = mirror.last;

  return (
    <UpSheet
      open={Boolean(topicID)}
      onClose={onClose}
      title={copy.ui_sheet_topic_title}
      className="w-full gap-0 overflow-y-auto border-border/70 bg-background/95 p-0 backdrop-blur-xl sm:w-[760px] sm:max-w-[calc(100vw-2rem)]"
    >
      {mountedTopic ? (
        <div className="p-5 pt-6 sm:p-6">
          <MediaRequestTopicDetail topicID={mountedTopic} adminRole={adminRole} onBack={onClose} embedded />
        </div>
      ) : null}
    </UpSheet>
  );
}

export default MediaRequestTopicDrawer;
