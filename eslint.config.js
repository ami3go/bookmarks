import reactHooks from 'eslint-plugin-react-hooks';
import js from '@eslint/js';
import reactPlugin from 'eslint-plugin-react';

const browserGlobals = {
    Blob: 'readonly',
    CustomEvent: 'readonly',
    Element: 'readonly',
    Event: 'readonly',
    HTMLElement: 'readonly',
    HTMLInputElement: 'readonly',
    HTMLSelectElement: 'readonly',
    KeyboardEvent: 'readonly',
    MouseEvent: 'readonly',
    MutationObserver: 'readonly',
    Node: 'readonly',
    ResizeObserver: 'readonly',
    SVGElement: 'readonly',
    TextDecoder: 'readonly',
    TextEncoder: 'readonly',
    URL: 'readonly',
    cancelAnimationFrame: 'readonly',
    clearInterval: 'readonly',
    clearTimeout: 'readonly',
    console: 'readonly',
    document: 'readonly',
    fetch: 'readonly',
    globalThis: 'readonly',
    navigator: 'readonly',
    queueMicrotask: 'readonly',
    requestAnimationFrame: 'readonly',
    setInterval: 'readonly',
    setTimeout: 'readonly',
    window: 'readonly',
};

export default [
    {
        ignores: ['dist/**', 'release/**', '.ui-test-tmp/**', 'node_modules/**'],
    },
    js.configs.recommended,
    {
        files: ['src/**/*.{js,jsx}', 'tests-ui/**/*.{js,jsx,mjs}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            parserOptions: { ecmaFeatures: { jsx: true } },
            globals: {
                ...browserGlobals,
                process: 'readonly',
            },
        },
        plugins: {
            'react-hooks': reactHooks,
            react: reactPlugin,
        },
        rules: {
            'react-hooks/rules-of-hooks': 'error',
            'react-hooks/exhaustive-deps': 'error',
            'no-unused-vars': ['error', { caughtErrors: 'none', ignoreRestSiblings: true }],
            'react/jsx-uses-vars': 'error',
            'react/jsx-uses-react': 'error',
        },
        settings: {
            react: {
                version: '18.3',
            },
        },
    },
    {
        files: ['tests/**/*.mjs', 'build.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...browserGlobals,
                Buffer: 'readonly',
                process: 'readonly',
            },
        },
        rules: {
            'no-unused-vars': ['error', { caughtErrors: 'none', ignoreRestSiblings: true, argsIgnorePattern: '^_' }],
        },
    },
];
