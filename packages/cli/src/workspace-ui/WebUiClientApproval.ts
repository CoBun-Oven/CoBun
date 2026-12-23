import type { WorkspaceApi } from "./WebUiClientTransport.js";
import type { WebUiApprovalSnapshot } from "../workspace-protocol/Snapshots.js";

interface ApprovalCopy {
  approvalRequired: string;
  approvalOwner: string;
  approvalApproved: string;
  approvalDenied: string;
  keepChange: string;
  revertChange: string;
  reviewSent: string;
  allowOnce: string;
  denyOnce: string;
}

interface ApprovalElements {
  approvalPanel: HTMLElement;
  approvalTitle: HTMLElement;
  approvalReason: HTMLElement;
  approvalDetails: HTMLElement;
  approvalPreview: HTMLElement;
  denyApprovalButton: HTMLButtonElement;
  approveApprovalButton: HTMLButtonElement;
}

interface ApprovalState {
  pendingApproval: WebUiApprovalSnapshot | null;
  approvalSubmitting: string | null;
  sessionChanging?: boolean;
  ready: boolean;
}

interface ApprovalRuntime {
  copy: ApprovalCopy;
  elements: ApprovalElements;
  state: ApprovalState;
  api: WorkspaceApi;
  showToast: (message: string, tone?: string) => void;
  reconcileStatus: () => Promise<void>;
  revealApproval: () => void;
  placePreview: (approval: WebUiApprovalSnapshot | null) => void;
}

