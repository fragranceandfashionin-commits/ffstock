import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'JSXOpeningElement[name.name="input"] > JSXAttribute[name.name="type"][value.value="number"]',
          message:
            'Use QuantityInput from @/components/ui instead of <input type="number"> to prevent scroll-wheel mutation.',
        },
        {
          selector:
            'JSXOpeningElement[name.name="input"] > JSXAttribute[name.name="type"] > JSXExpressionContainer > Literal[value="number"]',
          message:
            'Use QuantityInput from @/components/ui instead of <input type={"number"}> to prevent scroll-wheel mutation.',
        },
      ],
    },
  },
  {
    extends: [js.configs.recommended],
    files: ['scripts/*.js', '*.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  }
);
