import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Shared natural palette (light and dark)
        'family-bg':       'var(--family-bg)',
        'family-surface':  'var(--family-surface)',
        'family-surface2': 'var(--family-surface2)',
        'family-surface3': 'var(--family-surface3)',
        'family-text':     'var(--family-text)',
        'family-text2':    'var(--family-text2)',
        'family-text3':    'var(--family-text3)',
        'family-accent':   'var(--family-accent)',
        'family-sidebar':  'var(--family-sidebar)',
        'family-border': 'var(--family-border)',
        'family-border-ui': 'var(--family-border-ui)',
        'family-success': 'var(--family-success-text)',
        'family-warning': 'var(--family-warning-text)',
        'family-danger': 'var(--family-danger)',
        'family-warm': 'var(--family-warm)',
        'family-good': 'var(--family-good)',
        'family-bad': 'var(--family-bad)',
        // Legacy
        background: 'var(--family-bg)',
        surface: 'var(--family-surface)',
        'surface-2': 'var(--family-surface2)',
      },
      animation: {
        'bounce-once': 'bounce 0.5s ease-in-out 1',
        'scale-in':    'scaleIn 0.3s ease-out',
        'fade-in':     'fadeIn 0.3s ease-out',
        'pulse-green': 'pulseGreen 0.6s ease-out',
      },
      keyframes: {
        scaleIn:    { '0%': { transform: 'scale(0.8)', opacity: '0' }, '100%': { transform: 'scale(1)', opacity: '1' } },
        fadeIn:     { '0%': { opacity: '0' }, '100%': { opacity: '1' } },
        pulseGreen: { '0%': { backgroundColor: 'transparent' }, '50%': { backgroundColor: '#10b981' }, '100%': { backgroundColor: 'transparent' } },
      },
    },
  },
  plugins: [],
};

export default config;