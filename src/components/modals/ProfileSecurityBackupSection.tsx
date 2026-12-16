import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { copyTextWithFeedback } from "../../lib/formatting";
import { extractErrorMessage, tauriClient } from "../../lib/tauri-client";

interface ProfileSecurityBackupSectionProps {
  onRecoverySavePendingChange: (pending: boolean) => void;
}

export function ProfileSecurityBackupSection({
  onRecoverySavePendingChange,
}: ProfileSecurityBackupSectionProps) {
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwBusy, setPwBusy] = useState(false);
  const [recStatus, setRecStatus] = useState<{ has_recovery_key: boolean; updated_at: string | null } | null>(null);
  const [recPw, setRecPw] = useState("");
  const [generatedRecKey, setGeneratedRecKey] = useState<string | null>(null);
  const [recSavedChecked, setRecSavedChecked] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const [recMsg, setRecMsg] = useState<string | null>(null);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [copiedRecKey, setCopiedRecKey] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    tauriClient
      .authRecoveryKeyStatus()
      .then(setRecStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    onRecoverySavePendingChange(Boolean(generatedRecKey && !recSavedChecked));
  }, [generatedRecKey, recSavedChecked, onRecoverySavePendingChange]);

  return (
    <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] space-y-3">
      <div className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        Password &amp; Offline Recovery
      </div>

      <div className="space-y-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-default)] p-3">
        <div className="text-xs font-semibold">Change Password</div>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="password"
            value={curPw}
            onChange={(e) => setCurPw(e.target.value)}
            placeholder="Current password"
            className="ui-input px-2.5 py-1.5 text-xs"
          />
          <input
            type="password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            placeholder="New password (8+ chars)"
            className="ui-input px-2.5 py-1.5 text-xs"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--text-muted)]">
            {pwMsg ?? "Re-wraps your identity keys locally."}
          </span>
          <button
            type="button"
            disabled={pwBusy || !curPw || newPw.length < 8}
            onClick={async () => {
              setPwBusy(true);
              setPwMsg(null);
              try {
                await tauriClient.authChangePassword(curPw, newPw);
                setCurPw("");
                setNewPw("");
                setPwMsg("Password updated.");
              } catch (err) {
                setPwMsg(extractErrorMessage(err));
              } finally {
                setPwBusy(false);
              }
            }}
            className="ui-btn-primary !min-h-7 !px-3 !py-1 text-xs"
          >
            {pwBusy ? "Updating..." : "Update"}
          </button>
        </div>
      </div>

      <div className="space-y-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-default)] p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold">Offline Recovery Key</span>
          <span className="text-xs px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-default)]">
            {recStatus?.has_recovery_key ? "Configured" : "Not configured"}
          </span>
        </div>
        {generatedRecKey ? (
          <div className="space-y-2">
            <div className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-default)] font-mono text-xs select-all break-all">
              {generatedRecKey}
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <input
                  type="checkbox"
                  checked={recSavedChecked}
                  className="ui-focus-ring w-4 h-4 accent-[var(--accent-primary)] rounded"
                  onChange={(e) => setRecSavedChecked(e.target.checked)}
                />
                I have saved this key offline
              </label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void copyTextWithFeedback(generatedRecKey, () => {
                      setCopiedRecKey(true);
                      if (copyTimerRef.current !== null) {
                        window.clearTimeout(copyTimerRef.current);
                      }
                      copyTimerRef.current = window.setTimeout(() => {
                        setCopiedRecKey(false);
                        copyTimerRef.current = null;
                      }, 1500);
                    })
                  }
                  className="ui-btn-secondary !min-h-7 !px-2 !py-0.5 text-xs"
                >
                  {copiedRecKey ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[var(--status-online-text)]" />
                      Copied
                    </>
                  ) : (
                    "Copy"
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="ui-btn-secondary !min-h-7 !px-2 !py-0.5 text-xs"
                >
                  Print
                </button>
                <button
                  type="button"
                  disabled={!recSavedChecked}
                  onClick={() => {
                    if (copyTimerRef.current !== null) {
                      window.clearTimeout(copyTimerRef.current);
                      copyTimerRef.current = null;
                    }
                    setCopiedRecKey(false);
                    setGeneratedRecKey(null);
                    setRecSavedChecked(false);
                  }}
                  className="ui-btn-primary !min-h-7 !px-2.5 !py-0.5 text-xs"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <input
                type="password"
                value={recPw}
                onChange={(e) => setRecPw(e.target.value)}
                placeholder="Current password to generate"
                className="ui-input flex-1 px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={recBusy || !recPw}
                onClick={async () => {
                  if (recStatus?.has_recovery_key && !confirmRegenerate) {
                    setConfirmRegenerate(true);
                    return;
                  }
                  setRecBusy(true);
                  setRecMsg(null);
                  try {
                    const res = await tauriClient.authGenerateRecoveryKey(recPw);
                    setRecPw("");
                    setConfirmRegenerate(false);
                    setGeneratedRecKey(res.recovery_key);
                    setRecSavedChecked(false);
                    setRecStatus({ has_recovery_key: true, updated_at: res.updated_at });
                  } catch (err) {
                    setRecMsg(extractErrorMessage(err));
                  } finally {
                    setRecBusy(false);
                  }
                }}
                className="ui-btn-secondary !min-h-8 !px-2.5 !py-1 text-xs shrink-0"
              >
                {recBusy
                  ? "Generating..."
                  : confirmRegenerate
                  ? "Confirm Regenerate"
                  : recStatus?.has_recovery_key
                  ? "Regenerate"
                  : "Generate"}
              </button>
              {confirmRegenerate && (
                <button
                  type="button"
                  onClick={() => setConfirmRegenerate(false)}
                  className="ui-btn-secondary !min-h-8 !px-2.5 !py-1 text-xs shrink-0"
                >
                  Cancel
                </button>
              )}
            </div>
            {confirmRegenerate && (
              <p className="text-xs text-[var(--status-warning-text)]">
                Generating a new recovery key will permanently invalidate your previous key.
              </p>
            )}
            {recMsg && <p className="text-xs text-[var(--status-alert-text)]">{recMsg}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
