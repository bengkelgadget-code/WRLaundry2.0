/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{vue,js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: 'rgb(var(--rgb-brand-600) / <alpha-value>)',
          50: 'rgb(var(--rgb-brand-50) / <alpha-value>)',
          100: 'rgb(var(--rgb-brand-100) / <alpha-value>)',
          200: 'rgb(var(--rgb-brand-200) / <alpha-value>)',
          300: 'rgb(var(--rgb-brand-300) / <alpha-value>)',
          400: 'rgb(var(--rgb-brand-400) / <alpha-value>)',
          500: 'rgb(var(--rgb-brand-500) / <alpha-value>)',
          600: 'rgb(var(--rgb-brand-600) / <alpha-value>)',
          700: 'rgb(var(--rgb-brand-700) / <alpha-value>)',
          800: 'rgb(var(--rgb-brand-800) / <alpha-value>)',
          900: 'rgb(var(--rgb-brand-900) / <alpha-value>)',
        },
        surface: {
          DEFAULT: 'rgb(var(--rgb-surface) / <alpha-value>)',
          subtle: 'rgb(var(--rgb-surface-subtle) / <alpha-value>)',
          muted: 'rgb(var(--rgb-surface-muted) / <alpha-value>)',
        },
        ink: {
          DEFAULT: 'rgb(var(--rgb-ink) / <alpha-value>)',
          secondary: 'rgb(var(--rgb-ink-secondary) / <alpha-value>)',
          body: 'rgb(var(--rgb-ink-body) / <alpha-value>)',
        },
        muted: {
          DEFAULT: 'rgb(var(--rgb-muted) / <alpha-value>)',
          subtle: 'rgb(var(--rgb-muted-subtle) / <alpha-value>)',
        },
        line: {
          DEFAULT: 'rgb(var(--rgb-line) / <alpha-value>)',
          strong: 'rgb(var(--rgb-line-strong) / <alpha-value>)',
        },
        success: {
          50: '#ecfdf5',
          100: '#d1fae5',
          200: '#a7f3d0',
          500: '#10b981',
          600: '#059669',
          700: '#047857',
          800: '#065f46',
        },
        warning: {
          50: '#fffbeb',
          100: '#fef3c7',
          200: '#fde68a',
          500: '#f59e0b',
          600: '#d97706',
          700: '#b45309',
          800: '#92400e',
        },
        danger: {
          50: '#fff1f2',
          100: '#ffe4e6',
          200: '#fecdd3',
          500: '#f43f5e',
          600: '#e11d48',
          700: '#be123c',
          800: '#9f1239',
        },
        info: {
          50: '#f0f9ff',
          100: '#e0f2fe',
          200: '#bae6fd',
          500: '#0ea5e9',
          600: '#0284c7',
          700: '#0369a1',
          800: '#075985',
        },
      },
      boxShadow: {
        xs: '0 1px 2px 0 rgb(15 23 42 / 0.04)',
        sm: '0 1px 3px 0 rgb(15 23 42 / 0.06), 0 1px 2px -1px rgb(15 23 42 / 0.04)',
        md: '0 4px 12px -2px rgb(15 23 42 / 0.08), 0 2px 6px -2px rgb(15 23 42 / 0.04)',
      },
      transitionDuration: {
        120: '120ms',
        140: '140ms',
        150: '150ms',
        200: '200ms',
        250: '250ms',
      },
      transitionTimingFunction: {
        smooth: 'cubic-bezier(0.16, 1, 0.3, 1)',
      },
    },
  },
  plugins: [],
}

