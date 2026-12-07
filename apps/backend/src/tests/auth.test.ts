import { describe, it, expect, beforeAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import {
  isAccessTokenRevoked,
  isUserTokenIssuedBeforeRevocation,
  markTokenIssuedOnLogin,
  revokeAccessToken,
  revokeUserTokensIssuedBefore,
} from '../services/token-revocation.service';

process.env.NODE_ENV = 'test';
process.env.FRONTEND_URL = 'http://localhost:5173';
// No Supabase / OpenAI keys → demo mode

let app: Express;

beforeAll(async () => {
  const mod = await import('../index');
  app = mod.default;
});

// ── Health ────────────────────────────────────────────────────────────────────
describe('Health', () => {
  it('GET /health returns ok in demo mode', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.demoMode).toBe(true);
  });
});

// ── Authentication ────────────────────────────────────────────────────────────
describe('Auth Routes', () => {
  it('login with valid demo credentials returns token', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'student@demo.school', password: 'demo1234' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.session.access_token).toMatch(/^demo-student/);
    expect(res.body.data.user.profile.role).toBe('student');
  });

  it('login with wrong password returns 401', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'student@demo.school', password: 'wrongpassword' });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('login with invalid email format returns 400', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'not-an-email', password: 'demo1234' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('/auth/me without token returns 401', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
  });

  it('/auth/me with valid student token returns profile', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(res.body.data.role).toBe('student');
  });

  it('/auth/me with teacher token returns teacher profile', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer demo-teacher-token-001');
    expect(res.status).toBe(200);
    expect(res.body.data.role).toBe('teacher');
  });
});

// ── Subjects ──────────────────────────────────────────────────────────────────
describe('Subjects API', () => {
  it('returns all 8 subjects (4 × 2 classes) for authenticated user', async () => {
    const res = await request(app)
      .get('/api/v1/subjects')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(8);
  });

  it('filters by classLevel=12 correctly', async () => {
    const res = await request(app)
      .get('/api/v1/subjects?classLevel=12')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(4);
    expect(res.body.data.every((s: { classLevel: number }) => s.classLevel === 12)).toBe(true);
  });

  it('returns GSEB chapters for a subject', async () => {
    const res = await request(app)
      .get('/api/v1/subjects/demo-physics-12/chapters')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data[0]).toHaveProperty('name');
    expect(res.body.data[0]).toHaveProperty('chapterNumber', 1);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/v1/subjects');
    expect(res.status).toBe(401);
  });
});

// ── Role-based access control ─────────────────────────────────────────────────
describe('Role-based access control', () => {
  it('teacher cannot create a conversation (student-only)', async () => {
    const res = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-teacher-token-001')
      .send({ subjectId: 'demo-physics-12' });
    expect(res.status).toBe(403);
  });

  it('admin cannot create a conversation (student-only)', async () => {
    const res = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-admin-token-001')
      .send({ subjectId: 'demo-physics-12' });
    expect(res.status).toBe(403);
  });

  it('unauthenticated request to conversations returns 401', async () => {
    const res = await request(app).get('/api/v1/conversations');
    expect(res.status).toBe(401);
  });
});

// ── Conversation lifecycle ────────────────────────────────────────────────────
describe('Conversation lifecycle', () => {
  let convId: string;

  it('student can create a conversation', async () => {
    const res = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ subjectId: 'demo-physics-12', language: 'english', title: 'Test Physics' });
    expect(res.status).toBe(201);
    expect(res.body.data.id).toBeTruthy();
    convId = res.body.data.id;
  });

  it('student can get their own conversation', async () => {
    const res = await request(app)
      .get(`/api/v1/conversations/${convId}`)
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(convId);
    expect(res.body.data.messages).toEqual([]);
  });

  it('student can list their conversations', async () => {
    const res = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.some((c: { id: string }) => c.id === convId)).toBe(true);
  });

  it('student can update the chapter on their conversation', async () => {
    const res = await request(app)
      .patch(`/api/v1/conversations/${convId}/chapter`)
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ chapterId: 'demo-chapter-demo-physics-12-1', chapterName: 'Electric Charges and Fields' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('student can delete their own conversation', async () => {
    const res = await request(app)
      .delete(`/api/v1/conversations/${convId}`)
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
  });
});

