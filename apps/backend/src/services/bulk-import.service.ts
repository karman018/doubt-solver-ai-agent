import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import { v4 as uuidv4 } from 'uuid';
import {
  SUBJECTS,
  getDefaultAcademicYear,
  type BulkImportDuplicateMode,
  type BulkImportJob,
  type BulkImportJobStatus,
  type BulkImportRowStatus,
  type BulkImportRowSummary,
  type BulkImportTargetRole,
  type OneTimeCredentialEntry,
} from '@doubtsolver/shared';
import { isDemoMode, supabase } from '../db/client';
import { demoStore, type DemoImportRowRecord, type DemoManagedUser } from '../demo/data';
import { recordAuditLog } from './audit.service';
import {
  credentialSlipService,
  generateStrongTemporaryPassword,
} from './credential-slip.service';

export const MAX_IMPORT_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_IMPORT_ROWS = 10_000;
const BATCH_SIZE = 25;
const ROW_INSERT_CHUNK = 500;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_SUBJECT_BY_LOWER = new Map<string, string>(
  SUBJECTS.map((s) => [s.toLowerCase(), s])
);

const activeJobWorkers = new Map<string, Promise<void>>();
const jobSlipIds = new Map<string, string>(); // jobId -> latest ephemeral slipId (in RAM only)

export class BulkImportError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'BulkImportError';
    this.statusCode = statusCode;
  }
}

export interface ParsedSpreadsheet {
  format: 'csv' | 'xlsx';
  headers: string[];
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
}

function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s/-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

const STUDENT_HEADER_ALIASES: Record<string, string> = {
  admission_number: 'admission_number',
  admission_no: 'admission_number',
  adm_no: 'admission_number',
  student_id: 'admission_number',
  roll_id: 'admission_number',
  full_name: 'full_name',
  name: 'full_name',
  student_name: 'full_name',
  class: 'class',
  class_level: 'class',
  std: 'class',
  grade: 'class',
  section: 'section',
  batch: 'section',
  division: 'section',
  email: 'email',
  email_address: 'email',
  guardian_contact: 'guardian_contact',
  parent_contact: 'guardian_contact',
  guardian_phone: 'guardian_contact',
  academic_year: 'academic_year',
  year: 'academic_year',
  role: 'role',
  school_id: 'school_id',
};

const TEACHER_HEADER_ALIASES: Record<string, string> = {
  full_name: 'full_name',
  name: 'full_name',
  teacher_name: 'full_name',
  email: 'email',
  email_address: 'email',
  login_id: 'login_id',
  school_login_id: 'login_id',
  staff_id: 'login_id',
  employee_id: 'login_id',
  assigned_subjects: 'assigned_subjects',
  subjects: 'assigned_subjects',
  subject: 'assigned_subjects',
  assigned_classes: 'assigned_classes',
  classes: 'assigned_classes',
  class: 'assigned_classes',
  section: 'section',
  batch: 'section',
  academic_year: 'academic_year',
  role: 'role',
  school_id: 'school_id',
};

function parseCsvRows(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function extractExcelCellText(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object') {
    if ('text' in val && typeof val.text === 'string') return val.text;
    if ('result' in val && val.result !== undefined) return String(val.result);
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || '').join('');
    }
  }
  return '';
}

export async function parseSpreadsheetBuffer(
  buffer: Buffer,
  fileName: string,
  mimeType?: string
): Promise<ParsedSpreadsheet> {
  if (!buffer || buffer.length === 0) {
    throw new BulkImportError('Uploaded spreadsheet is empty.', 400);
  }
  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new BulkImportError('Spreadsheet exceeds maximum 15 MB size limit.', 413);
  }

  const lowerName = fileName.toLowerCase();
  const isXlsx =
    lowerName.endsWith('.xlsx') ||
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const isCsv = lowerName.endsWith('.csv') || mimeType === 'text/csv';

  if (!isXlsx && !isCsv) {
    throw new BulkImportError('Unsupported file format. Please upload a .csv or .xlsx file.', 400);
  }

  let rawRows: string[][] = [];
  if (isCsv) {
    rawRows = parseCsvRows(buffer.toString('utf8'));
  } else {
    try {
      const workbook = new ExcelJS.Workbook();
      // Pass Node Buffer into ExcelJS safely without Buffer<ArrayBufferLike> type clash across @types/node 22+
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      const sheet = workbook.worksheets[0];
      if (!sheet) {
        throw new BulkImportError('Excel workbook has no worksheets.', 400);
      }
      sheet.eachRow({ includeEmpty: false }, (excelRow) => {
        const vals: string[] = [];
        const maxCol = Math.max(excelRow.cellCount, excelRow.actualCellCount);
        for (let c = 1; c <= maxCol; c++) {
          vals.push(extractExcelCellText(excelRow.getCell(c).value));
        }
        rawRows.push(vals);
      });
    } catch (err) {
      if (err instanceof BulkImportError) throw err;
      throw new BulkImportError('Could not parse .xlsx workbook. Ensure it is a valid Excel file.', 400);
    }
  }

  // Strip completely empty trailing/leading blank lines
  const nonEmptyRows = rawRows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length === 0) {
    throw new BulkImportError('Uploaded file contains no headers or user rows.', 400);
  }

  const headers = nonEmptyRows[0]!.map((h) => normalizeHeader(h));
  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length === 0) {
    throw new BulkImportError('Spreadsheet contains headers only — add at least 1 user row.', 400);
  }
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new BulkImportError(
      `Upload exceeds maximum ${MAX_IMPORT_ROWS.toLocaleString()} rows per file. Split into smaller batches.`,
      400
    );
  }

  const parsedRows = dataRows.map((cells, idx) => {
    const values: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const hdr = headers[c];
      if (!hdr) continue;
      values[hdr] = (cells[c] || '').trim();
    }
    return { rowNumber: idx + 2, values }; // 1-indexed spreadsheet line including header row 1
  });

  return {
    format: isXlsx ? 'xlsx' : 'csv',
    headers,
    rows: parsedRows,
  };
}

export function buildTemplateCsv(role: BulkImportTargetRole): string {
  const defaultYr = getDefaultAcademicYear();
  if (role === 'student') {
    return [
      'admission_number,full_name,class,section,email,guardian_contact,academic_year',
      `ADM2025001,Aarav Patel,11,A,aarav.patel@school.edu,,${defaultYr}`,
      `ADM2025002,Diya Shah,12,B,,,${defaultYr}`,
    ].join('\r\n');
  }
  return [
    'full_name,email,login_id,assigned_subjects,assigned_classes,section,academic_year',
    `Meera Joshi,meera.joshi@school.edu,,Physics; Mathematics,"11, 12",A,${defaultYr}`,
    `Rohan Mehta,,STAFF-CHEM-02,Chemistry,12,B,${defaultYr}`,
  ].join('\r\n');
}

