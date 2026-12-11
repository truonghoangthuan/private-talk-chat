import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Bold,
  Code,
  CornerDownLeft,
  EyeOff,
  Film,
  Image as ImageIcon,
  Italic,
  Paperclip,
  Quote,
  Reply,
  Send,
  Smile,
  SquareCode,
  Strikethrough,
  X,
} from "lucide-react";
import { extractErrorMessage, tauriClient } from "../../lib/tauri-client";
import type { EmojiCatalogEntry } from "../../lib/emoji-catalog";

const EmojiPickerPopover = lazy(() =>
  import("../common/EmojiPickerPopover").then((m) => ({ default: m.EmojiPickerPopover }))
);
import { resolveUserDisplayName } from "../../lib/conversations";
import { formatSpoilerMediaLabel, maskSpoilersInText } from "../../lib/formatting";
import type {
  ConversationMemberDto,
  LinkPreviewDto,
  MessageDto,
  PastedAttachmentInput,
} from "../../lib/types";
import {
  applyComposerFormatting,
  applyEmojiShortcodeSelection,
  applyMentionSelection,
  type ComposerFormatStyle,
  computeComposerCharacterState,
  detectEmojiShortcodeQuery,
  detectMentionQuery,
  disambiguateAttachmentFileName,
  type EmojiShortcodeTriggerState,
  extractFirstHttpUrl,
  extractPastedImageFiles,
  type FailedSendRecoveryState,
  filterMentionCandidates,
  formatFileSize,
  INLINE_FORMAT_MARKERS,
  insertTextAtCursor,
  loadComposerFormattingOpen,
  loadComposerSendShortcutPreference,
  loadRecentEmojis,
  MAX_STAGED_ATTACHMENTS,
  probeVideoDimensionsFromUrl,
  recordRecentEmoji,
  resolveComposerEscapeAction,
  resolveComposerFormatShortcut,
  resolveFailedSendRecovery,
  saveComposerFormattingOpen,
  saveComposerSendShortcutPreference,
  saveRecentEmojis,
  scheduleTextareaResize,
  shouldAutoFocusComposer,
  shouldSubmitComposerOnEnterKeyPress,
  shouldTriggerEditLastMessage,
  stageAttachmentBatch,
  type StagedAttachmentItem,
  toggleInlineFormatMarker,
  validateAttachmentPath,
} from "../../lib/ui-polish";

interface MessageComposerProps {
  replyingTo: MessageDto | null;
  replyQuoteText?: string | null;
  onCancelReply: () => void;
  onSend: (
    text?: string,
    attachmentPath?: string,
    pastedAttachment?: PastedAttachmentInput,
    attachments?: StagedAttachmentItem[],
    linkPreview?: LinkPreviewDto | null
  ) => Promise<void>;
  onTypingChange: (isTyping: boolean) => void;
  /** Called when ArrowUp is pressed in an empty composer (issue #98), to jump into editing the sender's own last message. */
  onEditLastMessage?: () => void;
  /** Unsent draft text to restore when the composer mounts for a conversation. */
  initialText?: string;
  /** Called on every text change (and on clear after sending) so the caller can persist a per-conversation draft. */
  onDraftChange?: (text: string) => void;
  /** Current conversation's roster, used to resolve "@mention" autocomplete candidates. */
  members?: ConversationMemberDto[];
  /** Only group conversations show the "@mention" autocomplete (mentioning the only other party in a DM adds no value). */
  isGroup?: boolean;
  generateLinkPreviews?: boolean;
  onOpenPollCreator?: () => void;
  contactNicknames?: Record<string, string>;
  quickSendEmoji?: string;
  onChangeQuickSendEmoji?: (emoji: string | null) => Promise<void>;
  conversationId?: string | null;
  unlocked?: boolean;
  hasOpenModal?: boolean;
  searchOpen?: boolean;
}

export async function stagePastedImageViaIpc(
  file: File,
  fileName: string,
  mimeType: string
) {
  const buffer = await file.arrayBuffer();
  const staged = await tauriClient.attachmentStagePastedBytes(buffer, fileName, mimeType);
  return {
    pastedBlobId: staged.paste_id,
    fileName: staged.file_name,
    mimeType: staged.mime_type,
    sizeBytes: staged.size_bytes,
    kind: staged.kind,
    isExecutable: staged.is_executable,
    width: staged.width ?? null,
    height: staged.height ?? null,
  };
}

export { scheduleTextareaResize };

