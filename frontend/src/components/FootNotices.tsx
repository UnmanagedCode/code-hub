import type { ReactNode } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useHub } from '@/hub';

/**
 * What must be seen at any scroll position: that the page couldn't be brought up to date, and `children`. It is the last
 * of a page's content and sticks to the foot of the screen, so nothing moves when it comes or goes.
 */
export function FootNotices({ children }: { children?: ReactNode }) {
  const { data, error, updatedAt } = useHub();
  const stale = data && error;
  if (!stale && !children) return null;
  return (
    <div data-foot="" className="sticky bottom-3 z-5 mt-3 flex flex-col gap-2 rounded-lg bg-background shadow-lg">
      {children}
      {stale && (
        <Alert variant="warning">
          <AlertDescription>Can't reach code-hub — showing data from {updatedAt?.toLocaleTimeString()}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
