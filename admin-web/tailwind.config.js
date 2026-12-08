/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        dairy: {
          cream: '#FBFBF7',
          green: '#1B6B3A',
          mint: '#E7F5EC',
          amber: '#D97706',
        },
      },
    },
  },
  plugins: [],
};