export function MessageComposer({
  replyingTo,
  replyQuoteText = null,
  onCancelReply,
  onSend,
  onTypingChange,
  onEditLastMessage,
  initialText = "",
  onDraftChange,
  members = [],
  isGroup = false,
  generateLinkPreviews = true,
  onOpenPollCreator,
  contactNicknames,
  quickSendEmoji = "👍",
  onChangeQuickSendEmoji,
  conversationId,
  unlocked = true,
  hasOpenModal = false,
  searchOpen = false,
}: MessageComposerProps) {
  const [text, setText] = useState(initialText);
  const [stagedAttachments, setStagedAttachments] = useState<StagedAttachmentItem[]>([]);
  const hasAttachment = stagedAttachments.length > 0;
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [failedSendRecovery, setFailedSendRecovery] = useState<FailedSendRecoveryState | null>(null);
  const [showFormattingToolbar, setShowFormattingToolbar] = useState(() =>
    loadComposerFormattingOpen()
  );
  const [linkPreview, setLinkPreview] = useState<LinkPreviewDto | null>(null);
  const [dismissedPreviewUrl, setDismissedPreviewUrl] = useState<string | null>(null);
  const previewSeqRef = useRef(0);
  const [sendShortcut, setSendShortcut] = useState(() => loadComposerSendShortcutPreference());
  const [mentionState, setMentionState] = useState<{ query: string; start: number } | null>(
    null
  );
  const [mentionActiveIndex, setMentionActiveIndex] = useState(0);
  const [emojiShortcodeState, setEmojiShortcodeState] =
    useState<EmojiShortcodeTriggerState | null>(null);
  const [emojiShortcodeActiveIndex, setEmojiShortcodeActiveIndex] = useState(0);
  const [recentEmojis, setRecentEmojis] = useState<string[]>(() => loadRecentEmojis());
  const [showQuickSendCustomizer, setShowQuickSendCustomizer] = useState(false);
  const lastTypingPingRef = useRef<number>(0);
  const isTypingSentRef = useRef<boolean>(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastTextareaHeightRef = useRef<number>(0);
  const resizeCancelRef = useRef<(() => void) | null>(null);
  const emojiPickerRef = useRef<HTMLDivElement | null>(null);
  const emojiButtonRef = useRef<HTMLButtonElement | null>(null);
  const mentionListRef = useRef<HTMLDivElement | null>(null);
  const emojiShortcodeListRef = useRef<HTMLDivElement | null>(null);
  const draftTimerRef = useRef<number | null>(null);
  const latestTextRef = useRef(initialText);
  const lastFlushedTextRef = useRef(initialText);
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const mountedRef = useRef(true);

  const flushDraftNow = useCallback((val: string) => {
    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (lastFlushedTextRef.current === val) return;
    lastFlushedTextRef.current = val;
    onDraftChangeRef.current?.(val);
  }, []);

  const scheduleDraftSync = useCallback(
    (val: string) => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
      }
      draftTimerRef.current = window.setTimeout(() => {
        draftTimerRef.current = null;
        flushDraftNow(val);
      }, 250);
    },
    [flushDraftNow]
  );

  const stagedAttachmentsRef = useRef<StagedAttachmentItem[]>([]);
  stagedAttachmentsRef.current = stagedAttachments;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      resizeCancelRef.current?.();
      resizeCancelRef.current = null;
      if (isTypingSentRef.current) {
        isTypingSentRef.current = false;
        onTypingChange(false);
      }
      flushDraftNow(latestTextRef.current);
      for (const item of stagedAttachmentsRef.current) {
        if (item.previewUrl?.startsWith("blob:") && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(item.previewUrl);
        }
        if (item.pastedBlobId) {
          void tauriClient.attachmentDiscardStagedPaste(item.pastedBlobId).catch(() => {});
        }
      }
    };
  }, [flushDraftNow, onTypingChange]);

  useEffect(() => {
    if (!replyingTo?.id) return;
    textareaRef.current?.focus();
  }, [replyingTo?.id, replyQuoteText]);

  useEffect(() => {
    setFailedSendRecovery(null);
    if (!conversationId) return;
    if (
      shouldAutoFocusComposer({
        selectedConversationId: conversationId,
        unlocked,
        hasOpenModal,
        searchOpen,
      })
    ) {
      const raf = requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [conversationId]);

  useEffect(() => {
    const firstUrl = generateLinkPreviews ? extractFirstHttpUrl(text) : null;
    if (!firstUrl || firstUrl === dismissedPreviewUrl) {
      previewSeqRef.current += 1;
      setLinkPreview(null);
      return;
    }
    if (linkPreview?.url === firstUrl) {
      return;
    }
    const seq = ++previewSeqRef.current;
    const timer = window.setTimeout(() => {
      void tauriClient
        .linkPreviewFetch(firstUrl)
        .then((res) => {
          if (!mountedRef.current || previewSeqRef.current !== seq) return;
          setLinkPreview(res ?? null);
        })
        .catch(() => {
          if (!mountedRef.current || previewSeqRef.current !== seq) return;
          setLinkPreview(null);
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [text, generateLinkPreviews, dismissedPreviewUrl, linkPreview?.url]);

  // Close the emoji picker on an outside click, matching other popovers in
  // the app (e.g. the attachment/reply affordances dismiss without needing
  // Escape too).
  useEffect(() => {
    if (!showEmojiPicker) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (emojiPickerRef.current?.contains(target)) return;
      if (emojiButtonRef.current?.contains(target)) return;
      setShowEmojiPicker(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [showEmojiPicker]);

  // Close the "@mention" dropdown on an outside click, same convention as
  // the emoji picker above (selection itself happens via onMouseDown so it
  // fires before this would dismiss it).
  useEffect(() => {
    if (!mentionState) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (mentionListRef.current?.contains(target)) return;
      if (textareaRef.current?.contains(target)) return;
      setMentionState(null);
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [mentionState]);

  const mentionCandidates = useMemo(
    () =>
      isGroup && mentionState
        ? filterMentionCandidates(members, mentionState.query, true, contactNicknames)
        : [],
    [isGroup, mentionState, members, contactNicknames]
  );

  useEffect(() => {
    if (!emojiShortcodeState) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (emojiShortcodeListRef.current?.contains(target)) return;
      if (textareaRef.current?.contains(target)) return;
      setEmojiShortcodeState(null);
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [emojiShortcodeState]);

  const [emojiShortcodeSearchFn, setEmojiShortcodeSearchFn] = useState<
    ((query: string, recents: string[], limit: number) => EmojiCatalogEntry[]) | null
  >(null);

  useEffect(() => {
    if (!emojiShortcodeState || emojiShortcodeSearchFn) return;
    let cancelled = false;
    void import("../../lib/emoji-catalog").then((mod) => {
      if (!cancelled) {
        setEmojiShortcodeSearchFn(() => mod.searchEmojiShortcodes);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [emojiShortcodeState, emojiShortcodeSearchFn]);

  const emojiShortcodeCandidates = useMemo(
    () =>
      emojiShortcodeState &&
      emojiShortcodeSearchFn &&
      !(isGroup && mentionState && mentionCandidates.length > 0)
        ? emojiShortcodeSearchFn(emojiShortcodeState.query, recentEmojis, 8)
        : [],
    [emojiShortcodeState, emojiShortcodeSearchFn, isGroup, mentionState, mentionCandidates.length, recentEmojis]
  );

  const revokePreviewUrl = (url: string | null) => {
    if (url?.startsWith("blob:") && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(url);
    }
  };

  const clearAttachment = (discardRemoteBlobs = true) => {
    for (const item of stagedAttachmentsRef.current) {
      revokePreviewUrl(item.previewUrl);
      if (discardRemoteBlobs && item.pastedBlobId) {
        void tauriClient.attachmentDiscardStagedPaste(item.pastedBlobId).catch(() => {});
      }
    }
    setStagedAttachments([]);
  };

  const removeStagedAttachment = (id: string) => {
    setStagedAttachments((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target) {
        revokePreviewUrl(target.previewUrl);
        if (target.pastedBlobId) {
          void tauriClient.attachmentDiscardStagedPaste(target.pastedBlobId).catch(() => {});
        }
      }
      return prev.filter((item) => item.id !== id);
    });
  };

  const toggleStagedAttachmentSpoiler = (id: string) => {
    setStagedAttachments((prev) =>
      prev.map((item) =>
        item.id === id && (item.kind === "image" || item.kind === "video")
          ? { ...item, isSpoiler: !item.isSpoiler }
          : item
      )
    );
  };

  const stageFilePaths = useCallback(async (nativePaths: string[]) => {
    if (nativePaths.length === 0) return;
    setError(null);

    const remainingSlots = Math.max(0, MAX_STAGED_ATTACHMENTS - stagedAttachmentsRef.current.length);
    const toPreview = nativePaths.slice(0, remainingSlots);
    const overflowCount = nativePaths.length - toPreview.length;

    const incoming: Array<{ item?: StagedAttachmentItem; error?: string }> = [];
    if (toPreview.length > 0) {
      try {
        const previews = await tauriClient.attachmentStagePreview(toPreview);
        for (const p of previews) {
          if (p.error) {
            incoming.push({ error: `${p.file_name}: ${p.error}` });
          } else {
            let width = p.width ?? null;
            let height = p.height ?? null;
            if (p.kind === "video" && (width == null || height == null) && p.preview_data_url) {
              const probed = await probeVideoDimensionsFromUrl(p.preview_data_url);
              if (probed) {
                width = probed.width;
                height = probed.height;
              }
            }
            incoming.push({
              item: {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                source: "path",
                filePath: p.file_path,
                fileName: p.file_name,
                mimeType: p.mime_type,
                sizeBytes: p.size_bytes,
                kind: p.kind,
                previewUrl: p.preview_data_url,
                isExecutable: p.is_executable,
                width,
                height,
              },
            });
          }
        }
      } catch {
        for (const path of toPreview) {
          const validation = validateAttachmentPath(path);
          if (!validation.ok) {
            incoming.push({ error: validation.error });
          } else {
            incoming.push({
              item: {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                source: "path",
                filePath: path,
                fileName: validation.fileName,
                mimeType: "application/octet-stream",
                sizeBytes: 0,
                kind: validation.previewKind,
                previewUrl: null,
                isExecutable: false,
              },
            });
          }
        }
      }
    }

    if (overflowCount > 0) {
      incoming.push({
        error: `You can attach up to ${MAX_STAGED_ATTACHMENTS} files per message.`,
      });
    }

    if (!mountedRef.current) return;
    const { items, errors } = stageAttachmentBatch(stagedAttachmentsRef.current, incoming);
    setStagedAttachments(items);
    if (errors.length > 0) {
      setError(errors.join(" "));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const unlistenPromise = tauriClient.onFileDragDrop((event) => {
      if (cancelled) return;
      if (event.type === "enter" || event.type === "over") {
        setIsDragOver(true);
      } else if (event.type === "leave") {
        setIsDragOver(false);
      } else if (event.type === "drop") {
        setIsDragOver(false);
        if (event.paths.length > 0) {
          void stageFilePaths(event.paths);
        }
      }
    });
    return () => {
      cancelled = true;
      unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [stageFilePaths]);

  const resizeTextarea = useCallback((shouldShrinkCheck = false) => {
    const el = textareaRef.current;
    if (!el) return;
    resizeCancelRef.current?.();
    resizeCancelRef.current = scheduleTextareaResize(
      el,
      lastTextareaHeightRef,
      window.requestAnimationFrame.bind(window),
      window.cancelAnimationFrame.bind(window),
      120,
      shouldShrinkCheck
    );
  }, []);

  useEffect(() => {
    resizeTextarea(true);
  }, [resizeTextarea]);

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const results = extractPastedImageFiles(e.clipboardData);
    if (results.length === 0) return;
    e.preventDefault();
    setError(null);

    const takenNames = new Set(stagedAttachmentsRef.current.map((a) => a.fileName));
    const incoming: Array<{ item?: StagedAttachmentItem; error?: string }> = [];

    for (const result of results) {
      if (!result.ok) {
        incoming.push({ error: result.error });
        continue;
      }
      try {
        const uniqueName = disambiguateAttachmentFileName(result.fileName, takenNames);
        takenNames.add(uniqueName);
        const staged = await stagePastedImageViaIpc(result.file, uniqueName, result.mimeType);
        if (!mountedRef.current) {
          void tauriClient.attachmentDiscardStagedPaste(staged.pastedBlobId).catch(() => {});
          return;
        }
        const previewUrl =
          typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(result.file)
            : null;
        incoming.push({
          item: {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            source: "pasted",
            pastedBlobId: staged.pastedBlobId,
            fileName: staged.fileName,
            mimeType: staged.mimeType,
            sizeBytes: staged.sizeBytes,
            kind: staged.kind,
            previewUrl,
            isExecutable: staged.isExecutable,
            width: staged.width,
            height: staged.height,
          },
        });
      } catch (err) {
        incoming.push({ error: extractErrorMessage(err) || "Unable to read pasted image." });
      }
    }

    if (!mountedRef.current) {
      for (const entry of incoming) {
        if (entry.item?.pastedBlobId) {
          void tauriClient.attachmentDiscardStagedPaste(entry.item.pastedBlobId).catch(() => {});
        }
        revokePreviewUrl(entry.item?.previewUrl ?? null);
      }
      return;
    }
    const { items, errors } = stageAttachmentBatch(stagedAttachmentsRef.current, incoming);
    setStagedAttachments(items);
    if (errors.length > 0) {
      setError(errors.join(" "));
    }
  };

  const handleTextChange = (val: string, cursor: number = val.length) => {
    const shrank = val.length < latestTextRef.current.length;
    latestTextRef.current = val;
    setText(val);
    scheduleDraftSync(val);
    resizeTextarea(shrank);
    const now = Date.now();
    if (val.trim().length > 0) {
      if (!isTypingSentRef.current || now - lastTypingPingRef.current > 2000) {
        lastTypingPingRef.current = now;
        isTypingSentRef.current = true;
        onTypingChange(true);
      }
    } else if (isTypingSentRef.current) {
      isTypingSentRef.current = false;
      onTypingChange(false);
    }
    const nextMention = detectMentionQuery(val, cursor);
    setMentionState(nextMention);
    setMentionActiveIndex(0);
    if (isGroup && nextMention) {
      setEmojiShortcodeState(null);
    } else {
      setEmojiShortcodeState(detectEmojiShortcodeQuery(val, cursor));
      setEmojiShortcodeActiveIndex(0);
    }
  };

  const handlePickAttachment = async () => {
    setError(null);
    try {
      const selectedPaths = await tauriClient.pickAttachmentFiles();
      if (selectedPaths.length > 0) {
        await stageFilePaths(selectedPaths);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const selectMention = (member: ConversationMemberDto) => {
    if (!mentionState) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const result = applyMentionSelection(text, mentionState.start, cursor, member.username);
    handleTextChange(result.text, result.cursor);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(result.cursor, result.cursor);
    });
  };

  const selectEmojiShortcode = (entry: EmojiCatalogEntry) => {
    if (!emojiShortcodeState) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const result = applyEmojiShortcodeSelection(
      text,
      emojiShortcodeState.start,
      cursor,
      entry.emoji
    );
    const nextRecent = recordRecentEmoji(recentEmojis, entry.emoji);
    setRecentEmojis(nextRecent);
    saveRecentEmojis(nextRecent);
    setEmojiShortcodeState(null);
    handleTextChange(result.text, result.cursor);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(result.cursor, result.cursor);
    });
  };

  const submitMessage = async () => {
    setError(null);
    setFailedSendRecovery(null);
    const trimmed = text.trim();
    if (!trimmed && !hasAttachment) return;

    const attachmentsSnapshot = stagedAttachmentsRef.current;
    const first = attachmentsSnapshot[0];
    const activePreview =
      generateLinkPreviews &&
      linkPreview &&
      trimmed &&
      trimmed.includes(linkPreview.url)
        ? linkPreview
        : null;

    // Clear composer synchronously (< 30 ms) before awaiting network/outbox IPC.
    latestTextRef.current = "";
    setText("");
    setLinkPreview(null);
    setDismissedPreviewUrl(null);
    previewSeqRef.current += 1;
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.overflowY = "hidden";
      lastTextareaHeightRef.current = 0;
    }
    if (attachmentsSnapshot.length > 0) {
      clearAttachment(false);
    }
    if (isTypingSentRef.current) {
      isTypingSentRef.current = false;
      onTypingChange(false);
    }
    flushDraftNow("");
    setMentionState(null);
    setEmojiShortcodeState(null);

    try {
      if (attachmentsSnapshot.length > 0) {
        await onSend(
          trimmed || undefined,
          first?.source === "path" ? first.filePath : undefined,
          first?.source === "pasted" ? first.pasted : undefined,
          attachmentsSnapshot,
          activePreview
        );
      } else {
        await onSend(trimmed, undefined, undefined, undefined, activePreview);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const errMsg = extractErrorMessage(err);
      if (trimmed) {
        const recovery = resolveFailedSendRecovery(trimmed, latestTextRef.current, errMsg);
        if (recovery.restoreDirect) {
          latestTextRef.current = recovery.text;
          setText(recovery.text);
          flushDraftNow(recovery.text);
          setFailedSendRecovery(null);
          setError(recovery.errorMessage);
        } else {
          setFailedSendRecovery(recovery.recovery);
        }
      } else {
        setError(errMsg);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitMessage();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Ctrl/Cmd+B / I / Shift+X toggle the inline **bold**/*italic*/
    // ~~strikethrough~~ markers message bubbles already render (issue
    // #113), matching the Word/Docs/Slack text-editor convention instead
    // of requiring the literal markers to be typed blind by hand.
    const formatShortcut = resolveComposerFormatShortcut(e.key, e.ctrlKey || e.metaKey, e.shiftKey);
    if (formatShortcut) {
      e.preventDefault();
      const el = e.currentTarget;
      const start = el.selectionStart ?? text.length;
      const end = el.selectionEnd ?? text.length;
      const result = toggleInlineFormatMarker(text, start, end, INLINE_FORMAT_MARKERS[formatShortcut]);
      handleTextChange(result.text, result.selectionEnd);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(result.selectionStart, result.selectionEnd);
      });
      return;
    }
    if (mentionState && mentionCandidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionActiveIndex((i) => (i + 1) % mentionCandidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionActiveIndex((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        selectMention(mentionCandidates[mentionActiveIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMentionState(null);
        return;
      }
    }
    if (emojiShortcodeState && emojiShortcodeCandidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setEmojiShortcodeActiveIndex((i) => (i + 1) % emojiShortcodeCandidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setEmojiShortcodeActiveIndex(
          (i) => (i - 1 + emojiShortcodeCandidates.length) % emojiShortcodeCandidates.length
        );
        return;
      }
      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        selectEmojiShortcode(emojiShortcodeCandidates[emojiShortcodeActiveIndex]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setEmojiShortcodeState(null);
        return;
      }
    }
    if (e.key === "Enter") {
      const shouldSubmit = shouldSubmitComposerOnEnterKeyPress(
        sendShortcut,
        e.shiftKey,
        e.ctrlKey,
        e.metaKey
      );
      if (shouldSubmit) {
        e.preventDefault();
        if (text.trim().length > 0 || hasAttachment) {
          void submitMessage();
        }
        return;
      }
      // Not the configured send combo: let Enter fall through to the
      // textarea's native newline-insertion behavior.
    }
    if (
      e.key === "ArrowUp" &&
      onEditLastMessage &&
      shouldTriggerEditLastMessage(
        text,
        Boolean(
          (mentionState && mentionCandidates.length > 0) ||
            (emojiShortcodeState && emojiShortcodeCandidates.length > 0)
        )
      )
    ) {
      e.preventDefault();
      onEditLastMessage();
      return;
    }
    if (e.key === "Escape") {
      const action = resolveComposerEscapeAction(
        Boolean(replyingTo),
        hasAttachment,
        showEmojiPicker
      );
      if (action === "close_emoji_picker") {
        e.preventDefault();
        e.stopPropagation();
        setShowEmojiPicker(false);
      } else if (action === "cancel_reply") {
        e.preventDefault();
        e.stopPropagation();
        onCancelReply();
      } else if (action === "clear_attachment") {
        e.preventDefault();
        e.stopPropagation();
        clearAttachment();
      }
      // action === "none": let Escape propagate (e.g. to close an unrelated modal).
    }
  };

  const handleEmojiPick = (emoji: string) => {
    const el = textareaRef.current;
    const selectionStart = el?.selectionStart ?? text.length;
    const selectionEnd = el?.selectionEnd ?? text.length;
    const result = insertTextAtCursor(text, selectionStart, selectionEnd, emoji);
    handleTextChange(result.text, result.cursor);
    setShowEmojiPicker(false);
    // Restore focus and caret position so picking an emoji feels like typing
    // it rather than knocking focus out of the composer.
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(result.cursor, result.cursor);
    });
  };

  const toggleSendShortcut = () => {
    setSendShortcut((prev) => {
      const next = prev === "ctrl_enter" ? "enter" : "ctrl_enter";
      saveComposerSendShortcutPreference(next);
      return next;
    });
  };

  const charState = computeComposerCharacterState(text.length);

  const handleApplyFormat = (style: ComposerFormatStyle) => {
    const el = textareaRef.current;
    const selectionStart = el?.selectionStart ?? text.length;
    const selectionEnd = el?.selectionEnd ?? text.length;
    const result = applyComposerFormatting(text, selectionStart, selectionEnd, style);
    handleTextChange(result.text, result.selectionEnd);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(result.selectionStart, result.selectionEnd);
    });
  };

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
      className="relative px-5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/50"
    >
      {isDragOver && (
        <div className="animate-fade-in absolute inset-1 z-10 flex items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--accent-primary)] bg-[var(--bg-surface)]/95 text-xs font-medium text-[var(--accent-text)] pointer-events-none">
          <Paperclip className="w-3.5 h-3.5" />
          Drop to attach a file (up to 50 MB)
        </div>
      )}
      {linkPreview && (
        <div
          className="animate-slide-up-fade mb-2 flex items-start justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-default)] text-xs"
          aria-label="Link preview"
        >
          <div className="min-w-0">
            {linkPreview.site_name && (
              <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] truncate">
                {linkPreview.site_name}
              </div>
            )}
            <div className="font-semibold text-[var(--text-primary)] truncate">
              {linkPreview.title}
            </div>
            {linkPreview.description && (
              <div className="text-xs text-[var(--text-muted)] line-clamp-1">
                {linkPreview.description}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setDismissedPreviewUrl(linkPreview.url);
              setLinkPreview(null);
            }}
            className="ui-icon-btn-sm shrink-0"
            aria-label="Dismiss link preview"
            title="Dismiss link preview"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {replyingTo && (
        <div className="animate-slide-up-fade mb-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[var(--accent-primary)]/10 border-l-2 border-[var(--accent-primary)] text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Reply className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
            <div className="min-w-0">
              <span className="font-medium text-[var(--accent-text)]">
                Replying to{" "}
                {resolveUserDisplayName(
                  replyingTo.sender_id,
                  replyingTo.sender_display_name,
                  contactNicknames
                )}
              </span>
              <p className="truncate text-[var(--text-muted)]">
                {replyQuoteText
                  ? `“${maskSpoilersInText(replyQuoteText)}”`
                  : (replyingTo.text ? maskSpoilersInText(replyingTo.text) : null) ||
                    (replyingTo.attachment
                      ? replyingTo.attachment.is_spoiler
                        ? formatSpoilerMediaLabel(replyingTo.attachment.mime_type)
                        : `Attachment: ${replyingTo.attachment.file_name}`
                      : "Encrypted message")}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancelReply}
            className="ui-icon-btn-sm shrink-0"
            aria-label="Cancel reply"
            title="Cancel reply"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="animate-slide-up-fade mb-2 px-3 py-1.5 rounded-lg bg-[var(--status-alert)]/10 border border-[var(--status-alert)]/30 text-xs text-[var(--status-alert-text)]">
          {error}
        </div>
      )}

      {failedSendRecovery && (
        <div
          role="alert"
          className="animate-slide-up-fade mb-2 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--status-alert)]/10 border border-[var(--status-alert)]/30 text-xs text-[var(--status-alert-text)]"
        >
          <span className="min-w-0 truncate font-medium">
            Send failed ({failedSendRecovery.errorMessage}): &ldquo;{failedSendRecovery.rejectedText}&rdquo;
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                const combined = latestTextRef.current
                  ? `${latestTextRef.current}\n${failedSendRecovery.rejectedText}`
                  : failedSendRecovery.rejectedText;
                handleTextChange(combined, combined.length);
                setFailedSendRecovery(null);
                requestAnimationFrame(() => textareaRef.current?.focus());
              }}
              className="ui-btn-secondary !min-h-7 !px-2.5 !py-0.5 text-xs"
            >
              Restore
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(failedSendRecovery.rejectedText).catch(() => {});
              }}
              className="ui-btn-secondary !min-h-7 !px-2.5 !py-0.5 text-xs"
            >
              Copy
            </button>
            <button
              type="button"
              onClick={() => setFailedSendRecovery(null)}
              className="ui-icon-btn-sm"
              aria-label="Dismiss failed message notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {stagedAttachments.length > 0 && (
        <div className="animate-slide-up-fade mb-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-canvas)]/70 p-2">
          <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span className="font-medium tabular-nums">
              Staged attachments ({stagedAttachments.length} / {MAX_STAGED_ATTACHMENTS})
            </span>
            <button
              type="button"
              onClick={() => clearAttachment(true)}
              className="ui-btn-ghost !min-h-7 !px-2 !py-0.5 text-xs"
            >
              Clear all
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {stagedAttachments.map((item) => {
              const ext = item.fileName.includes(".")
                ? item.fileName.split(".").pop()?.toUpperCase() ?? "FILE"
                : "FILE";
              return (
                <div
                  key={item.id}
                  className="group relative flex items-center gap-2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] pl-1.5 pr-2 py-1 text-xs"
                >
                  {item.kind === "image" && item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      className="w-10 h-10 rounded-md object-cover shrink-0 bg-[var(--bg-canvas)]"
                    />
                  ) : (
                    <span className="w-9 h-9 rounded-md bg-[var(--accent-primary)]/15 text-[var(--accent-text)] flex flex-col items-center justify-center shrink-0">
                      {item.kind === "video" ? (
                        <Film className="w-4 h-4" />
                      ) : item.kind === "image" ? (
                        <ImageIcon className="w-4 h-4" />
                      ) : (
                        <span className="text-[0.625rem] font-bold tracking-tight">{ext.slice(0, 4)}</span>
                      )}
                    </span>
                  )}
                  <div className="min-w-0 max-w-[160px]">
                    <p className="truncate font-medium text-[var(--text-primary)]">{item.fileName}</p>
                    <p className="text-xs tabular-nums text-[var(--text-muted)]">
                      {item.sizeBytes > 0 ? formatFileSize(item.sizeBytes) : ext}
                    </p>
                  </div>
                  {(item.kind === "image" || item.kind === "video") && (
                    <button
                      type="button"
                      onClick={() => toggleStagedAttachmentSpoiler(item.id)}
                      aria-pressed={Boolean(item.isSpoiler)}
                      aria-label={
                        item.isSpoiler
                          ? `Unmark ${item.fileName} as spoiler`
                          : `Mark ${item.fileName} as spoiler`
                      }
                      title={item.isSpoiler ? "Spoiler enabled" : "Mark as spoiler"}
                      className={`px-2 py-0.5 min-h-7 rounded-md text-xs font-medium inline-flex items-center gap-1 transition-all ui-focus-ring motion-safe:active:scale-[0.97] ${
                        item.isSpoiler
                          ? "bg-[var(--accent-primary)] text-white"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <EyeOff className="w-3 h-3" />
                      <span>Spoiler</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removeStagedAttachment(item.id)}
                    className="ui-icon-btn-sm"
                    aria-label={`Remove ${item.fileName}`}
                    title={`Remove ${item.fileName}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {showFormattingToolbar && (
        <div
          className="mb-1.5 flex items-center gap-1 text-[var(--text-muted)]"
          role="toolbar"
          aria-label="Message formatting"
        >
          {(
            [
              { style: "bold", label: "Bold", title: "Bold (Ctrl+B)", Icon: Bold },
              { style: "italic", label: "Italic", title: "Italic (Ctrl+I)", Icon: Italic },
              {
                style: "strikethrough",
                label: "Strikethrough",
                title: "Strikethrough (Ctrl+Shift+X)",
                Icon: Strikethrough,
              },
              {
                style: "spoiler",
                label: "Spoiler",
                title: "Spoiler (||text||)",
                Icon: EyeOff,
              },
              {
                style: "inline_code",
                label: "Inline Code",
                title: "Inline Code (Ctrl+E)",
                Icon: Code,
              },
              { style: "code_block", label: "Code Block", title: "Code Block", Icon: SquareCode },
              { style: "quote", label: "Quote", title: "Quote", Icon: Quote },
            ] as const
          ).map(({ style, label, title, Icon }) => (
            <button
              key={style}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleApplyFormat(style)}
              aria-label={label}
              title={title}
              className="ui-icon-btn-sm"
            >
              <Icon className="w-3.5 h-3.5" />
            </button>
          ))}
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-end gap-2 relative">
        {mentionState && mentionCandidates.length > 0 && (
          <div
            ref={mentionListRef}
            className="animate-slide-up-fade absolute bottom-full left-11 mb-2 z-20 w-64 max-h-56 overflow-y-auto rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)] py-1"
          >
            {mentionCandidates.map((member, index) => {
              const resolvedName =
                member.user_id === "__all__"
                  ? member.display_name
                  : resolveUserDisplayName(member.user_id, member.display_name, contactNicknames);
              return (
              <button
                key={member.user_id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectMention(member);
                }}
                onMouseEnter={() => setMentionActiveIndex(index)}
                className={`ui-focus-ring-inset w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
                  index === mentionActiveIndex
                    ? "bg-[var(--accent-primary)]/10 text-[var(--accent-text)]"
                    : "hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="w-6 h-6 rounded-full bg-[var(--accent-primary)]/20 flex items-center justify-center text-[0.6875rem] font-semibold text-[var(--accent-text)] shrink-0">
                  {resolvedName.charAt(0).toUpperCase()}
                </span>
                <span className="truncate font-medium">{resolvedName}</span>
                <span className="text-xs text-[var(--text-muted)] truncate">
                  @{member.username}
                </span>
              </button>
              );
            })}
          </div>
        )}
        {emojiShortcodeState && emojiShortcodeCandidates.length > 0 && (
          <div
            ref={emojiShortcodeListRef}
            role="listbox"
            aria-label="Emoji shortcode suggestions"
            className="animate-slide-up-fade absolute bottom-full left-11 mb-2 z-20 w-72 max-h-64 overflow-y-auto rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-elevated)] shadow-[var(--shadow-elevated)] py-1"
          >
            {emojiShortcodeCandidates.map((entry, index) => (
              <button
                key={`${entry.emoji}-${entry.name}`}
                type="button"
                role="option"
                aria-selected={index === emojiShortcodeActiveIndex}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectEmojiShortcode(entry);
                }}
                onMouseEnter={() => setEmojiShortcodeActiveIndex(index)}
                className={`ui-focus-ring-inset w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-sm transition-colors ${
                  index === emojiShortcodeActiveIndex
                    ? "bg-[var(--accent-primary)]/10 text-[var(--accent-text)]"
                    : "hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="text-base leading-none shrink-0" aria-hidden="true">
                  {entry.emoji}
                </span>
                <span className="truncate font-medium">
                  :{entry.name.replace(/\s+/g, "_")}:
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="relative">
          <button
            ref={emojiButtonRef}
            type="button"
            onClick={() => setShowEmojiPicker((v) => !v)}
            className={`ui-icon-btn ${
              showEmojiPicker
                ? "!text-[var(--accent-text)] bg-[var(--accent-primary)]/10"
                : "hover:text-[var(--accent-text)]"
            }`}
            aria-label="Insert emoji"
            aria-expanded={showEmojiPicker}
            title="Insert emoji"
          >
            <Smile className="w-4 h-4" />
          </button>
          {showEmojiPicker && (
            <div ref={emojiPickerRef} className="absolute bottom-full left-0 mb-2 z-20">
              <Suspense fallback={null}>
                <EmojiPickerPopover
                  onSelect={handleEmojiPick}
                  onClose={() => setShowEmojiPicker(false)}
                  align="left"
                />
              </Suspense>
            </div>
          )}
        </div>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            setShowFormattingToolbar((v) => {
              const next = !v;
              saveComposerFormattingOpen(next);
              return next;
            })
          }
          className={`ui-icon-btn !w-auto px-2.5 text-xs font-semibold ${
            showFormattingToolbar
              ? "!text-[var(--accent-text)] bg-[var(--accent-primary)]/10"
              : "hover:text-[var(--accent-text)]"
          }`}
          aria-label="Toggle formatting toolbar"
          aria-expanded={showFormattingToolbar}
          title="Toggle formatting toolbar"
        >
          Aa
        </button>

        <button
          type="button"
          onClick={() => void handlePickAttachment()}
          className="ui-icon-btn hover:text-[var(--accent-text)]"
          aria-label="Attach file (up to 50 MB)"
          title="Attach file (up to 50 MB)"
        >
          <Paperclip className="w-4 h-4" />
        </button>

        {isGroup && onOpenPollCreator && (
          <button
            type="button"
            onClick={onOpenPollCreator}
            className="ui-icon-btn hover:text-[var(--accent-text)]"
            aria-label="Create poll"
            title="Create group poll"
          >
            <BarChart3 className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={toggleSendShortcut}
          className={`ui-icon-btn ${
            sendShortcut === "ctrl_enter"
              ? "!text-[var(--accent-text)] bg-[var(--accent-primary)]/10"
              : "hover:text-[var(--accent-text)]"
          }`}
          aria-label="Require Ctrl or Command plus Enter to send"
          aria-pressed={sendShortcut === "ctrl_enter"}
          title={
            sendShortcut === "ctrl_enter"
              ? "Send with: Ctrl+Enter (Enter inserts a newline). Click to switch to Enter-to-send."
              : "Send with: Enter (Shift+Enter inserts a newline). Click to switch to Ctrl+Enter-to-send."
          }
        >
          <CornerDownLeft className="w-4 h-4" />
        </button>

        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          onChange={(e) =>
            handleTextChange(e.target.value, e.target.selectionStart ?? e.target.value.length)
          }
          onPaste={(e) => void handlePaste(e)}
          onBlur={() => flushDraftNow(latestTextRef.current)}
          onKeyDown={handleKeyDown}
          aria-label="Write an encrypted message"
          placeholder="Write an encrypted message..."
          className="ui-input flex-1 px-3.5 py-2.5 text-sm leading-[1.5] max-h-[120px] resize-none overflow-y-hidden"
        />

        {!text.trim() && !hasAttachment ? (
          <div className="relative">
            {showQuickSendCustomizer && onChangeQuickSendEmoji && (
              <div className="absolute bottom-full right-0 mb-2 z-30 flex flex-col items-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowQuickSendCustomizer(false);
                    void onChangeQuickSendEmoji(null);
                  }}
                  className="ui-btn-secondary !min-h-7 !px-2.5 !py-1 text-xs border-[var(--border-elevated)] shadow-[var(--shadow-elevated)]"
                >
                  Reset to 👍
                </button>
                <Suspense fallback={null}>
                  <EmojiPickerPopover
                    onSelect={(emoji) => {
                      setShowQuickSendCustomizer(false);
                      void onChangeQuickSendEmoji(emoji);
                    }}
                    onClose={() => setShowQuickSendCustomizer(false)}
                    align="right"
                  />
                </Suspense>
              </div>
            )}
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                if (sending) return;
                setSending(true);
                void onSend(quickSendEmoji, undefined).finally(() => {
                  if (mountedRef.current) setSending(false);
                });
              }}
              onContextMenu={(e) => {
                if (!onChangeQuickSendEmoji) return;
                e.preventDefault();
                setShowQuickSendCustomizer((v) => !v);
              }}
              className="min-w-9 min-h-9 p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-control)] text-base leading-none hover:bg-[var(--bg-hover)] ui-focus-ring motion-safe:active:scale-[0.97] disabled:opacity-40 transition-all duration-150"
              aria-label={`Send quick ${quickSendEmoji} reaction`}
              title={
                onChangeQuickSendEmoji
                  ? `Send ${quickSendEmoji} (right-click to customize)`
                  : `Send ${quickSendEmoji}`
              }
            >
              {quickSendEmoji}
            </button>
          </div>
        ) : (
          <button
            type="submit"
            className="ui-btn-primary min-w-9 min-h-9 !p-2.5"
            aria-label="Send encrypted message"
            title="Send encrypted message"
          >
            <Send className="w-4 h-4" />
          </button>
        )}
      </form>

      {charState.show && (
        <p
          className={`mt-1 text-right text-xs tabular-nums font-medium ${
            charState.isOverLimit
              ? "text-[var(--status-alert-text)]"
              : "text-[var(--status-warning-text)]"
          }`}
          role="status"
        >
          {charState.isOverLimit
            ? `${Math.abs(charState.remaining)} characters over the suggested length`
            : `${charState.remaining} characters remaining`}
        </p>
      )}
    </div>
  );
}
