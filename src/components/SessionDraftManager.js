import React, { useCallback, useContext, useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { useMultiSchema } from "../schema/schemaContext";
import { Context } from "../App";
import { useSessionDraft } from "../hooks/useSessionDraft";
import useOCAExport from "../hooks/useOCAExport";
import DraftRestoreDialog from "./DraftRestoreDialog";

export default function SessionDraftManager() {
  const { schemaStates, currentSchemaId, ocaPackage } = useMultiSchema();
  const { currentPage } = useContext(Context);
  const { exportData } = useOCAExport();
  const [searchParams] = useSearchParams();

  // Opened from ContextHub's Write Schema or Edit flow, either as a popup (window.open, no
  // noopener — window.opener is set) or embedded in an iframe (window.parent !== window).
  // Either way, sync the in-progress schema back to it on every autosave tick instead of
  // a manual download/upload or an explicit one-shot save. The two cases are mutually
  // exclusive in practice (a popup's window.parent is itself; an iframe has no
  // window.opener), so preferring opener first is just a tiebreaker, not meaningful
  // precedence.
  const contextHubMode = searchParams.get("contexthub") === "true";
  const contextHubTarget = !contextHubMode
    ? null
    : window.opener || (window.parent !== window ? window.parent : null);

  const syncToContextHub = useCallback(async () => {
    if (!contextHubTarget) return;
    let failureMessage;
    try {
      const pkg = await exportData({
        download: false,
        onError: (message) => {
          failureMessage = message;
        }
      });
      if (!pkg) {
        // Most autosave ticks that hit this are silently ignored by ContextHub (it only
        // acts on SAVE_FAILED while waiting out a flush-before-close), so this is safe to
        // send on every failed tick, not just in response to REQUEST_SAVE.
        contextHubTarget.postMessage(
          { type: "SAVE_FAILED", message: failureMessage || "Could not save changes." },
          "*"
        );
        return;
      }
      contextHubTarget.postMessage({ type: "SCHEMA_SAVED", content: JSON.stringify(pkg) }, "*");
    } catch (err) {
      console.error("Auto-sync to ContextHub failed:", err);
      contextHubTarget.postMessage(
        { type: "SAVE_FAILED", message: err?.message || "Could not save changes." },
        "*"
      );
    }
  }, [contextHubTarget, exportData]);

  useSessionDraft({
    schemaStates,
    currentSchemaId,
    ocaPackage,
    currentPage,
    onAutoSave: syncToContextHub
  });

  // ContextHub's own "Done" button sends this right before it unmounts our iframe, so a
  // save made just before closing isn't lost waiting on the debounce above (which dies
  // with the iframe before its timer fires). Flushing here is a plain extra sync on the
  // same channel, so an older ContextHub build that never sends this is unaffected.
  useEffect(() => {
    if (!contextHubTarget) return;
    const handleRequestSave = (event) => {
      if (event.source !== contextHubTarget) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object" || msg.type !== "REQUEST_SAVE") return;
      syncToContextHub();
    };
    window.addEventListener("message", handleRequestSave);
    return () => window.removeEventListener("message", handleRequestSave);
  }, [contextHubTarget, syncToContextHub]);

  return <DraftRestoreDialog />;
}
