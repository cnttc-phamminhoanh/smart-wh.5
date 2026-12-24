import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

/**
 * Cấu hình ESLint cho UI (React + Vite).
 * Chạy: npm run lint  (thêm --fix để tự sửa: npm run lint:fix)
 */
export default [
  { ignores: ['node_modules/**', 'dist/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    plugins: {
      react,
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      // ESLint gốc không hiểu JSX, phải bật rule này kẻo báo sai "biến không dùng".
      'react/jsx-uses-vars': 'error',
      // Thành phần dùng trong JSX mà quên import (no-undef của ESLint không bắt được JSX).
      'react/jsx-no-undef': 'error',
      // Chỉ dùng 2 rule ổn định của react-hooks; bộ rule mới của plugin v6 còn nhiều
      // cảnh báo thử nghiệm, không phù hợp để chặn deploy.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-refresh/only-export-components': 'off',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      eqeqeq: ['error', 'smart'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  {
    // Script chạy bằng Node (ví dụ clean-css) thì có thêm biến môi trường Node.
    files: ['**/*.mjs', 'vite.config.js'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
];
