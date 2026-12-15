import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  login,
  signup,
  logout,
  getMe,
  updateMe,
  changePassword,
  switchSchoolContext,
  refreshSession,
  getAuthMode,
  confirmRecoveryPassword,
} from '../controllers/auth.controller';
import { requireAuth } from '../middleware/auth.middleware';
import { validate } from '../middleware/validate.middleware';
import { z } from 'zod';

const router = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:
    process.env.NODE_ENV === 'test' && process.env.ENABLE_AUTH_RATE_LIMIT_IN_TEST !== 'true'
      ? 1000
      : 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many authentication attempts. Please try again later.' },
});

const loginSchema = z
  .object({
    email: z.string().email('Invalid email address').optional(),
    identifier: z.string().min(2, 'Enter email or school login ID').max(160).optional(),
    password: z.string().min(6, 'Password must be at least 6 characters'),
  })
  .refine((v) => Boolean(v.email || v.identifier), {
    message: 'Email or school login ID is required.',
  });

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(6, 'Current password is required'),
    newPassword: z
      .string()
      .min(8, 'New password must be at least 8 characters')
      .max(100, 'New password is too long'),
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'New password must be different from your temporary or current password.',
  });

const refreshSchema = z.object({
  refreshToken: z.string().min(10, 'Invalid refresh token'),
});

const recoveryConfirmSchema = z.object({
  accessToken: z.string().min(20).optional(),
  code: z.string().min(6).optional(),
  tokenHash: z.string().min(6).optional(),
  type: z.enum(['recovery', 'invite', 'signup']).optional(),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(100),
}).refine((v) => Boolean(v.accessToken || v.code || v.tokenHash), {
  message: 'A valid recovery token or verification code is required.',
});

const updateMeSchema = z.object({
  classLevel: z.union([z.literal(11), z.literal(12)]).optional(),
  languagePreference: z.enum(['auto', 'english', 'gujarati', 'hindi']).optional(),
});

const switchSchoolSchema = z.object({
  schoolId: z.string().min(1, 'Target schoolId is required'),
});

const signupSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(120),
  email: z.string().trim().email('Valid email address is required').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters').max(100),
  classLevel: z.union([z.literal(11), z.literal(12)]).optional().default(11),
});

router.get('/mode', getAuthMode);
router.post('/login', authLimiter, validate(loginSchema), login);
router.post('/signup', authLimiter, validate(signupSchema), signup);
router.post('/refresh', authLimiter, validate(refreshSchema), refreshSession);
router.post('/reset-password-confirm', authLimiter, validate(recoveryConfirmSchema), confirmRecoveryPassword);
router.post('/logout', requireAuth, logout);
router.get('/me', requireAuth, getMe);
router.patch('/me', requireAuth, validate(updateMeSchema), updateMe);
router.post('/change-password', requireAuth, validate(changePasswordSchema), changePassword);
router.post('/switch-school', requireAuth, validate(switchSchoolSchema), switchSchoolContext);

export default router;
