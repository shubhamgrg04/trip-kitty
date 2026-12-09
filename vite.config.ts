import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    cloudflare(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Trip Kitty',
        short_name: 'Trip Kitty',
        description: 'Split trip expenses with the people you travel with.',
        display: 'standalone',
        start_url: '/',
        // On Android, an installed app's three-button navigation bar takes this one colour, and the
        // manifest has no dark-mode variant. Charcoal sits quietly under both themes; cream would glare
        // under the dark one. The status bar still follows the page's theme-color tags in index.html.
        theme_color: '#22221E',
        background_color: '#F7F2EA',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // The offline copy of the app must never answer for the API.
        navigateFallbackDenylist: [/^\/api\//],
        // Showing notifications and opening the trip they are about (public/push-sw.js).
        importScripts: ['push-sw.js'],
      },
    }),
  ],
});
