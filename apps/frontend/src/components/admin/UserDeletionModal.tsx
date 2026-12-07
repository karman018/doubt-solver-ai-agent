import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import type { UserDeletionPreview } from '@doubtsolver/shared';

interface Props {
  open: boolean;
  loadingPreview: boolean;
  previewError?: string;
  preview: UserDeletionPreview | null;
  isDeleting: boolean;
  deleteError?: string;
  deleteJobStatus?: 'pending' | 'completed' | 'failed';
  onClose: () => void;
  onConfirmDelete: (userId: string) => void;
}

export default function UserDeletionModal({
  open,
  loadingPreview,
  previewError,
  preview,
  isDeleting,
  deleteError,
  deleteJobStatus,
  onClose,
  onConfirmDelete,
}: Props) {
  const [ackChecked, setAckChecked] = useState(false);
  const [typedConfirm, setTypedConfirm] = useState('');

  useEffect(() => {
    if (open) {
      setAckChecked(false);
      setTypedConfirm('');
    }
  }, [open, preview?.userId]);

  if (!open) return null;

  const canConfirm =
    Boolean(preview) &&
    !loadingPreview &&
    !isDeleting &&
    ackChecked &&
    typedConfirm.trim().toUpperCase() === 'DELETE';

  const isFailedState = deleteJobStatus === 'failed' || Boolean(deleteError);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-user-modal-title"
      onClick={() => {
        if (!isDeleting) onClose();
      }}
    >
      <div
        className="bg-white rounded-2xl border border-gray-200 shadow-2xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-red-700">
            <AlertTriangle size={18} className="flex-shrink-0" />
            <h3 id="delete-user-modal-title" className="text-sm font-bold text-gray-900">
              Permanently Delete Account
            </h3>
          </div>
          <button
            type="button"
            disabled={isDeleting}
            onClick={onClose}
            aria-label="Close delete confirmation"
            className="p-1 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {loadingPreview ? (
          <div className="py-8 flex items-center justify-center gap-2 text-gray-500">
            <Loader2 size={16} className="animate-spin" />
            <span>Inspecting affected account records and storage files...</span>
          </div>
        ) : previewError ? (
          <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-red-700">{previewError}</div>
        ) : preview ? (
          <>
            <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-gray-900">{preview.fullName}</span>
                <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 font-semibold capitalize">
                  {preview.role}
                  {preview.classLevel ? ` · Class ${preview.classLevel}` : ''}
                </span>
              </div>
              {preview.email && <p className="text-gray-500">{preview.email}</p>}
            </div>

            <div className="space-y-1.5">
              <p className="font-semibold text-gray-800">Estimated Affected Records</p>
              {preview.role === 'student' ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="p-2 rounded-lg bg-red-50/60 border border-red-100">
                    <p className="text-[11px] text-gray-500">Conversations</p>
                    <p className="font-bold text-gray-900">{preview.affectedCounts.conversations}</p>
                  </div>
                  <div className="p-2 rounded-lg bg-red-50/60 border border-red-100">
                    <p className="text-[11px] text-gray-500">Messages</p>
                    <p className="font-bold text-gray-900">{preview.affectedCounts.messages}</p>
                  </div>
                  <div className="p-2 rounded-lg bg-red-50/60 border border-red-100">
                    <p className="text-[11px] text-gray-500">Storage Files</p>
                    <p className="font-bold text-gray-900">{preview.affectedCounts.storageObjects}</p>
                  </div>
                  <div className="p-2 rounded-lg bg-red-50/60 border border-red-100">
                    <p className="text-[11px] text-gray-500">Saved / Reports</p>
                    <p className="font-bold text-gray-900">
                      {preview.affectedCounts.savedAnswers +
                        preview.affectedCounts.feedbacks +
                        preview.affectedCounts.reportEvidences}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-100">
                    <p className="text-[11px] text-emerald-700">School Docs Reassigned</p>
                    <p className="font-bold text-emerald-950">
                      {preview.affectedCounts.schoolDocumentsToReassign}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-blue-50 border border-blue-100">
                    <p className="text-[11px] text-blue-700">Doc Reviews Cleared</p>
                    <p className="font-bold text-blue-950">
                      {preview.affectedCounts.schoolDocumentReviewsToClear}
                    </p>
                  </div>
                  <div className="p-2 rounded-lg bg-amber-50 border border-amber-100">
                    <p className="text-[11px] text-amber-800">Corrections Anonymized</p>
                    <p className="font-bold text-amber-950">
                      {preview.affectedCounts.correctionsToAnonymize}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="p-3 rounded-xl bg-red-50/70 border border-red-200 space-y-1.5">
              <p className="font-semibold text-red-900">Permanent Deletion Consequences</p>
              <ul className="list-disc pl-4 space-y-1 text-red-800">
                {preview.consequences.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>

            <p className="text-[11px] text-gray-500 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <span className="font-semibold text-gray-700">Backup &amp; Retention Notice: </span>
              {preview.retentionNote}
            </p>

            {isFailedState && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 space-y-1">
                <p className="font-semibold">
                  Deletion Status: {deleteJobStatus === 'pending' ? 'Pending' : 'Failed'}
                </p>
                <p>{deleteError || 'Cleanup interrupted before completion. Account remains locked.'}</p>
              </div>
            )}

            <div className="space-y-2.5 pt-1 border-t border-gray-100">
              <label className="flex items-start gap-2 cursor-pointer text-gray-700">
                <input
                  type="checkbox"
                  checked={ackChecked}
                  onChange={(e) => setAckChecked(e.target.checked)}
                  disabled={isDeleting}
                  className="mt-0.5 rounded border-gray-300"
                />
                <span>
                  I understand this permanently deletes <strong>{preview.fullName}</strong>&apos;s access and cannot be undone.
                  (Use Disable instead if you only want temporary suspension.)
                </span>
              </label>
              <div>
                <label className="block text-[11px] font-medium text-gray-700 mb-1">
                  Type <code className="px-1 py-0.5 bg-gray-100 rounded text-red-700 font-bold">DELETE</code> to confirm
                </label>
                <input
                  type="text"
                  value={typedConfirm}
                  onChange={(e) => setTypedConfirm(e.target.value)}
                  placeholder="Type DELETE"
                  disabled={isDeleting}
                  className="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200 font-medium disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canConfirm}
                onClick={() => onConfirmDelete(preview.userId)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 font-semibold disabled:opacity-50"
              >
                {isDeleting ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    Deleting...
                  </>
                ) : isFailedState ? (
                  <>
                    <RotateCcw size={13} />
                    Retry Permanent Delete
                  </>
                ) : (
                  <>
                    <Trash2 size={13} />
                    Confirm Permanent Delete
                  </>
                )}
              </button>
            </div>
          </>
        ) : (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 flex items-center gap-2">
            <CheckCircle size={15} />
            <span>Deletion completed.</span>
          </div>
        )}
      </div>
    </div>
  );
}