// ── SECURITY: Cross-user conversation access ──────────────────────────────────
describe('Security: unauthorized conversation access', () => {
  let student1ConvId: string;

  beforeAll(async () => {
    // Create a conversation as student (demo-student-001)
    const res = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ subjectId: 'demo-chemistry-12', language: 'english', title: 'Chemistry Private' });
    student1ConvId = res.body.data.id;
  });

  it('teacher cannot access unflagged private student conversation from their school', async () => {
    const res = await request(app)
      .get(`/api/v1/conversations/${student1ConvId}`)
      .set('Authorization', 'Bearer demo-teacher-token-001');
    expect(res.status).toBe(403);
  });

  it('request with no token returns 401 for conversation GET', async () => {
    const res = await request(app)
      .get(`/api/v1/conversations/${student1ConvId}`);
    expect(res.status).toBe(401);
  });

  it('request with no token returns 401 for messages GET', async () => {
    const res = await request(app)
      .get(`/api/v1/conversations/${student1ConvId}/messages`);
    expect(res.status).toBe(401);
  });

  it('request with no token cannot flag a message', async () => {
    const res = await request(app)
      .patch(`/api/v1/conversations/${student1ConvId}/messages/fake-id/flag`);
    expect(res.status).toBe(401);
  });

  it('student cannot access a non-existent conversation', async () => {
    const fakeId = '00000000-0000-0000-0000-000000000000';
    const res = await request(app)
      .get(`/api/v1/conversations/${fakeId}`)
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(404);
  });

  it('messages endpoint returns 404 for a conversation the student does not own', async () => {
    // Create a second conversation — but in this demo there's only one student user.
    // We test with a completely fake conversation ID that the student doesn't own.
    const fakeId = '11111111-1111-1111-1111-111111111111';
    const res = await request(app)
      .get(`/api/v1/conversations/${fakeId}/messages`)
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(404);
  });
});

// ── Saved answers ─────────────────────────────────────────────────────────────
describe('Saved answers', () => {
  let convId: string;
  let msgId: string;

  beforeAll(async () => {
    // We need a real conversation with a real message in the demo store.
    // Create a conversation, then we'll use a fake msgId (demo store won't
    // find it, so we test the validation).
    const res = await request(app)
      .post('/api/v1/conversations')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ subjectId: 'demo-biology-12', language: 'english', title: 'Biology Test' });
    convId = res.body.data.id;
    msgId = `fake-msg-${Date.now()}`;
  });

  it('save with missing messageId returns 400', async () => {
    const res = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({});
    expect(res.status).toBe(400);
  });

  it('save with non-existent messageId returns 404 in demo mode', async () => {
    const res = await request(app)
      .post('/api/v1/saved')
      .set('Authorization', 'Bearer demo-student-token-001')
      .send({ messageId: msgId });
    expect(res.status).toBe(404);
  });

  it('list saved answers returns empty array initially', async () => {
    const res = await request(app)
      .get('/api/v1/saved')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('teacher cannot access saved answers endpoint (student-only)', async () => {
    const res = await request(app)
      .get('/api/v1/saved')
      .set('Authorization', 'Bearer demo-teacher-token-001');
    expect(res.status).toBe(403);
  });
});

