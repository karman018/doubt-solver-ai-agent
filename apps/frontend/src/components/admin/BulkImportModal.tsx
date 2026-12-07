import { ChangeEvent, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  Printer,
  RefreshCw,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import {
  getDefaultAcademicYear,
  type BulkCredentialSlip,
  type BulkImportDuplicateMode,
  type BulkImportJob,
  type BulkImportTargetRole,
} from '@doubtsolver/shared';
import { adminApi } from '../../services/api';

interface Props {
  open: boolean;
  targetRole: BulkImportTargetRole;
  defaultAcademicYear: string;
  initialJob?: BulkImportJob | null;
  onClose: () => void;
  onJobUpdated: () => void;
}

function downloadBlobFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function BulkImportModal({
  open,
  targetRole,
  defaultAcademicYear,
  initialJob,
  onClose,
  onJobUpdated,
}: Props) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<BulkImportDuplicateMode>('skip_existing');
  const [academicYear, setAcademicYear] = useState(defaultAcademicYear || getDefaultAcademicYear());
  const [job, setJob] = useState<BulkImportJob | null>(initialJob || null);
  const [slip, setSlip] = useState<BulkCredentialSlip | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!open) {
      setSlip(null);
      return;
    }
    setJob(initialJob || null);
    setSelectedFile(null);
    setError('');
    setNotice('');
    setSlip(null);
    setAcademicYear(defaultAcademicYear || getDefaultAcademicYear());
  }, [open, initialJob, targetRole, defaultAcademicYear]);

  // Poll durable job status while running in background batches
  useEffect(() => {
    if (!open || !job || (job.status !== 'processing' && job.status !== 'queued')) return;
    const timer = setInterval(async () => {
      try {
        const res = await adminApi.getImportJob(job.id);
        const updated = res.data?.data as BulkImportJob | undefined;
        if (updated) {
          setJob(updated);
          if (updated.status !== 'processing' && updated.status !== 'queued') {
            onJobUpdated();
          }
        }
      } catch {
        /* Retry next tick */
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [open, job?.id, job?.status, onJobUpdated]);

  if (!open) return null;

  const roleLabel = targetRole === 'student' ? 'Students' : 'Teachers';

  async function handleDownloadTemplate(format: 'csv' | 'xlsx') {
    setError('');
    try {
      const res = await adminApi.downloadTemplate(
        targetRole === 'student' ? 'students' : 'teachers',
        format
      );
      downloadBlobFile(res.data as Blob, `doubtsolver-${targetRole}s-template.${format}`);
    } catch {
      setError(`Could not download ${format.toUpperCase()} template.`);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const low = file.name.toLowerCase();
    if (!low.endsWith('.csv') && !low.endsWith('.xlsx')) {
      setError('Please upload a .csv or .xlsx spreadsheet file.');
      e.target.value = '';
      return;
    }
    setError('');
    setSelectedFile(file);
  }

  async function handlePreview() {
    if (!selectedFile) {
      setError('Please choose a CSV or Excel (.xlsx) file first.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('targetRole', targetRole);
      formData.append('duplicateMode', duplicateMode);
      formData.append('academicYear', academicYear);
      const res = await adminApi.previewImport(formData);
      setJob(res.data.data as BulkImportJob);
      onJobUpdated();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Failed to parse and validate spreadsheet.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExecute() {
    if (!job) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await adminApi.executeImport(job.id, duplicateMode);
      setJob(res.data.data as BulkImportJob);
      onJobUpdated();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Failed to start bulk import.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRetryFailed() {
    if (!job) return;
    setBusy(true);
    setError('');
    try {
      const res = await adminApi.retryImport(job.id);
      setJob(res.data.data as BulkImportJob);
      onJobUpdated();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Failed to retry failed rows.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadErrorReport() {
    if (!job) return;
    setError('');
    try {
      const res = await adminApi.downloadImportErrorReport(job.id);
      downloadBlobFile(res.data as Blob, `import-error-report-${job.id.slice(0, 8)}.csv`);
    } catch {
      setError('Could not download row-level error report.');
    }
  }

  async function handleRevealSlip(explicitSlipId?: string) {
    const id = explicitSlipId || job?.credentialSlipId;
    if (!id) return;
    setBusy(true);
    setError('');
    try {
      const res = await adminApi.revealCredentialSlip(id);
      setSlip(res.data.data as BulkCredentialSlip);
      onJobUpdated();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Could not reveal onboarding slip.');
    } finally {
      setBusy(false);
    }
  }

  async function handleReissueCredentials() {
    if (!job) return;
    setBusy(true);
    setError('');
    try {
      const res = await adminApi.reissueImportCredentials(job.id);
      const newSlipId = res.data?.data?.slipId as string | undefined;
      if (newSlipId) {
        await handleRevealSlip(newSlipId);
        setNotice('Fresh one-time onboarding credentials issued for pending first-login users.');
      }
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Could not reissue onboarding credentials.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <FileSpreadsheet size={18} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-gray-900">Bulk Import {roleLabel}</h2>
              <p className="text-xs text-gray-500">
                Upload CSV or Excel (.xlsx), validate every row before creating accounts
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSlip(null);
              onClose();
            }}
            className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 text-xs">
          {error && (
            <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 rounded-xl p-3">
              <AlertCircle size={15} className="mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="flex items-start gap-2 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl p-3">
              <CheckCircle2 size={15} className="mt-0.5 flex-shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {/* Templates + Upload Form */}
          {!job && (
            <div className="space-y-4">
              <div className="bg-gray-50 border border-gray-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-gray-900">1. Download Spreadsheet Template</p>
                  <p className="text-gray-500">
                    {targetRole === 'student'
                      ? 'Required: admission_number, full_name, class (11/12). Email optional (auto-issues school login ID).'
                      : 'Required: full_name, email or login_id, assigned_subjects, assigned_classes.'}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleDownloadTemplate('csv')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg font-medium text-gray-700 hover:bg-gray-100"
                  >
                    <Download size={13} />
                    CSV Template
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadTemplate('xlsx')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg font-medium text-gray-700 hover:bg-gray-100"
                  >
                    <Download size={13} />
                    Excel (.xlsx) Template
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-gray-700 mb-1">Academic Year</label>
                  <input
                    type="text"
                    value={academicYear}
                    onChange={(e) => setAcademicYear(e.target.value)}
                    placeholder={getDefaultAcademicYear()}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-medium text-gray-700 mb-1">Existing Account Handling</label>
                  <select
                    value={duplicateMode}
                    onChange={(e) => setDuplicateMode(e.target.value as BulkImportDuplicateMode)}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white"
                  >
                    <option value="skip_existing">Skip existing &amp; create new only</option>
                    <option value="create_only">Strict new accounts only</option>
                    <option value="update_permitted">
                      Update permitted fields on existing (no password/role changes)
                    </option>
                  </select>
                </div>
              </div>

              <div className="border-2 border-dashed border-gray-200 rounded-xl p-5 text-center space-y-2">
                <Upload size={22} className="mx-auto text-blue-500" />
                <p className="font-medium text-gray-800">
                  Choose CSV or Excel (.xlsx) file (up to 10,000 rows)
                </p>
                <input
                  type="file"
                  accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={handleFileChange}
                  className="mx-auto block text-xs text-gray-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-blue-50 file:text-blue-700 file:font-medium"
                />
                {selectedFile && (
                  <p className="text-blue-700 font-semibold">
                    Selected: {selectedFile.name} ({Math.max(1, Math.round(selectedFile.size / 1024))} KB)
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!selectedFile || busy}
                  onClick={handlePreview}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-50"
                >
                  {busy && <Loader2 size={14} className="animate-spin" />}
                  Preview &amp; Validate
                </button>
              </div>
            </div>
          )}

          {/* Validation Preview / Active Job / Completed View */}
          {job && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">
                <div>
                  <p className="font-semibold text-gray-900">
                    {job.fileName} <span className="uppercase text-gray-400">({job.fileFormat})</span>
                  </p>
                  <p className="text-gray-500">
                    Status: <span className="font-semibold capitalize text-gray-800">{job.status.replace(/_/g, ' ')}</span>
                    {' · '}Mode: <span className="font-medium">{job.duplicateMode.replace(/_/g, ' ')}</span>
                  </p>
                </div>
                {(job.invalidRows > 0 || job.duplicateRows > 0 || job.failedCount > 0) && (
                  <button
                    type="button"
                    onClick={handleDownloadErrorReport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 font-medium"
                  >
                    <Download size={13} />
                    Download Error Report (CSV)
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center">
                {[
                  { label: 'Total', val: job.totalRows, cls: 'bg-gray-50 text-gray-900' },
                  { label: 'Valid', val: job.validRows, cls: 'bg-emerald-50 text-emerald-800' },
                  { label: 'Est. New', val: job.estimatedNew, cls: 'bg-blue-50 text-blue-800' },
                  { label: 'Existing', val: job.existingRows, cls: 'bg-amber-50 text-amber-800' },
                  { label: 'Duplicates', val: job.duplicateRows, cls: 'bg-orange-50 text-orange-800' },
                  { label: 'Invalid', val: job.invalidRows, cls: 'bg-red-50 text-red-800' },
                ].map((c) => (
                  <div key={c.label} className={`rounded-xl p-2.5 ${c.cls}`}>
                    <p className="text-base font-bold">{c.val}</p>
                    <p className="text-[11px]">{c.label}</p>
                  </div>
                ))}
              </div>

              {job.status !== 'preview' && (
                <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-blue-950">
                      Processed {job.processedRows} / {job.totalRows}
                    </span>
                    <span className="text-blue-900">
                      Created: <strong>{job.createdCount}</strong> · Updated:{' '}
                      <strong>{job.updatedCount}</strong> · Skipped: <strong>{job.skippedCount}</strong> ·
                      Failed: <strong>{job.failedCount}</strong>
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-blue-100 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all"
                      style={{
                        width: `${job.totalRows > 0 ? Math.min(100, Math.round((job.processedRows / job.totalRows) * 100)) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* One-Time Credential Slip Panel */}
              {slip && (
                <div
                  data-testid="one-time-credential-slip"
                  className="bg-amber-50/70 border border-amber-300 rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-amber-950 flex items-center gap-1.5">
                        <ShieldAlert size={15} />
                        One-Time Offline Onboarding Credentials ({slip.count})
                      </p>
                      <p className="text-[11px] text-amber-900">{slip.warning}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 font-medium hover:bg-amber-100"
                    >
                      <Printer size={13} />
                      Print Slips
                    </button>
                  </div>
                  <div className="max-h-56 overflow-y-auto bg-white border border-amber-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-gray-50 border-b border-gray-200">
                        <tr>
                          <th className="p-2">Name</th>
                          <th className="p-2">Login ID / Email</th>
                          <th className="p-2">Class</th>
                          <th className="p-2">Temp Password</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {slip.entries.map((e) => (
                          <tr key={e.userId}>
                            <td className="p-2 font-medium text-gray-900">{e.fullName}</td>
                            <td className="p-2 font-mono text-blue-700">{e.loginIdentifier}</td>
                            <td className="p-2 text-gray-600">
                              {e.classLevel ? `${e.classLevel}${e.section ? `-${e.section}` : ''}` : e.role}
                            </td>
                            <td className="p-2 font-mono font-semibold text-gray-900">
                              {e.temporaryPassword}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Row Preview Table */}
              {job.sampleRows && job.sampleRows.length > 0 && (
                <div className="border border-gray-200 rounded-xl overflow-hidden">
                  <div className="max-h-52 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="bg-gray-50 border-b border-gray-200 sticky top-0">
                        <tr>
                          <th className="p-2">Row</th>
                          <th className="p-2">Name</th>
                          <th className="p-2">Identifier / Email</th>
                          <th className="p-2">Status</th>
                          <th className="p-2">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {job.sampleRows.map((r) => (
                          <tr key={r.id}>
                            <td className="p-2 text-gray-500">#{r.rowNumber}</td>
                            <td className="p-2 font-medium text-gray-900">{r.fullName || '—'}</td>
                            <td className="p-2 text-gray-600 font-mono">
                              {r.loginIdentifier || r.email || r.admissionNumber || '—'}
                            </td>
                            <td className="p-2">
                              <span
                                className={`px-2 py-0.5 rounded-full font-medium ${
                                  r.rowStatus === 'created' || r.rowStatus === 'valid_new'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : r.rowStatus === 'invalid' || r.rowStatus === 'failed'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {r.rowStatus}
                              </span>
                            </td>
                            <td className="p-2 text-red-700">
                              {[...r.validationErrors, r.errorMessage].filter(Boolean).join('; ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap justify-between items-center gap-2 pt-2">
                <div className="flex flex-wrap gap-2">
                  {job.status === 'preview' && (
                    <button
                      type="button"
                      onClick={() => setJob(null)}
                      className="px-3 py-2 rounded-xl bg-gray-100 text-gray-700 font-medium"
                    >
                      Upload Different File
                    </button>
                  )}
                  {job.hasCredentialSlip && !slip && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRevealSlip()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-600 text-white font-medium hover:bg-amber-700"
                    >
                      <KeyRound size={13} />
                      Reveal One-Time Onboarding Slips
                    </button>
                  )}
                  {(job.status === 'completed' || job.status === 'completed_with_errors') &&
                    job.createdCount > 0 &&
                    !job.hasCredentialSlip && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleReissueCredentials}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 font-medium hover:bg-amber-100"
                      >
                        <KeyRound size={13} />
                        Reissue Temporary Credentials
                      </button>
                    )}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 font-medium"
                  >
                    Close
                  </button>
                  {job.status === 'preview' && (
                    <button
                      type="button"
                      disabled={busy || job.validRows === 0}
                      onClick={handleExecute}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-50"
                    >
                      {busy && <Loader2 size={14} className="animate-spin" />}
                      Start Import ({job.estimatedNew} new
                      {duplicateMode === 'update_permitted' && job.existingRows > 0
                        ? ` + ${job.existingRows} updates`
                        : ''}
                      )
                    </button>
                  )}
                  {(job.status === 'completed_with_errors' || job.status === 'failed') &&
                    job.failedCount > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleRetryFailed}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-50"
                      >
                        <RefreshCw size={13} />
                        Retry Failed Only ({job.failedCount})
                      </button>
                    )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
