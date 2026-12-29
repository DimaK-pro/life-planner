// The same ramps cover utility styles in pages, overlays and React portals.
const ramp = (hex) => Object.fromEntries(
  [50,100,200,300,400,500,600,700,800,900,950].map((step,i)=>[step, '#'+hex.split(' ')[i]])
);
const neutral = ramp('f6f7fa eef1f6 e0e5ec c3cdd9 91a2b7 606d80 46546a 303744 1c2028 171a21 11141b');
const ocean = ramp('eef6fb ddecf6 bdddea 95c7ed 6ba8d5 3379ae 205e94 164c7a 1d4161 17334d 102338');
const peach = ramp('fff5f1 ffe6df ffcebf ffb59e f19b82 d76e52 ac4b32 993f29 743322 512d28 36221f');
const colors = Object.fromEntries([
  ...['gray','slate','zinc','neutral','stone'].map(name=>[name,neutral]),
  ...['blue','indigo','purple','violet','fuchsia','cyan','sky','teal','green','emerald','lime'].map(name=>[name,ocean]),
  ...['red','pink','rose','yellow','amber','orange'].map(name=>[name,peach]),
]);
/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './frontend/**/*.{js,ts,jsx,tsx}', // Your React components
    './app/views/**/*.erb', // Any .erb templates that might remain
  ],
  theme: {
    extend: {
      colors,
      spacing: {
        sidebar: '22rem',
      },
      keyframes: {
        'scale-in': {
          '0%': { transform: 'scale(0.8)', opacity: '0.5' },
          '50%': { transform: 'scale(1.1)' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'inbox-row-in': {
          '0%': { opacity: '0', transform: 'translateY(-5px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'scale-in': 'scale-in 0.3s ease-out',
        'fade-in': 'fade-in 0.3s ease-out',
        'inbox-row-in': 'inbox-row-in 0.22s ease-out',
      },
    },
  },
  plugins: [],
  // theme: {
  //   extend: {
  //     colors: {
  //       // Override the default colors in dark mode
  //       gray: {
  //         50: '#f9f9f9',  // Lightest gray (near white)
  //         100: '#f0f0f0', // Lighter gray
  //         200: '#e0e0e0', // Lighter gray
  //         300: '#c0c0c0', // Light gray
  //         400: '#a0a0a0', // Gray
  //         500: '#808080', // Neutral gray
  //         600: '#606060', // Darker gray
  //         700: '#404040', // Even darker gray
  //         800: '#202020', // Near black
  //         900: '#101010', // Darkest gray (almost black)
  //       },
  //       background: {
  //         DEFAULT: '#000000', // Black background in dark mode
  //       },
  //       text: {
  //         DEFAULT: '#ffffff', // White text in dark mode
  //       },
  //     },
  //   },
  // },
}
