import type { Config } from 'tailwindcss';
import uiConfig from '../../packages/ui/tailwind.config';

const config: Config = {
  ...uiConfig,
  content: [
    '../../packages/ui/src/components/**/*.{ts,tsx}',
    './src/renderer/**/*.{html,ts,tsx}',
  ],
};

export default config;
