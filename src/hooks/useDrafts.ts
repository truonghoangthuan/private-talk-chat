import { useCallback, useRef, useState } from "react";
import { getDraft as readDraftFromMap, updateDraft } from "../lib/ui-polish";

export function useDrafts() {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef<Record<string, string>>({});

  const getDraft = useCallback(
    (conversationId: string) => readDraftFromMap(draftsRef.current, conversationId),
    []
  );

  const flushDraft = useCallback((conversationId: string, text: string) => {
    const next = updateDraft(draftsRef.current, conversationId, text);
    if (next === draftsRef.current) return;
    draftsRef.current = next;
    setDrafts(next);
  }, []);

  const clearDrafts = useCallback(() => {
    draftsRef.current = {};
    setDrafts({});
  }, []);

  return {
    drafts,
    getDraft,
    flushDraft,
    clearDrafts,
  };
}
