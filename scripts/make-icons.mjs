// Regenerates the PNG app icons in public/ from public/favicon.svg.
// Run with: node scripts/make-icons.mjs
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

const svg = await readFile(new URL('../public/favicon.svg', import.meta.url), 'utf8');
// Home-screen icons get their corners from the phone, so use a square background.
const square = Buffer.from(svg.replace('rx="112"', 'rx="0"'));
const out = (name) => new URL(`../public/${name}`, import.meta.url).pathname;

await sharp(square).resize(192, 192).png().toFile(out('icon-192.png'));
await sharp(square).resize(512, 512).png().toFile(out('icon-512.png'));
await sharp(square).resize(180, 180).png().toFile(out('apple-touch-icon.png'));
// Maskable icons are cropped to a circle on some Android launchers, so the whole kitty moves into the safe area.
const maskable = Buffer.from(svg.replace('rx="112"', 'rx="0"').replace('translate(16 80) scale(10)', 'translate(88 92) scale(7)'));
await sharp(maskable).resize(512, 512).png().toFile(out('icon-maskable-512.png'));
console.log('Icons written to public/');
