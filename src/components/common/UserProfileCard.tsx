import { useEffect, useRef, useState } from "react";

export interface ProfilePreviewTarget {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface AnchorRectLike {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

const CARD_WIDTH = 240;
const CARD_HEIGHT = 88;
const VIEWPORT_MARGIN = 12;

export function computeProfileCardPosition(
  anchorRect: AnchorRectLike,
  viewportWidth: number,
  viewportHeight: number,
  cardWidth = CARD_WIDTH,
  cardHeight = CARD_HEIGHT
): { top: number; left: number } {
  const gap = 8;
  let left = anchorRect.right + gap;
  if (left + cardWidth + VIEWPORT_MARGIN > viewportWidth) {
    left = anchorRect.left - cardWidth - gap;
  }
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - cardWidth - VIEWPORT_MARGIN);
  left = Math.max(VIEWPORT_MARGIN, Math.min(left, maxLeft));

  const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - cardHeight - VIEWPORT_MARGIN);
  const top = Math.max(VIEWPORT_MARGIN, Math.min(anchorRect.top, maxTop));

  return { top, left };
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return (name.trim().slice(0, 2) || "?").toUpperCase();
}

interface UserProfileCardProps {
  user: ProfilePreviewTarget;
  currentUserId: string;
  anchorRect: AnchorRectLike;
  onClose: () => void;
}

export function UserProfileCard({
  user,
  currentUserId,
  anchorRect,
  onClose,
}: UserProfileCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user.userId, user.avatarUrl]);

  useEffect(() => {
    if (user.userId === currentUserId) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof Node && cardRef.current?.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest("[data-profile-preview-trigger='true']")) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onClose);
    };
  }, [user.userId, currentUserId, onClose]);

  if (user.userId === currentUserId) {
    return null;
  }

  const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const { top, left } = computeProfileCardPosition(anchorRect, vw, vh);
  const effectiveDisplayName = user.displayName.trim() || user.username;

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`Profile preview for ${effectiveDisplayName}`}
      style={{ top, left, width: CARD_WIDTH }}
      className="fixed z-40 rounded-xl border border-[var(--border-elevated)] bg-[var(--bg-surface-elevated)] p-3 shadow-[var(--shadow-elevated)] flex items-center gap-3"
    >
      {user.avatarUrl && !avatarFailed ? (
        <img
          src={user.avatarUrl}
          alt={effectiveDisplayName}
          decoding="async"
          onError={() => setAvatarFailed(true)}
          className="w-12 h-12 rounded-full object-cover shrink-0 border border-[var(--border-default)]"
        />
      ) : (
        <div
          aria-hidden="true"
          className="w-12 h-12 rounded-full bg-[var(--accent-primary)]/18 text-[var(--accent-text)] text-sm font-semibold flex items-center justify-center shrink-0"
        >
          {getInitials(effectiveDisplayName)}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-[var(--text-primary)] truncate">
          {effectiveDisplayName}
        </p>
        <p className="text-xs text-[var(--text-muted)] truncate">
          @{user.username}
        </p>
      </div>
    </div>
  );
}