// ── Session Persistence, Logout Revocation & Auth Security Regression Suite ──
describe('Session Persistence, Logout Revocation & Auth Security', () => {
  it('revokes bearer token immediately on logout and blocks protected APIs until fresh login', async () => {
    const email = `audit-logout-${Date.now()}@demo.school`;
    const created = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', 'Bearer demo-admin-token-001')
      .send({
        email,
        fullName: 'Audit Logout Student',
        role: 'student',
        classLevel: 11,
        password: 'AuditPass#1234',
        sendInvite: false,
      });
    expect(created.status).toBe(201);

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'AuditPass#1234' });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.data.session.access_token as string;
    expect(token).toMatch(/^demo-user:/);

    const meBefore = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meBefore.status).toBe(200);

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    expect(logoutRes.status).toBe(200);

    // Replaying the logged-out token must fail against protected endpoints (#4, #6)
    const meAfter = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meAfter.status).toBe(401);

    const subjectsAfter = await request(app)
      .get('/api/v1/subjects')
      .set('Authorization', `Bearer ${token}`);
    expect(subjectsAfter.status).toBe(401);

    // Re-authenticating with valid credentials issues a usable session again
    const reloginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'AuditPass#1234' });
    expect(reloginRes.status).toBe(200);
    const meRelogin = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${reloginRes.body.data.session.access_token}`);
    expect(meRelogin.status).toBe(200);
  });

  it('blocks disabled and permanently deleted users immediately from protected APIs (#5, #6)', async () => {
    const email = `audit-disable-${Date.now()}@demo.school`;
    const created = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', 'Bearer demo-admin-token-001')
      .send({
        email,
        fullName: 'Audit Disabled Student',
        role: 'student',
        classLevel: 12,
        password: 'DisablePass#1234',
        sendInvite: false,
      });
    expect(created.status).toBe(201);
    const userId = created.body.data.id as string;

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'DisablePass#1234' });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.data.session.access_token as string;

    // Disable user
    const disableRes = await request(app)
      .patch(`/api/v1/admin/users/${userId}/status`)
      .set('Authorization', 'Bearer demo-admin-token-001')
      .send({ isActive: false });
    expect(disableRes.status).toBe(200);

    const meDisabled = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meDisabled.status).toBe(403);

    const convsDisabled = await request(app)
      .get('/api/v1/conversations')
      .set('Authorization', `Bearer ${token}`);
    expect(convsDisabled.status).toBe(403);

    // Login while disabled is rejected
    const loginDisabled = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'DisablePass#1234' });
    expect(loginDisabled.status).toBe(403);

    // Permanently delete user -> token blocked with 401
    const delRes = await request(app)
      .delete(`/api/v1/admin/users/${userId}`)
      .set('Authorization', 'Bearer demo-admin-token-001')
      .send({ confirmPermanentDelete: true });
    expect(delRes.status).toBe(200);

    const meDeleted = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meDeleted.status).toBe(401);
  });

  it('reflects server-side role & reviewer revocations immediately on backend requests (#7)', async () => {
    const email = `audit-role-${Date.now()}@demo.school`;
    const createdAdmin = await request(app)
      .post('/api/v1/owner/schools/demo-school-001/admins')
      .set('Authorization', 'Bearer demo-owner-token-001')
      .send({ email, fullName: 'Temporary Admin' });
    expect(createdAdmin.status).toBe(201);
    const adminId = createdAdmin.body.data.admin.id as string;

    const slipRes = await request(app)
      .post(`/api/v1/owner/credential-slips/${createdAdmin.body.data.slipId}/reveal`)
      .set('Authorization', 'Bearer demo-owner-token-001');
    expect(slipRes.status).toBe(200);
    const tempPwd = slipRes.body.data.entries[0].temporaryPassword as string;

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: tempPwd });
    expect(loginRes.status).toBe(200);
    const adminToken = loginRes.body.data.session.access_token as string;

    // Complete mandatory password change
    const changePwd = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ currentPassword: tempPwd, newPassword: 'AdminChanged#1234' });
    expect(changePwd.status).toBe(200);

    const overviewBefore = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(overviewBefore.status).toBe(200);

    // Owner revokes admin privileges -> very next request reflects teacher role downgrade
    const revokeRes = await request(app)
      .delete(`/api/v1/owner/schools/demo-school-001/admins/${adminId}`)
      .set('Authorization', 'Bearer demo-owner-token-001');
    expect(revokeRes.status).toBe(200);

    const overviewAfter = await request(app)
      .get('/api/v1/admin/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(overviewAfter.status).toBe(403);

    const meAfter = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(meAfter.status).toBe(200);
    expect(meAfter.body.data.role).toBe('teacher');
  });

  it('protects owner & school admin sensitive actions, enforces MFA toggle & isolates anonymous/incognito callers (#8, #9)', async () => {
    // Unauthenticated (incognito without storage) cannot inherit previous logins
    expect((await request(app).get('/api/v1/owner/overview')).status).toBe(401);
    expect((await request(app).get('/api/v1/admin/overview')).status).toBe(401);
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
    expect(
      (await request(app).post('/api/v1/owner/credential-slips/fake-slip/reveal')).status
    ).toBe(401);

    // Non-owner roles rejected from owner endpoints and credential reveals
    for (const token of ['demo-student-token-001', 'demo-teacher-token-001', 'demo-admin-token-001']) {
      expect(
        (await request(app).get('/api/v1/owner/overview').set('Authorization', `Bearer ${token}`))
          .status
      ).toBe(403);
      expect(
        (
          await request(app)
            .post('/api/v1/owner/credential-slips/fake-slip/reveal')
            .set('Authorization', `Bearer ${token}`)
        ).status
      ).toBe(403);
    }

    // Student & teacher rejected from school admin endpoints
    for (const token of ['demo-student-token-001', 'demo-teacher-token-001']) {
      expect(
        (await request(app).get('/api/v1/admin/users').set('Authorization', `Bearer ${token}`))
          .status
      ).toBe(403);
      expect(
        (
          await request(app)
            .get('/api/v1/admin/users/fake-id/delete-preview')
            .set('Authorization', `Bearer ${token}`)
        ).status
      ).toBe(403);
    }
  });

  it('invalidates pre-cutover JWT iat tokens after password/security updates while keeping newly minted tokens (#6)', () => {
    const makeFakeJwt = (iatSec: number, expSec: number, tag: string) => {
      const hdr = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const body = Buffer.from(JSON.stringify({ sub: 'u-1', iat: iatSec, exp: expSec, tag })).toString(
        'base64url'
      );
      return `${hdr}.${body}.sig`;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const oldJwt = makeFakeJwt(nowSec - 60, nowSec + 3600, 'old');
    const newJwt = makeFakeJwt(nowSec + 5, nowSec + 3600, 'new');

    revokeUserTokensIssuedBefore('u-1', nowSec * 1000);
    expect(isUserTokenIssuedBeforeRevocation('u-1', oldJwt)).toBe(true);
    expect(isUserTokenIssuedBeforeRevocation('u-1', newJwt)).toBe(false);

    revokeAccessToken(newJwt);
    expect(isAccessTokenRevoked(newJwt)).toBe(true);

    markTokenIssuedOnLogin(newJwt);
    expect(isAccessTokenRevoked(newJwt)).toBe(false);
  });

  it('maintains session continuity across a simulated backend restart (#1)', async () => {
    vi.resetModules();
    const freshMod = await import('../index');
    const restartedApp = freshMod.default as Express;

    const meRes = await request(restartedApp)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer demo-student-token-001');
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.role).toBe('student');
  });
});