export async function buildTemplateXlsx(role: BulkImportTargetRole): Promise<Buffer> {
  const defaultYr = getDefaultAcademicYear();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(role === 'student' ? 'Students' : 'Teachers');
  if (role === 'student') {
    ws.columns = [
      { header: 'admission_number', key: 'admission_number', width: 20 },
      { header: 'full_name', key: 'full_name', width: 26 },
      { header: 'class', key: 'class', width: 10 },
      { header: 'section', key: 'section', width: 12 },
      { header: 'email', key: 'email', width: 28 },
      { header: 'guardian_contact', key: 'guardian_contact', width: 18 },
      { header: 'academic_year', key: 'academic_year', width: 16 },
    ];
    ws.addRow({
      admission_number: 'ADM2025001',
      full_name: 'Aarav Patel',
      class: 11,
      section: 'A',
      email: 'aarav.patel@school.edu',
      guardian_contact: '',
      academic_year: defaultYr,
    });
    ws.addRow({
      admission_number: 'ADM2025002',
      full_name: 'Diya Shah',
      class: 12,
      section: 'B',
      email: '',
      guardian_contact: '',
      academic_year: defaultYr,
    });
  } else {
    ws.columns = [
      { header: 'full_name', key: 'full_name', width: 26 },
      { header: 'email', key: 'email', width: 28 },
      { header: 'login_id', key: 'login_id', width: 18 },
      { header: 'assigned_subjects', key: 'assigned_subjects', width: 28 },
      { header: 'assigned_classes', key: 'assigned_classes', width: 18 },
      { header: 'section', key: 'section', width: 12 },
      { header: 'academic_year', key: 'academic_year', width: 16 },
    ];
    ws.addRow({
      full_name: 'Meera Joshi',
      email: 'meera.joshi@school.edu',
      login_id: '',
      assigned_subjects: 'Physics, Mathematics',
      assigned_classes: '11, 12',
      section: 'A',
      academic_year: defaultYr,
    });
    ws.addRow({
      full_name: 'Rohan Mehta',
      email: '',
      login_id: 'STAFF-CHEM-02',
      assigned_subjects: 'Chemistry',
      assigned_classes: '12',
      section: 'B',
      academic_year: defaultYr,
    });
  }

  ws.getRow(1).font = { bold: true };
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

function buildSchoolSlug(schoolId: string, schoolCode?: string): string {
  const cleanCode = (schoolCode || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8);
  if (cleanCode.length >= 2) return cleanCode;
  return `s${schoolId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 6) || '001'}`;
}

export function buildSchoolIssuedCredentials(params: {
  schoolId: string;
  schoolCode?: string;
  role: BulkImportTargetRole;
  rawIdentifier: string;
}): { loginIdentifier: string; backingAuthEmail: string } {
  const slug = buildSchoolSlug(params.schoolId, params.schoolCode);
  const cleanId = params.rawIdentifier
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const roleTag = params.role === 'teacher' ? 't-' : '';
  const loginIdentifier = `${slug}-${roleTag}${cleanId}`;
  const backingAuthEmail = `${roleTag}${cleanId}.${slug}@login.doubtsolver.invalid`;
  return { loginIdentifier, backingAuthEmail };
}

function parseClassLevel(raw: string): 11 | 12 | null {
  const m = raw.trim().match(/^(?:class\s*)?(11|12)$/i);
  if (!m) return null;
  return Number(m[1]) as 11 | 12;
}

function parseSubjectsList(raw: string, allowedSchoolSubjects?: string[]): {
  subjects: string[];
  invalid: string[];
} {
  const parts = raw
    .split(/[,;|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const subjects: string[] = [];
  const invalid: string[] = [];
  const allowedSet = allowedSchoolSubjects
    ? new Set(allowedSchoolSubjects.map((s) => s.toLowerCase()))
    : null;

  for (const part of parts) {
    const canonical = VALID_SUBJECT_BY_LOWER.get(part.toLowerCase());
    if (!canonical || (allowedSet && !allowedSet.has(canonical.toLowerCase()))) {
      invalid.push(part);
    } else if (!subjects.includes(canonical)) {
      subjects.push(canonical);
    }
  }
  return { subjects, invalid };
}

function parseClassesList(raw: string): { classes: number[]; invalid: string[] } {
  const parts = raw
    .split(/[,;|]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const classes: number[] = [];
  const invalid: string[] = [];
  for (const part of parts) {
    const parsed = parseClassLevel(part);
    if (!parsed) {
      invalid.push(part);
    } else if (!classes.includes(parsed)) {
      classes.push(parsed);
    }
  }
  return { classes, invalid };
}

function mapSupabaseJobRow(
  row: Record<string, unknown>,
  sampleRows?: BulkImportRowSummary[],
  adminId?: string
): BulkImportJob {
  const id = row.id as string;
  const schoolId = row.school_id as string;
  const slipId = jobSlipIds.get(id);
  const hasActive = adminId
    ? credentialSlipService.hasActiveSlip(slipId, schoolId, adminId)
    : false;
  return {
    id,
    schoolId,
    createdBy: (row.created_by as string | null) ?? undefined,
    targetRole: row.target_role as BulkImportTargetRole,
    fileName: row.file_name as string,
    fileFormat: row.file_format as 'csv' | 'xlsx',
    duplicateMode: row.duplicate_mode as BulkImportDuplicateMode,
    academicYear: (row.academic_year as string | null) ?? undefined,
    status: row.status as BulkImportJobStatus,
    totalRows: Number(row.total_rows || 0),
    validRows: Number(row.valid_rows || 0),
    invalidRows: Number(row.invalid_rows || 0),
    existingRows: Number(row.existing_rows || 0),
    duplicateRows: Number(row.duplicate_rows || 0),
    estimatedNew: Number(row.estimated_new || 0),
    processedRows: Number(row.processed_rows || 0),
    createdCount: Number(row.created_count || 0),
    updatedCount: Number(row.updated_count || 0),
    skippedCount: Number(row.skipped_count || 0),
    failedCount: Number(row.failed_count || 0),
    lastError: (row.last_error as string | null) ?? undefined,
    hasCredentialSlip: hasActive,
    credentialSlipId: hasActive ? slipId : undefined,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    completedAt: (row.completed_at as string | null) ?? undefined,
    ...(sampleRows ? { sampleRows } : {}),
  };
}

function mapImportRowRecord(row: DemoImportRowRecord | Record<string, unknown>): BulkImportRowSummary {
  if ('normalizedData' in row) {
    const r = row as DemoImportRowRecord;
    return {
      id: r.id,
      rowNumber: r.rowNumber,
      rowStatus: r.rowStatus,
      fullName: r.fullName,
      admissionNumber: r.admissionNumber,
      email: r.email,
      loginIdentifier: r.loginIdentifier,
      classLevel: r.classLevel,
      section: r.section,
      assignedSubjects: r.assignedSubjects,
      assignedClasses: r.assignedClasses,
      validationErrors: r.validationErrors,
      errorMessage: r.errorMessage,
      createdUserId: r.createdUserId,
    };
  }
  const r = row as Record<string, unknown>;
  const norm = (r.normalized_data as Record<string, unknown>) || {};
  return {
    id: r.id as string,
    rowNumber: Number(r.row_number),
    rowStatus: r.row_status as BulkImportRowStatus,
    fullName: (norm.fullName as string | undefined) || undefined,
    admissionNumber: (norm.admissionNumber as string | undefined) || undefined,
    email: (norm.email as string | undefined) || undefined,
    loginIdentifier: (r.login_identifier as string | null) ?? (norm.loginIdentifier as string | undefined),
    classLevel: typeof norm.classLevel === 'number' ? norm.classLevel : undefined,
    section: (norm.section as string | undefined) || undefined,
    assignedSubjects: Array.isArray(norm.assignedSubjects) ? (norm.assignedSubjects as string[]) : undefined,
    assignedClasses: Array.isArray(norm.assignedClasses) ? (norm.assignedClasses as number[]) : undefined,
    validationErrors: Array.isArray(r.validation_errors) ? (r.validation_errors as string[]) : [],
    errorMessage: (r.error_message as string | null) ?? undefined,
    createdUserId: (r.created_user_id as string | null) ?? undefined,
  };
}

function remapRowRecord(
  rawValues: Record<string, string>,
  aliases: Record<string, string>
): Record<string, string> {
  const mapped: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawValues)) {
    const canonical = aliases[k] || k;
    if (!(canonical in mapped) || !mapped[canonical]) {
      mapped[canonical] = v;
    }
  }
  return mapped;
}

export async function createImportPreview(params: {
  schoolId: string;
  adminId: string;
  targetRole: BulkImportTargetRole;
  fileName: string;
  mimeType?: string;
  fileBuffer: Buffer;
  duplicateMode?: BulkImportDuplicateMode;
  academicYear?: string;
  idempotencyKey?: string;
}): Promise<BulkImportJob> {
  const duplicateMode: BulkImportDuplicateMode = params.duplicateMode || 'skip_existing';
  const parsed = await parseSpreadsheetBuffer(params.fileBuffer, params.fileName, params.mimeType);
  const aliases = params.targetRole === 'student' ? STUDENT_HEADER_ALIASES : TEACHER_HEADER_ALIASES;

  const normalizedHeaderSet = new Set(parsed.headers.map((h) => aliases[h] || h));
  if (params.targetRole === 'student') {
    const missing = ['admission_number', 'full_name', 'class'].filter((k) => !normalizedHeaderSet.has(k));
    if (missing.length > 0) {
      throw new BulkImportError(
        `Missing required student column(s): ${missing.join(', ')}. Download the student template and try again.`,
        400
      );
    }
  } else {
    if (!normalizedHeaderSet.has('full_name')) {
      throw new BulkImportError('Missing required teacher column: full_name.', 400);
    }
    if (!normalizedHeaderSet.has('email') && !normalizedHeaderSet.has('login_id')) {
      throw new BulkImportError('Teacher file must contain an email or login_id column.', 400);
    }
  }

  // Load school settings & existing user lookup maps strictly server-side
  let schoolCode: string | undefined;
  let defaultAcademicYear = params.academicYear || getDefaultAcademicYear();
  let activeSubjects: string[] = [...SUBJECTS];
  const existingByAdm = new Map<string, { id: string; role: string }>();
  const existingBySchoolEmail = new Map<string, { id: string; role: string }>();
  const existingByLoginId = new Map<string, { id: string; role: string }>();
  const crossSchoolEmails = new Set<string>();

  if (isDemoMode) {
    defaultAcademicYear =
      params.academicYear || demoStore.schoolSettings.academicYear || getDefaultAcademicYear();
    activeSubjects = demoStore.schoolSettings.activeSubjects || [...SUBJECTS];
    for (const u of demoStore.users) {
      if (u.schoolId === params.schoolId) {
        if (u.admissionNumber) existingByAdm.set(u.admissionNumber.toLowerCase(), { id: u.id, role: u.role });
        if (u.email) existingBySchoolEmail.set(u.email.toLowerCase(), { id: u.id, role: u.role });
        if (u.loginIdentifier) existingByLoginId.set(u.loginIdentifier.toLowerCase(), { id: u.id, role: u.role });
      } else if (u.email) {
        crossSchoolEmails.add(u.email.toLowerCase());
      }
    }
  } else {
    const { data: schoolRow } = await supabase!
      .from('schools')
      .select('school_code, academic_year, active_subjects')
      .eq('id', params.schoolId)
      .single();
    if (schoolRow) {
      schoolCode = (schoolRow.school_code as string | null) ?? undefined;
      defaultAcademicYear =
        params.academicYear ||
        (schoolRow.academic_year as string | null) ||
        getDefaultAcademicYear();
      if (Array.isArray(schoolRow.active_subjects) && schoolRow.active_subjects.length > 0) {
        activeSubjects = schoolRow.active_subjects as string[];
      }
    }

    const { data: schoolProfiles } = await supabase!
      .from('profiles')
      .select('id, role, email, admission_number, login_identifier')
      .eq('school_id', params.schoolId)
      .limit(20000);

    for (const p of schoolProfiles || []) {
      const rec = p as Record<string, unknown>;
      const id = rec.id as string;
      const role = rec.role as string;
      if (typeof rec.admission_number === 'string' && rec.admission_number) {
        existingByAdm.set(rec.admission_number.toLowerCase(), { id, role });
      }
      if (typeof rec.email === 'string' && rec.email) {
        existingBySchoolEmail.set(rec.email.toLowerCase(), { id, role });
      }
      if (typeof rec.login_identifier === 'string' && rec.login_identifier) {
        existingByLoginId.set(rec.login_identifier.toLowerCase(), { id, role });
      }
    }

    // Also inspect Auth users to catch any legacy pre-010 school emails + cross-school collisions
    const schoolProfileIds = new Set((schoolProfiles || []).map((p) => (p as { id: string }).id));
    for (let page = 1; page <= 15; page++) {
      const { data: authList } = await supabase!.auth.admin.listUsers({ page, perPage: 1000 });
      const users = authList?.users || [];
      for (const au of users) {
        if (!au.email) continue;
        const em = au.email.toLowerCase();
        if (schoolProfileIds.has(au.id)) {
          if (!existingBySchoolEmail.has(em)) {
            existingBySchoolEmail.set(em, { id: au.id, role: 'unknown' });
          }
        } else {
          crossSchoolEmails.add(em);
        }
      }
      if (users.length < 1000) break;
    }
  }

  const fileHash = crypto.createHash('sha256').update(params.fileBuffer).digest('hex').slice(0, 16);
  const idempotencyKey =
    params.idempotencyKey?.trim() ||
    `import-${params.targetRole}-${duplicateMode}-${fileHash}-${Date.now()}`;

  // If explicit idempotency key matches an already-created job, return it safely
  if (params.idempotencyKey) {
    if (isDemoMode) {
      const prev = demoStore.userImportJobs.find(
        (j) => j.schoolId === params.schoolId && j.idempotencyKey === idempotencyKey
      );
      if (prev) return prev;
    } else {
      const { data: prev } = await supabase!
        .from('user_import_jobs')
        .select('*')
        .eq('school_id', params.schoolId)
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (prev) return mapSupabaseJobRow(prev as Record<string, unknown>, undefined, params.adminId);
    }
  }

  const seenAdmInFile = new Set<string>();
  const seenEmailInFile = new Set<string>();
  const seenLoginInFile = new Set<string>();
  const jobId = uuidv4();
  const now = new Date().toISOString();

  let validRows = 0;
  let invalidRows = 0;
  let existingRows = 0;
  let duplicateRows = 0;
  let estimatedNew = 0;

  const stagedRows: DemoImportRowRecord[] = [];

  for (const rawRow of parsed.rows) {
    const r = remapRowRecord(rawRow.values, aliases);
    const errors: string[] = [];

    // Security check: forbid role escalation or cross-school assignment inside CSV/XLSX
    if (r.role && r.role.trim().toLowerCase() !== params.targetRole) {
      errors.push(`Forbidden or mismatched role "${r.role}". Only "${params.targetRole}" is allowed.`);
    }
    if (r.school_id && r.school_id.trim() !== params.schoolId) {
      errors.push('Spreadsheet school_id does not match your authenticated school.');
    }

    const fullName = (r.full_name || '').trim();
    if (fullName.length < 2 || fullName.length > 120) {
      errors.push('full_name must be between 2 and 120 characters.');
    }

    const rawEmail = (r.email || '').trim().toLowerCase();
    if (rawEmail && !EMAIL_RE.test(rawEmail)) {
      errors.push(`Invalid email format: "${rawEmail}".`);
    }

    const section = (r.section || '').trim().slice(0, 40) || undefined;
    const academicYear = (r.academic_year || '').trim().slice(0, 20) || defaultAcademicYear;
    let admissionNumber: string | undefined;
    let classLevel: 11 | 12 | undefined;
    let guardianContact: string | undefined;
    let assignedSubjects: string[] | undefined;
    let assignedClasses: number[] | undefined;
    let loginIdentifier = rawEmail;
    let backingAuthEmail = rawEmail;
    let isSchoolIssuedIdentifier = false;

    if (params.targetRole === 'student') {
      admissionNumber = (r.admission_number || '').trim().slice(0, 60);
      if (!admissionNumber) {
        errors.push('Missing required admission_number.');
      }
      const parsedClass = parseClassLevel(r.class || '');
      if (!parsedClass) {
        errors.push(`Invalid class "${r.class || ''}" — must be 11 or 12.`);
      } else {
        classLevel = parsedClass;
      }
      guardianContact = (r.guardian_contact || '').trim().slice(0, 60) || undefined;

      if (!rawEmail && admissionNumber) {
        const issued = buildSchoolIssuedCredentials({
          schoolId: params.schoolId,
          schoolCode,
          role: 'student',
          rawIdentifier: admissionNumber,
        });
        loginIdentifier = issued.loginIdentifier;
        backingAuthEmail = issued.backingAuthEmail;
        isSchoolIssuedIdentifier = true;
      }
    } else {
      const rawLoginId = (r.login_id || '').trim();
      if (!rawEmail && !rawLoginId) {
        errors.push('Teacher row requires either email or school login_id.');
      }
      if (!rawEmail && rawLoginId) {
        const issued = buildSchoolIssuedCredentials({
          schoolId: params.schoolId,
          schoolCode,
          role: 'teacher',
          rawIdentifier: rawLoginId,
        });
        loginIdentifier = issued.loginIdentifier;
        backingAuthEmail = issued.backingAuthEmail;
        isSchoolIssuedIdentifier = true;
      }
      if (r.assigned_subjects) {
        const parsedSubs = parseSubjectsList(r.assigned_subjects, activeSubjects);
        if (parsedSubs.invalid.length > 0) {
          errors.push(`Unsupported subject(s): ${parsedSubs.invalid.join(', ')}.`);
        }
        assignedSubjects = parsedSubs.subjects;
      }
      if (r.assigned_classes) {
        const parsedCls = parseClassesList(r.assigned_classes);
        if (parsedCls.invalid.length > 0) {
          errors.push(`Invalid assigned class(es): ${parsedCls.invalid.join(', ')}.`);
        }
        assignedClasses = parsedCls.classes;
      }
    }

    // Cross-school email protection
    if (backingAuthEmail && crossSchoolEmails.has(backingAuthEmail.toLowerCase())) {
      errors.push('Email already belongs to another institution account.');
    }

    // Duplicate detection within uploaded file
    let duplicateInFile = false;
    if (admissionNumber) {
      const key = admissionNumber.toLowerCase();
      if (seenAdmInFile.has(key)) {
        duplicateInFile = true;
        errors.push(`Duplicate admission_number "${admissionNumber}" inside uploaded file.`);
      } else {
        seenAdmInFile.add(key);
      }
    }
    if (backingAuthEmail) {
      const key = backingAuthEmail.toLowerCase();
      if (seenEmailInFile.has(key)) {
        duplicateInFile = true;
        errors.push(`Duplicate email/login "${loginIdentifier || backingAuthEmail}" inside uploaded file.`);
      } else {
        seenEmailInFile.add(key);
      }
    }
    if (loginIdentifier) {
      const key = loginIdentifier.toLowerCase();
      if (seenLoginInFile.has(key) && !duplicateInFile) {
        duplicateInFile = true;
        errors.push(`Duplicate login identifier "${loginIdentifier}" inside uploaded file.`);
      } else {
        seenLoginInFile.add(key);
      }
    }

    // Existing school account lookup
    const existingMatch =
      (admissionNumber ? existingByAdm.get(admissionNumber.toLowerCase()) : undefined) ||
      (backingAuthEmail ? existingBySchoolEmail.get(backingAuthEmail.toLowerCase()) : undefined) ||
      (loginIdentifier ? existingByLoginId.get(loginIdentifier.toLowerCase()) : undefined);

    if (existingMatch && existingMatch.role !== params.targetRole && existingMatch.role !== 'unknown') {
      errors.push(
        `Existing account matches with role "${existingMatch.role}", cannot modify as "${params.targetRole}".`
      );
    }

    let rowStatus: BulkImportRowStatus;
    if (duplicateInFile) {
      rowStatus = 'duplicate_in_file';
      duplicateRows++;
    } else if (errors.length > 0) {
      rowStatus = 'invalid';
      invalidRows++;
    } else if (existingMatch) {
      rowStatus = 'valid_existing';
      existingRows++;
      validRows++;
    } else {
      rowStatus = 'valid_new';
      estimatedNew++;
      validRows++;
    }

    stagedRows.push({
      id: uuidv4(),
      jobId,
      schoolId: params.schoolId,
      rowNumber: rawRow.rowNumber,
      rowStatus,
      fullName,
      admissionNumber,
      email: rawEmail || undefined,
      loginIdentifier: loginIdentifier || undefined,
      classLevel,
      section,
      assignedSubjects,
      assignedClasses,
      validationErrors: errors,
      createdUserId: existingMatch?.id,
      rawData: r,
      normalizedData: {
        fullName,
        admissionNumber,
        email: rawEmail || undefined,
        backingAuthEmail,
        loginIdentifier,
        isSchoolIssuedIdentifier,
        classLevel,
        section,
        academicYear,
        guardianContact,
        assignedSubjects,
        assignedClasses,
      },
    });
  }

  const job: BulkImportJob & { idempotencyKey: string } = {
    id: jobId,
    schoolId: params.schoolId,
    createdBy: params.adminId,
    targetRole: params.targetRole,
    fileName: params.fileName,
    fileFormat: parsed.format,
    duplicateMode,
    academicYear: defaultAcademicYear,
    status: 'preview',
    totalRows: parsed.rows.length,
    validRows,
    invalidRows,
    existingRows,
    duplicateRows,
    estimatedNew,
    processedRows: 0,
    createdCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    createdAt: now,
    updatedAt: now,
    idempotencyKey,
    sampleRows: stagedRows.slice(0, 50).map(mapImportRowRecord),
  };

  if (isDemoMode) {
    demoStore.userImportJobs.unshift(job);
    demoStore.userImportRows.push(...stagedRows);
  } else {
    const { error: jobErr } = await supabase!.from('user_import_jobs').insert({
      id: job.id,
      school_id: job.schoolId,
      created_by: job.createdBy,
      target_role: job.targetRole,
      file_name: job.fileName,
      file_format: job.fileFormat,
      idempotency_key: idempotencyKey,
      duplicate_mode: job.duplicateMode,
      academic_year: job.academicYear,
      status: 'preview',
      total_rows: job.totalRows,
      valid_rows: job.validRows,
      invalid_rows: job.invalidRows,
      existing_rows: job.existingRows,
      duplicate_rows: job.duplicateRows,
      estimated_new: job.estimatedNew,
    });
    if (jobErr) throw new BulkImportError(`Failed to save import preview: ${jobErr.message}`, 500);

    for (let i = 0; i < stagedRows.length; i += ROW_INSERT_CHUNK) {
      const slice = stagedRows.slice(i, i + ROW_INSERT_CHUNK).map((row) => ({
        id: row.id,
        job_id: row.jobId,
        school_id: row.schoolId,
        row_number: row.rowNumber,
        raw_data: row.rawData,
        normalized_data: row.normalizedData,
        row_status: row.rowStatus,
        validation_errors: row.validationErrors,
        created_user_id: row.createdUserId ?? null,
        login_identifier: row.loginIdentifier ?? null,
      }));
      const { error: rowErr } = await supabase!.from('user_import_rows').insert(slice);
      if (rowErr) {
        await supabase!.from('user_import_jobs').delete().eq('id', jobId);
        throw new BulkImportError(`Failed to stage import rows: ${rowErr.message}`, 500);
      }
    }
  }

  return job;
}

async function persistJobCounters(job: {
  id: string;
  schoolId: string;
  status: BulkImportJobStatus;
  processedRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  lastError?: string;
  completedAt?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  if (isDemoMode) {
    const rec = demoStore.userImportJobs.find((j) => j.id === job.id && j.schoolId === job.schoolId);
    if (rec) {
      rec.status = job.status;
      rec.processedRows = job.processedRows;
      rec.createdCount = job.createdCount;
      rec.updatedCount = job.updatedCount;
      rec.skippedCount = job.skippedCount;
      rec.failedCount = job.failedCount;
      rec.lastError = job.lastError;
      rec.updatedAt = now;
      if (job.completedAt) rec.completedAt = job.completedAt;
    }
    return;
  }

  await supabase!
    .from('user_import_jobs')
    .update({
      status: job.status,
      processed_rows: job.processedRows,
      created_count: job.createdCount,
      updated_count: job.updatedCount,
      skipped_count: job.skippedCount,
      failed_count: job.failedCount,
      last_error: job.lastError ?? null,
      updated_at: now,
      ...(job.completedAt ? { completed_at: job.completedAt } : {}),
    })
    .eq('id', job.id)
    .eq('school_id', job.schoolId);
}

function isRateLimitMessage(msg: string): boolean {
  const low = msg.toLowerCase();
  return low.includes('429') || low.includes('rate limit') || low.includes('too many requests');
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function processImportWorker(params: {
  jobId: string;
  schoolId: string;
  adminId: string;
  actorRole: string;
  duplicateMode: BulkImportDuplicateMode;
  targetRole: BulkImportTargetRole;
  testRowFailPredicate?: (rowNumber: number) => string | null;
}): Promise<void> {
  let slipId = jobSlipIds.get(params.jobId);
  let processedRows = 0;
  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  // Load current baseline counters for resume / retry safety
  const loadRows = async (): Promise<DemoImportRowRecord[]> => {
    if (isDemoMode) {
      return demoStore.userImportRows
        .filter((r) => r.jobId === params.jobId && r.schoolId === params.schoolId)
        .sort((a, b) => a.rowNumber - b.rowNumber);
    }
    const all: DemoImportRowRecord[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase!
        .from('user_import_rows')
        .select('*')
        .eq('job_id', params.jobId)
        .eq('school_id', params.schoolId)
        .order('row_number', { ascending: true })
        .range(offset, offset + 999);
      if (error) throw error;
      const chunk = (data || []).map((row: Record<string, unknown>) => {
        const norm = (row.normalized_data as Record<string, unknown>) || {};
        return {
          id: row.id as string,
          jobId: row.job_id as string,
          schoolId: row.school_id as string,
          rowNumber: Number(row.row_number),
          rowStatus: row.row_status as BulkImportRowStatus,
          fullName: norm.fullName as string | undefined,
          admissionNumber: norm.admissionNumber as string | undefined,
          email: norm.email as string | undefined,
          loginIdentifier: (row.login_identifier as string | null) ?? (norm.loginIdentifier as string | undefined),
          classLevel: typeof norm.classLevel === 'number' ? norm.classLevel : undefined,
          section: norm.section as string | undefined,
          assignedSubjects: Array.isArray(norm.assignedSubjects) ? (norm.assignedSubjects as string[]) : undefined,
          assignedClasses: Array.isArray(norm.assignedClasses) ? (norm.assignedClasses as number[]) : undefined,
          validationErrors: Array.isArray(row.validation_errors) ? (row.validation_errors as string[]) : [],
          errorMessage: (row.error_message as string | null) ?? undefined,
          createdUserId: (row.created_user_id as string | null) ?? undefined,
          rawData: (row.raw_data as Record<string, unknown>) || {},
          normalizedData: norm,
        };
      });
      all.push(...chunk);
      if (chunk.length < 1000) break;
    }
    return all;
  };

  try {
    const allRows = await loadRows();

    // Count already-finalized rows accurately when resuming or retrying
    for (const r of allRows) {
      if (r.rowStatus === 'created') {
        createdCount++;
        processedRows++;
      } else if (r.rowStatus === 'updated') {
        updatedCount++;
        processedRows++;
      } else if (r.rowStatus === 'skipped' || r.rowStatus === 'invalid' || r.rowStatus === 'duplicate_in_file') {
        skippedCount++;
        processedRows++;
      } else if (r.rowStatus === 'failed') {
        failedCount++;
        processedRows++;
      }
    }

    const pendingRows = allRows.filter(
      (r) => r.rowStatus === 'valid_new' || r.rowStatus === 'valid_existing'
    );

    for (let i = 0; i < pendingRows.length; i += BATCH_SIZE) {
      const batch = pendingRows.slice(i, i + BATCH_SIZE);
      const batchSlips: OneTimeCredentialEntry[] = [];

      for (const row of batch) {
        const norm = row.normalizedData;
        const fullName = String(norm.fullName || '').trim();
        const backingAuthEmail = String(norm.backingAuthEmail || '').toLowerCase();
        const loginIdentifier = String(norm.loginIdentifier || backingAuthEmail);
        const isSchoolIssuedIdentifier = Boolean(norm.isSchoolIssuedIdentifier);
        const admissionNumber = (norm.admissionNumber as string | undefined) || undefined;
        const classLevel = (norm.classLevel as 11 | 12 | undefined) || undefined;
        const section = (norm.section as string | undefined) || undefined;
        const academicYear = (norm.academicYear as string | undefined) || undefined;
        const guardianContact = (norm.guardianContact as string | undefined) || undefined;
        const assignedSubjects = (norm.assignedSubjects as string[] | undefined) || undefined;
        const assignedClasses = (norm.assignedClasses as number[] | undefined) || undefined;

        const simulatedFailure = params.testRowFailPredicate?.(row.rowNumber);
        if (simulatedFailure) {
          row.rowStatus = 'failed';
          row.errorMessage = simulatedFailure;
          failedCount++;
          processedRows++;
          if (!isDemoMode) {
            await supabase!
              .from('user_import_rows')
              .update({ row_status: 'failed', error_message: simulatedFailure, updated_at: new Date().toISOString() })
              .eq('id', row.id);
          }
          continue;
        }

        // Check existing handling according to explicit duplicateMode
        if (row.rowStatus === 'valid_existing') {
          if (params.duplicateMode === 'create_only' || params.duplicateMode === 'skip_existing') {
            row.rowStatus = 'skipped';
            row.errorMessage =
              params.duplicateMode === 'create_only'
                ? 'Skipped: account already exists (create_only mode).'
                : 'Skipped existing account.';
            skippedCount++;
            processedRows++;
            if (!isDemoMode) {
              await supabase!
                .from('user_import_rows')
                .update({ row_status: 'skipped', error_message: row.errorMessage, updated_at: new Date().toISOString() })
                .eq('id', row.id);
            }
            continue;
          }

          // update_permitted: update permitted profile fields ONLY (never touch password/role/schoolId)
          try {
            if (isDemoMode) {
              const target = demoStore.users.find(
                (u) => u.id === row.createdUserId && u.schoolId === params.schoolId
              );
              if (!target) throw new Error('Existing user no longer exists in school.');
              target.fullName = fullName;
              if (section !== undefined) target.section = section;
              if (academicYear !== undefined) target.academicYear = academicYear;
              if (params.targetRole === 'student' && classLevel) target.classLevel = classLevel;
              if (params.targetRole === 'teacher') {
                if (assignedSubjects) target.assignedSubjects = assignedSubjects;
                if (assignedClasses) target.assignedClasses = assignedClasses;
              }
            } else {
              const updateFields: Record<string, unknown> = {
                full_name: fullName,
                ...(section !== undefined ? { section } : {}),
                ...(academicYear !== undefined ? { academic_year: academicYear } : {}),
              };
              if (params.targetRole === 'teacher') {
                if (assignedSubjects) updateFields.assigned_subjects = assignedSubjects;
                if (assignedClasses) updateFields.assigned_classes = assignedClasses;
              }
              const { error: updErr } = await supabase!
                .from('profiles')
                .update(updateFields)
                .eq('id', row.createdUserId!)
                .eq('school_id', params.schoolId);
              if (updErr) throw updErr;
              if (params.targetRole === 'student' && classLevel) {
                await supabase!
                  .from('student_profiles')
                  .upsert({ id: row.createdUserId!, class_level: classLevel }, { onConflict: 'id' });
              }
            }
            row.rowStatus = 'updated';
            updatedCount++;
            processedRows++;
            if (!isDemoMode) {
              await supabase!
                .from('user_import_rows')
                .update({ row_status: 'updated', error_message: null, updated_at: new Date().toISOString() })
                .eq('id', row.id);
            }
          } catch (err) {
            row.rowStatus = 'failed';
            row.errorMessage = err instanceof Error ? err.message : 'Failed to update permitted fields.';
            failedCount++;
            processedRows++;
            if (!isDemoMode) {
              await supabase!
                .from('user_import_rows')
                .update({ row_status: 'failed', error_message: row.errorMessage, updated_at: new Date().toISOString() })
                .eq('id', row.id);
            }
          }
          continue;
        }

        // valid_new -> create Auth + profile with unique CSPRNG password and forced first-login change
        const tempPassword = generateStrongTemporaryPassword();
        try {
          let newUserId: string;
          if (isDemoMode) {
            const dup = demoStore.users.some(
              (u) =>
                u.schoolId === params.schoolId &&
                ((admissionNumber && u.admissionNumber?.toLowerCase() === admissionNumber.toLowerCase()) ||
                  (backingAuthEmail && u.email.toLowerCase() === backingAuthEmail))
            );
            if (dup) {
              row.rowStatus = 'skipped';
              row.errorMessage = 'Skipped duplicate detected during batch.';
              skippedCount++;
              processedRows++;
              continue;
            }
            newUserId = uuidv4();
            const createdUser: DemoManagedUser = {
              id: newUserId,
              schoolId: params.schoolId,
              email: backingAuthEmail,
              fullName,
              role: params.targetRole,
              admissionNumber,
              loginIdentifier,
              isSchoolIssuedIdentifier,
              classLevel: params.targetRole === 'student' ? classLevel || 11 : undefined,
              section,
              academicYear,
              guardianContact,
              assignedSubjects,
              assignedClasses,
              mustChangePassword: true,
              credentialVersion: 1,
              isActive: true,
              createdAt: new Date().toISOString(),
            };
            demoStore.users.push(createdUser);
            demoStore.demoPasswords.set(newUserId, tempPassword);
          } else {
            // Re-check DB duplicate right before creation for race-condition idempotency
            const { data: raceDup } = await supabase!
              .from('profiles')
              .select('id')
              .eq('school_id', params.schoolId)
              .eq('email', backingAuthEmail)
              .maybeSingle();
            if (raceDup) {
              row.rowStatus = 'skipped';
              row.createdUserId = raceDup.id as string;
              row.errorMessage = 'Skipped duplicate already present.';
              skippedCount++;
              processedRows++;
              await supabase!
                .from('user_import_rows')
                .update({ row_status: 'skipped', created_user_id: raceDup.id, error_message: row.errorMessage, updated_at: new Date().toISOString() })
                .eq('id', row.id);
              continue;
            }

            let createdAuth: { user: { id: string } | null } | null = null;
            let lastAuthErr: { message: string } | null = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              const res = await supabase!.auth.admin.createUser({
                email: backingAuthEmail,
                password: tempPassword,
                email_confirm: true,
              });
              if (!res.error && res.data.user) {
                createdAuth = res.data;
                lastAuthErr = null;
                break;
              }
              lastAuthErr = res.error || { message: 'Auth user creation failed' };
              if (isRateLimitMessage(lastAuthErr.message) && attempt < 2) {
                await sleepMs(300 * (attempt + 1));
                continue;
              }
              break;
            }
            if (!createdAuth?.user) {
              throw new Error(lastAuthErr?.message || 'Could not create Supabase Auth user.');
            }
            newUserId = createdAuth.user.id;

            const { error: profErr } = await supabase!.from('profiles').insert({
              id: newUserId,
              school_id: params.schoolId,
              role: params.targetRole,
              full_name: fullName,
              email: backingAuthEmail,
              admission_number: admissionNumber ?? null,
              login_identifier: loginIdentifier,
              is_school_issued_identifier: isSchoolIssuedIdentifier,
              section: section ?? null,
              academic_year: academicYear ?? null,
              guardian_contact: guardianContact ?? null,
              assigned_subjects: assignedSubjects ?? [],
              assigned_classes: assignedClasses ?? [],
              must_change_password: true,
              credential_version: 1,
              is_active: true,
            });
            if (profErr) {
              await supabase!.auth.admin.deleteUser(newUserId).catch(() => {});
              throw new Error(profErr.message);
            }

            if (params.targetRole === 'student') {
              const { error: spErr } = await supabase!.from('student_profiles').insert({
                id: newUserId,
                class_level: classLevel || 11,
              });
              if (spErr) {
                await supabase!.from('profiles').delete().eq('id', newUserId);
                await supabase!.auth.admin.deleteUser(newUserId).catch(() => {});
                throw new Error(spErr.message);
              }
            }
          }

          row.rowStatus = 'created';
          row.createdUserId = newUserId;
          createdCount++;
          processedRows++;

          batchSlips.push({
            rowNumber: row.rowNumber,
            userId: newUserId,
            fullName,
            role: params.targetRole,
            admissionNumber,
            classLevel,
            section,
            loginIdentifier,
            authEmail: backingAuthEmail,
            temporaryPassword: tempPassword,
            mustChangePassword: true,
          });

          if (!isDemoMode) {
            await supabase!
              .from('user_import_rows')
              .update({
                row_status: 'created',
                created_user_id: newUserId,
                login_identifier: loginIdentifier,
                credential_dispatched_at: new Date().toISOString(),
                error_message: null,
                updated_at: new Date().toISOString(),
              })
              .eq('id', row.id);
          }
        } catch (err) {
          row.rowStatus = 'failed';
          row.errorMessage = err instanceof Error ? err.message : 'Provisioning failed.';
          failedCount++;
          processedRows++;
          if (!isDemoMode) {
            await supabase!
              .from('user_import_rows')
              .update({
                row_status: 'failed',
                error_message: row.errorMessage,
                updated_at: new Date().toISOString(),
              })
              .eq('id', row.id);
          }
        }
      }

      if (batchSlips.length > 0) {
        const appended = credentialSlipService.appendToSlip({
          slipId,
          schoolId: params.schoolId,
          adminId: params.adminId,
          jobId: params.jobId,
          newEntries: batchSlips,
        });
        if (appended) {
          slipId = appended.slipId;
          jobSlipIds.set(params.jobId, slipId);
        }
      }

      await persistJobCounters({
        id: params.jobId,
        schoolId: params.schoolId,
        status: 'processing',
        processedRows,
        createdCount,
        updatedCount,
        skippedCount,
        failedCount,
      });

      // Yield briefly to event loop between bounded batches
      if (i + BATCH_SIZE < pendingRows.length) {
        await sleepMs(1);
      }
    }

    const finalStatus: BulkImportJobStatus =
      failedCount > 0 ? 'completed_with_errors' : 'completed';

    await persistJobCounters({
      id: params.jobId,
      schoolId: params.schoolId,
      status: finalStatus,
      processedRows,
      createdCount,
      updatedCount,
      skippedCount,
      failedCount,
      completedAt: new Date().toISOString(),
    });

    await recordAuditLog({
      schoolId: params.schoolId,
      actorId: params.adminId,
      actorRole: params.actorRole,
      action: 'users.bulk_import.completed',
      targetType: 'user_import_job',
      targetId: params.jobId,
      metadata: {
        targetRole: params.targetRole,
        duplicateMode: params.duplicateMode,
        createdCount,
        updatedCount,
        skippedCount,
        failedCount,
      },
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Import job failed unexpectedly.';
    await persistJobCounters({
      id: params.jobId,
      schoolId: params.schoolId,
      status: 'failed',
      processedRows,
      createdCount,
      updatedCount,
      skippedCount,
      failedCount,
      lastError: errMsg,
    });
  }
}

export async function startImportExecution(params: {
  jobId: string;
  schoolId: string;
  adminId: string;
  actorRole: string;
  duplicateMode?: BulkImportDuplicateMode;
  testRowFailPredicate?: (rowNumber: number) => string | null;
}): Promise<{ job: BulkImportJob; idempotent?: boolean }> {
  const job = await getImportJobById(params.jobId, params.schoolId, params.adminId);
  if (!job) {
    throw new BulkImportError('Import job not found in your school.', 404);
  }

  if (job.status === 'processing' || job.status === 'queued') {
    return { job, idempotent: true };
  }
  if (job.status === 'completed' || job.status === 'completed_with_errors') {
    return { job, idempotent: true };
  }

  const duplicateMode = params.duplicateMode || job.duplicateMode;
  if (isDemoMode) {
    const raw = demoStore.userImportJobs.find((j) => j.id === params.jobId);
    if (raw) {
      raw.duplicateMode = duplicateMode;
      raw.status = 'processing';
      raw.updatedAt = new Date().toISOString();
    }
  } else {
    await supabase!
      .from('user_import_jobs')
      .update({ duplicate_mode: duplicateMode, status: 'processing', updated_at: new Date().toISOString() })
      .eq('id', params.jobId)
      .eq('school_id', params.schoolId);
  }

  const worker = processImportWorker({
    jobId: params.jobId,
    schoolId: params.schoolId,
    adminId: params.adminId,
    actorRole: params.actorRole,
    duplicateMode,
    targetRole: job.targetRole,
    testRowFailPredicate: params.testRowFailPredicate,
  }).finally(() => {
    activeJobWorkers.delete(params.jobId);
  });

  activeJobWorkers.set(params.jobId, worker);
  const refreshed = await getImportJobById(params.jobId, params.schoolId, params.adminId);
  return { job: refreshed! };
}

export async function retryFailedImportRows(params: {
  jobId: string;
  schoolId: string;
  adminId: string;
  actorRole: string;
}): Promise<BulkImportJob> {
  const job = await getImportJobById(params.jobId, params.schoolId, params.adminId);
  if (!job) throw new BulkImportError('Import job not found in your school.', 404);
  if (job.status === 'processing' || job.status === 'queued') {
    return job;
  }

  if (isDemoMode) {
    for (const r of demoStore.userImportRows) {
      if (r.jobId === params.jobId && r.schoolId === params.schoolId && r.rowStatus === 'failed') {
        r.rowStatus = r.createdUserId ? 'valid_existing' : 'valid_new';
        r.errorMessage = undefined;
      }
    }
    const raw = demoStore.userImportJobs.find((j) => j.id === params.jobId);
    if (raw) {
      raw.status = 'processing';
      raw.failedCount = 0;
      raw.updatedAt = new Date().toISOString();
    }
  } else {
    await supabase!
      .from('user_import_rows')
      .update({ row_status: 'valid_new', error_message: null, updated_at: new Date().toISOString() })
      .eq('job_id', params.jobId)
      .eq('school_id', params.schoolId)
      .eq('row_status', 'failed')
      .is('created_user_id', null);

    await supabase!
      .from('user_import_rows')
      .update({ row_status: 'valid_existing', error_message: null, updated_at: new Date().toISOString() })
      .eq('job_id', params.jobId)
      .eq('school_id', params.schoolId)
      .eq('row_status', 'failed')
      .not('created_user_id', 'is', null);

    await supabase!
      .from('user_import_jobs')
      .update({ status: 'processing', failed_count: 0, updated_at: new Date().toISOString() })
      .eq('id', params.jobId)
      .eq('school_id', params.schoolId);
  }

  const worker = processImportWorker({
    jobId: params.jobId,
    schoolId: params.schoolId,
    adminId: params.adminId,
    actorRole: params.actorRole,
    duplicateMode: job.duplicateMode,
    targetRole: job.targetRole,
  }).finally(() => {
    activeJobWorkers.delete(params.jobId);
  });
  activeJobWorkers.set(params.jobId, worker);
  return (await getImportJobById(params.jobId, params.schoolId, params.adminId))!;
}

export async function waitForImportJob(jobId: string): Promise<void> {
  const pending = activeJobWorkers.get(jobId);
  if (pending) await pending;
}

export async function recoverInterruptedImportJobs(): Promise<void> {
  if (isDemoMode) return;
  try {
    const { data: stuckJobs } = await supabase!
      .from('user_import_jobs')
      .select('id, school_id, created_by, duplicate_mode, target_role')
      .in('status', ['queued', 'processing'])
      .limit(20);

    for (const j of stuckJobs || []) {
      const id = j.id as string;
      if (activeJobWorkers.has(id)) continue;
      const worker = processImportWorker({
        jobId: id,
        schoolId: j.school_id as string,
        adminId: (j.created_by as string | null) || '',
        actorRole: 'admin',
        duplicateMode: (j.duplicate_mode as BulkImportDuplicateMode) || 'skip_existing',
        targetRole: j.target_role as BulkImportTargetRole,
      }).finally(() => activeJobWorkers.delete(id));
      activeJobWorkers.set(id, worker);
    }
  } catch {
    /* Optional before Migration 010 */
  }
}

export async function listImportJobs(schoolId: string, adminId?: string): Promise<BulkImportJob[]> {
  if (isDemoMode) {
    return demoStore.userImportJobs
      .filter((j) => j.schoolId === schoolId)
      .map((j) => {
        const slipId = jobSlipIds.get(j.id);
        const hasActive = adminId
          ? credentialSlipService.hasActiveSlip(slipId, schoolId, adminId)
          : false;
        return {
          ...j,
          hasCredentialSlip: hasActive,
          credentialSlipId: hasActive ? slipId : undefined,
        };
      });
  }

  try {
    const { data, error } = await supabase!
      .from('user_import_jobs')
      .select('*')
      .eq('school_id', schoolId)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error || !Array.isArray(data)) return [];
    return (data as Array<Record<string, unknown>>).map((r) =>
      mapSupabaseJobRow(r, undefined, adminId)
    );
  } catch {
    return [];
  }
}

export async function getImportJobById(
  jobId: string,
  schoolId: string,
  adminId?: string
): Promise<BulkImportJob | null> {
  if (isDemoMode) {
    const found = demoStore.userImportJobs.find((j) => j.id === jobId && j.schoolId === schoolId);
    if (!found) return null;
    const rows = demoStore.userImportRows
      .filter((r) => r.jobId === jobId && r.schoolId === schoolId)
      .sort((a, b) => a.rowNumber - b.rowNumber)
      .slice(0, 100)
      .map(mapImportRowRecord);
    const slipId = jobSlipIds.get(found.id);
    const hasActive = adminId
      ? credentialSlipService.hasActiveSlip(slipId, schoolId, adminId)
      : false;
    return {
      ...found,
      hasCredentialSlip: hasActive,
      credentialSlipId: hasActive ? slipId : undefined,
      sampleRows: rows,
    };
  }

  const { data: jobRow } = await supabase!
    .from('user_import_jobs')
    .select('*')
    .eq('id', jobId)
    .eq('school_id', schoolId)
    .maybeSingle();

  if (!jobRow) return null;

  const { data: rowData } = await supabase!
    .from('user_import_rows')
    .select('*')
    .eq('job_id', jobId)
    .eq('school_id', schoolId)
    .order('row_number', { ascending: true })
    .limit(100);

  const sampleRows = (rowData || []).map((r) => mapImportRowRecord(r as Record<string, unknown>));
  return mapSupabaseJobRow(jobRow as Record<string, unknown>, sampleRows, adminId);
}

export async function buildImportErrorReportCsv(
  jobId: string,
  schoolId: string
): Promise<string | null> {
  let rows: BulkImportRowSummary[] = [];
  if (isDemoMode) {
    const job = demoStore.userImportJobs.find((j) => j.id === jobId && j.schoolId === schoolId);
    if (!job) return null;
    rows = demoStore.userImportRows
      .filter(
        (r) =>
          r.jobId === jobId &&
          r.schoolId === schoolId &&
          ['invalid', 'duplicate_in_file', 'failed', 'skipped'].includes(r.rowStatus)
      )
      .sort((a, b) => a.rowNumber - b.rowNumber)
      .map(mapImportRowRecord);
  } else {
    const { data: jobRow } = await supabase!
      .from('user_import_jobs')
      .select('id')
      .eq('id', jobId)
      .eq('school_id', schoolId)
      .maybeSingle();
    if (!jobRow) return null;
    const { data } = await supabase!
      .from('user_import_rows')
      .select('*')
      .eq('job_id', jobId)
      .eq('school_id', schoolId)
      .in('row_status', ['invalid', 'duplicate_in_file', 'failed', 'skipped'])
      .order('row_number', { ascending: true })
      .limit(5000);
    rows = (data || []).map((r) => mapImportRowRecord(r as Record<string, unknown>));
  }

  const esc = (val?: string | number | null) => {
    const s = val === undefined || val === null ? '' : String(val);
    return `"${s.replace(/"/g, '""')}"`;
  };

  const lines = [
    'row_number,row_status,full_name,admission_number,email,login_identifier,validation_errors,execution_error',
    ...rows.map((r) =>
      [
        r.rowNumber,
        esc(r.rowStatus),
        esc(r.fullName),
        esc(r.admissionNumber),
        esc(r.email),
        esc(r.loginIdentifier),
        esc(r.validationErrors.join(' | ')),
        esc(r.errorMessage),
      ].join(',')
    ),
  ];
  return lines.join('\r\n');
}

export async function reissueCredentialsForImportJob(params: {
  jobId: string;
  schoolId: string;
  adminId: string;
  actorRole: string;
  offset?: number;
  limit?: number;
}): Promise<{
  slipId: string;
  expiresAt: string;
  count: number;
  totalCreated?: number;
  hasMore?: boolean;
  nextOffset?: number | null;
}> {
  const job = await getImportJobById(params.jobId, params.schoolId, params.adminId);
  if (!job) throw new BulkImportError('Import job not found in your school.', 404);

  const requestedOffset = Math.max(0, params.offset || 0);
  const requestedLimit =
    params.limit !== undefined ? Math.min(2000, Math.max(1, params.limit)) : undefined;

  let createdUserIds: Array<{ userId: string; rowNumber: number; loginIdentifier: string }> = [];
  let totalCreatedCount = 0;

  if (isDemoMode) {
    const allCreated = demoStore.userImportRows
      .filter(
        (r) =>
          r.jobId === params.jobId &&
          r.schoolId === params.schoolId &&
          r.rowStatus === 'created' &&
          r.createdUserId
      )
      .sort((a, b) => a.rowNumber - b.rowNumber)
      .map((r) => ({
        userId: r.createdUserId!,
        rowNumber: r.rowNumber,
        loginIdentifier: r.loginIdentifier || r.email || '',
      }));
    totalCreatedCount = allCreated.length;
    createdUserIds =
      requestedLimit !== undefined
        ? allCreated.slice(requestedOffset, requestedOffset + requestedLimit)
        : allCreated.slice(requestedOffset);
  } else if (requestedLimit !== undefined) {
    const { data, count, error } = await supabase!
      .from('user_import_rows')
      .select('row_number, created_user_id, login_identifier', { count: 'exact' })
      .eq('job_id', params.jobId)
      .eq('school_id', params.schoolId)
      .eq('row_status', 'created')
      .not('created_user_id', 'is', null)
      .order('row_number', { ascending: true })
      .range(requestedOffset, requestedOffset + requestedLimit - 1);
    if (error) throw error;
    totalCreatedCount = typeof count === 'number' ? count : (data || []).length;
    createdUserIds = (data || []).map((r: Record<string, unknown>) => ({
      userId: r.created_user_id as string,
      rowNumber: Number(r.row_number),
      loginIdentifier: (r.login_identifier as string | null) || '',
    }));
  } else {
    // Full paginated sweep across all eligible created rows (never truncated at 500)
    const CHUNK = 500;
    for (let cursor = requestedOffset; cursor < 25_000; cursor += CHUNK) {
      const { data, count, error } = await supabase!
        .from('user_import_rows')
        .select('row_number, created_user_id, login_identifier', { count: 'exact' })
        .eq('job_id', params.jobId)
        .eq('school_id', params.schoolId)
        .eq('row_status', 'created')
        .not('created_user_id', 'is', null)
        .order('row_number', { ascending: true })
        .range(cursor, cursor + CHUNK - 1);
      if (error) throw error;
      if (cursor === requestedOffset && typeof count === 'number') {
        totalCreatedCount = count;
      }
      const chunk = (data || []) as Array<Record<string, unknown>>;
      for (const r of chunk) {
        createdUserIds.push({
          userId: r.created_user_id as string,
          rowNumber: Number(r.row_number),
          loginIdentifier: (r.login_identifier as string | null) || '',
        });
      }
      if (chunk.length < CHUNK) break;
    }
    if (totalCreatedCount === 0) totalCreatedCount = createdUserIds.length;
  }

  const entries: OneTimeCredentialEntry[] = [];

  if (isDemoMode) {
    for (const item of createdUserIds) {
      const newPwd = generateStrongTemporaryPassword();
      const u = demoStore.users.find(
        (usr) => usr.id === item.userId && usr.schoolId === params.schoolId
      );
      if (!u || !u.mustChangePassword) continue;
      demoStore.demoPasswords.set(u.id, newPwd);
      u.mustChangePassword = true;
      u.credentialVersion = (u.credentialVersion || 1) + 1;
      entries.push({
        rowNumber: item.rowNumber,
        userId: u.id,
        fullName: u.fullName,
        role: u.role === 'teacher' ? 'teacher' : 'student',
        admissionNumber: u.admissionNumber,
        classLevel: u.classLevel,
        section: u.section,
        loginIdentifier: u.loginIdentifier || u.email,
        authEmail: u.email,
        temporaryPassword: newPwd,
        mustChangePassword: true,
      });
    }
  } else {
    // Batch-fetch pending first-login profiles in 200-ID chunks rather than N serial selects
    const profileById = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < createdUserIds.length; i += 200) {
      const batchIds = createdUserIds.slice(i, i + 200).map((c) => c.userId);
      const { data: profs } = await supabase!
        .from('profiles')
        .select(
          'id, role, full_name, email, admission_number, login_identifier, section, must_change_password, student_profiles(class_level)'
        )
        .eq('school_id', params.schoolId)
        .eq('must_change_password', true)
        .in('id', batchIds);
      for (const prof of (profs || []) as Array<Record<string, unknown>>) {
        profileById.set(String(prof.id), prof);
      }
    }

    for (const item of createdUserIds) {
      const prof = profileById.get(item.userId);
      if (!prof) continue; // Do NOT reset passwords of users who already changed their password!
      const newPwd = generateStrongTemporaryPassword();
      const { error: updAuthErr } = await supabase!.auth.admin.updateUserById(item.userId, {
        password: newPwd,
        email_confirm: true,
      });
      if (updAuthErr) continue;

      const sp = prof.student_profiles as { class_level?: number } | Array<{ class_level?: number }> | null;
      const cls = Array.isArray(sp) ? sp[0]?.class_level : sp?.class_level;
      entries.push({
        rowNumber: item.rowNumber,
        userId: prof.id as string,
        fullName: prof.full_name as string,
        role: prof.role === 'teacher' ? 'teacher' : 'student',
        admissionNumber: (prof.admission_number as string | null) ?? undefined,
        classLevel: cls,
        section: (prof.section as string | null) ?? undefined,
        loginIdentifier: (prof.login_identifier as string | null) || item.loginIdentifier,
        authEmail: (prof.email as string | null) || item.loginIdentifier,
        temporaryPassword: newPwd,
        mustChangePassword: true,
      });
    }
  }

  if (entries.length === 0) {
    throw new BulkImportError(
      'No pending first-login accounts found to reissue credentials for in this import job.',
      400
    );
  }

  const slip = credentialSlipService.appendToSlip({
    schoolId: params.schoolId,
    adminId: params.adminId,
    jobId: params.jobId,
    newEntries: entries,
  })!;
  jobSlipIds.set(params.jobId, slip.slipId);

  const hasMore =
    requestedLimit !== undefined ? requestedOffset + createdUserIds.length < totalCreatedCount : false;
  const nextOffset = hasMore ? requestedOffset + createdUserIds.length : null;

  await recordAuditLog({
    schoolId: params.schoolId,
    actorId: params.adminId,
    actorRole: params.actorRole,
    action: 'users.credentials.reissued',
    targetType: 'user_import_job',
    targetId: params.jobId,
    metadata: { reissuedCount: entries.length, offset: requestedOffset },
  });

  return {
    ...slip,
    totalCreated: totalCreatedCount,
    hasMore,
    nextOffset,
  };
}
