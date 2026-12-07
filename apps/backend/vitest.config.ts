import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    poolOptions: {
      forks: {
        minForks: 1,
        maxForks: 1,
      },
    },
    testTimeout: 15000,
    hookTimeout: 25000,
    // Keep unit/integration test runs isolated from real staging/prod keys in .env
    env: {
      NODE_ENV: 'test',
      SUPABASE_URL: '',
      SUPABASE_PUBLISHABLE_KEY: '',
      SUPABASE_SECRET_KEY: '',
      SUPABASE_ANON_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
    },
  },
  resolve: {
    alias: {
      '@doubtsolver/shared': resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
});
