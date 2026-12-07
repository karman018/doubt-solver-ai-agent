import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, ShieldAlert, Trash2, X } from 'lucide-react';

export interface BulkDeletePreviewData {
  totalSelected: number;
  studentCount: number;
  teacherCount: number;
  sampleUsers: Array<{
    id: string;
    fullName: string;
    role: string;
    classLevel?: number;
    admissionNumber?: string;
  }>;
  affectedCategories: string[];
  requiredConfirmationText: string;
}

interface Props {
  open: boolean;
  loading: boolean;
  executing: boolean;
  preview: BulkDeletePreviewData | null;
  error?: string;
  onClose: () => void;
  onConfirm: (confirmText: string) => void;
}

export default function BulkDeleteModal({
  open,
  loading,
  executing,
  preview,
  error,
  onClose,
  onConfirm,
}: Props) {
  const [typedText, setTypedText] = useState('');

  useEffect(() => {
    if (!open) setTypedText('');
  }, [open, preview?.totalSelected]);

  if (!open) return null;

  const expected = preview?.requiredConfirmationText || '';
  const matches = expected !== '' && typedText.trim().toUpperCase() === expected.toUpperCase();

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between bg-red-50/70">
          <div className="flex items-center gap-2.5 text-red-800">
            <AlertTriangle size={18} />
            <h2 className="text-sm font-bold">Bulk Permanent Account Deletion</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-gray-500 hover:bg-white"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs">
          {loading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-gray-500">
              <Loader2 size={16} className="animate-spin" />
              Validating selected accounts and impact...
            </div>
          ) : preview ? (
            <>
              <div className="bg-red-50 border border-red-200 rounded-xl p-3 space-y-1 text-red-900">
                <p className="font-bold">
                  {preview.totalSelected} account(s) selected ({preview.studentCount} students,{' '}
                  {preview.teacherCount} teachers)
                </p>
                <p className="text-[11px]">
                  This permanently deletes active user accounts and cannot be undone. School administrators
                  and your own admin account are automatically protected.
                </p>
              </div>

              <div className="space-y-1.5">
                <p className="font-semibold text-gray-800">Affected Data Categories</p>
                <ul className="space-y-1 text-gray-600 list-disc pl-4">
                  {preview.affectedCategories.map((cat) => (
                    <li key={cat}>{cat}</li>
                  ))}
                </ul>
              </div>

              {preview.sampleUsers.length > 0 && (
                <div className="space-y-1">
                  <p className="font-semibold text-gray-800">Sample Selected Accounts</p>
                  <div className="flex flex-wrap gap-1.5">
                    {preview.sampleUsers.map((u) => (
                      <span
                        key={u.id}
                        className="px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 font-medium"
                      >
                        {u.fullName} ({u.role})
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                <label className="block font-semibold text-gray-800 flex items-center gap-1.5">
                  <ShieldAlert size={14} className="text-red-600" />
                  Type <span className="font-mono text-red-700">{expected}</span> to confirm:
                </label>
                <input
                  type="text"
                  value={typedText}
                  onChange={(e) => setTypedText(e.target.value)}
                  placeholder={expected}
                  className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-mono"
                />
              </div>

              {error && (
                <p className="text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={executing}
                  className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!matches || executing}
                  onClick={() => onConfirm(typedText)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 text-white font-medium hover:bg-red-700 disabled:opacity-50"
                >
                  {executing ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Trash2 size={14} />
                  )}
                  Permanently Delete {preview.totalSelected} Account(s)
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