/** Typed browser factory for approval rendering and decisions. */
export function createApprovalController(runtime: ApprovalRuntime) {
  const {
    copy,
    elements,
    state,
    api,
    showToast,
    reconcileStatus,
    revealApproval,
    placePreview,
  } = runtime;

  function renderPendingApproval(
    approval: WebUiApprovalSnapshot | null | undefined,
  ): void {
    const newRequest = Boolean(
      approval?.id && approval.id !== state.pendingApproval?.id,
    );
    const changedPreview = newRequest || state.pendingApproval?.media !== approval?.media
      || state.pendingApproval?.preview !== approval?.preview;
    state.pendingApproval = approval?.id ? approval : null;
    placePreview(state.pendingApproval);
    const visible = Boolean(state.pendingApproval);
    elements.approvalPanel.hidden = !visible;
    if (!state.pendingApproval) {
      elements.approvalTitle.textContent = "";
      elements.approvalReason.textContent = "";
      elements.approvalPreview.textContent = "";
      elements.approvalPreview.hidden = true;
      state.approvalSubmitting = null;
      return;
    }
    if (newRequest) state.approvalSubmitting = null;
    const change = state.pendingApproval.kind === "change";
    elements.approveApprovalButton.textContent = change ? copy.keepChange : copy.allowOnce;
    elements.denyApprovalButton.textContent = change ? copy.revertChange : copy.denyOnce;
    elements.approvalTitle.textContent = state.pendingApproval.title || copy.approvalRequired;
    const approvalOwner = state.pendingApproval.agentRole || state.pendingApproval.agentId || "";
    elements.approvalReason.textContent = [
      approvalOwner ? `${copy.approvalOwner} ${approvalOwner}` : "",
      state.pendingApproval.reason || "",
    ]
      .filter(Boolean)
      .join(" · ");
    const preview = String(state.pendingApproval.preview || "");
    if (changedPreview) {
      elements.approvalDetails.scrollTop = 0;
      elements.approvalPreview.replaceChildren();
    }
    if (changedPreview && preview) {
      const media = state.pendingApproval.media;
      for (const [i, line] of preview.split("\n").entries()) {
        const row = document.createElement("span");
        row.className = "approval-preview-line";
        if (media) {
          if (i === 0) row.classList.add("approval-media-caption");
        } else if (line.startsWith("+") && !line.startsWith("+++")) {
          row.classList.add("is-added");
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          row.classList.add("is-deleted");
        } else if (line.startsWith("@@")) {
          row.classList.add("is-hunk");
        }
        row.textContent = line || " ";
        elements.approvalPreview.append(row);
      }
    }
    elements.approvalPreview.hidden = !preview;
    elements.denyApprovalButton.disabled = !state.ready
      || Boolean(state.sessionChanging || state.approvalSubmitting);
    elements.approveApprovalButton.disabled = !state.ready
      || Boolean(state.sessionChanging || state.approvalSubmitting);
    if (newRequest) revealApproval();
  }

  async function respondToApproval(approved: boolean): Promise<void> {
    const approval = state.pendingApproval;
    if (!approval || !state.ready || state.sessionChanging || state.approvalSubmitting) return;
    state.approvalSubmitting = approval.id;
    renderPendingApproval(approval);
    try {
      await api("decision", {
        json: { id: approval.id, approved: Boolean(approved) },
      });
      showToast(
        approval.kind === "change"
          ? copy.reviewSent
          : approved
          ? copy.approvalApproved
          : copy.approvalDenied,
        approved ? "success" : "warning",
      );
      if (state.pendingApproval?.id === approval.id) renderPendingApproval(null);
      void reconcileStatus();
    } catch (error: unknown) {
      if (state.pendingApproval?.id === approval.id) {
        state.approvalSubmitting = null;
        renderPendingApproval(approval);
      }
      showToast(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    }
  }

  return { renderPendingApproval, respondToApproval };
}

/** Track the actual scroll region. Nested dialogs and the composer can obscure laid-out buttons. */
export function bindApprovalLayout(
  {
    approvalDetails: details,
    approvalReason: reason,
    approvalPreview: preview,
    approvalTitle: title,
    approveApprovalButton: allow,
  }: ApprovalElements,
) {
  function sync() {
    const remaining = details.scrollHeight - details.clientHeight;
    details.classList.toggle("has-more", remaining - details.scrollTop > 1);
    details.classList.toggle("has-before", details.scrollTop > 1);
    const focusable = remaining > 1;
    if (details.tabIndex !== (focusable ? 0 : -1)) details.tabIndex = focusable ? 0 : -1;
  }
  details.addEventListener("scroll", sync, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(sync);
    for (const node of [details, reason, preview]) observer.observe(node);
  }
  function visible(element: HTMLElement) {
    const rect = element.getBoundingClientRect();
    return rect.height > 0 && rect.width > 0 && element.contains(
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
    );
  }
  return () => {
    return visible(title) && visible(allow) && (!details.scrollHeight || visible(details));
  };
}

/** Inline approval rendering and authenticated decision handling. */
export const WEB_UI_CLIENT_APPROVAL_SCRIPT =
  `  const approvalVisible = (${bindApprovalLayout.toString()})(elements);\n  const { renderPendingApproval, respondToApproval } = `
  + `(${createApprovalController.toString()})({ copy, elements, state, api, showToast, reconcileStatus, revealApproval: () => {
    if (state.stickToBottom && !elements.conversation.inert) scrollToBottom(false);
  }, placePreview: (approval) => {
    renderTurnStatus();
    for (const card of elements.messages.querySelectorAll('.tool-card.is-running')) {
      syncToolApproval(card);
    }
    elements.approvalPanel.dataset.media = approval?.media || '';
    const isChange = approval?.kind === 'change';
    const hasDiff = Boolean(isChange && approval.preview);
    const slot = hasDiff ? byId('approvalDiffSlot') : byId('approvalInlinePreview');
    if (elements.approvalPreview.parentNode !== slot) slot.append(elements.approvalPreview);
    elements.approvalPreview.tabIndex = hasDiff ? 0 : -1;
    elements.approvalPreview.setAttribute('aria-labelledby', hasDiff ? 'approvalDiffTitle' : 'approvalTitle');
    elements.approvalDiffButton.hidden = !hasDiff;
    byId('approvalDiffDetail').hidden = !hasDiff;
    byId('approvalDiffTitle').textContent = hasDiff ? approval.title : '';
    const label = isChange ? copy.fileReview : copy.approvalRequired;
    if (elements.approvalEyebrow.textContent !== label) elements.approvalEyebrow.textContent = label;
    elements.jumpApproval.hidden = !approval;
  } });

  // Only an unmodified, deliberate Return on the visible generation request may approve a charge.
  function confirmGeneration(event) {
    const request = state.pendingApproval;
    if (event.key !== 'Enter' || event.defaultPrevented || event.shiftKey || event.metaKey ||
        event.altKey || event.ctrlKey || !request?.toolCallId || request.kind !== 'tool' ||
        elements.prompt.value || state.attachments.length || elements.approvalPanel.hidden ||
        !elements.approveApprovalButton.getClientRects().length || elements.approvalPanel.closest('[inert]') ||
        !Array.from(elements.messages.querySelectorAll('.tool-card.is-running[data-media-request]'))
          .some(card => card.dataset.toolId === request.toolCallId)) return false;
    event.preventDefault();
    if (!event.repeat) {
      if (approvalVisible()) void respondToApproval(true);
      else focusPendingApproval();
    }
    return true;
  }
  onShortcutKeydown(document, event => {
    if (event.target === document.body || event.target === elements.approvalPanel) confirmGeneration(event);
  });\n\n`;
