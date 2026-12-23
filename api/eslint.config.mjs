import js from '@eslint/js';
import globals from 'globals';

/**
 * Cấu hình ESLint cho API (Node, ESM).
 * Chạy: npm run lint  (thêm --fix để tự sửa: npm run lint:fix)
 */
export default [
  { ignores: ['node_modules/**', 'data/**', 'sql/**', 'coverage/**'] },
  js.configs.recommended,
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // API ghi log ra console là chủ đích (pm2 thu log).
      'no-console': 'off',
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
];
