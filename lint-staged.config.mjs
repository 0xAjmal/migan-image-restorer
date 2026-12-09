export default {
  'src/**/*.{ts,tsx}': [
    () => 'npm run typecheck',
    'npx vitest related --run',
  ],
};
