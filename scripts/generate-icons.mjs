/**
 * AI Code Editor — Icon Generator
 *
 * Generates all platform-specific icon files from the SVG source.
 *
 * Prerequisites:
 *   npm install sharp --no-save
 *
 * Usage:
 *   node scripts/generate-icons.mjs
 *
 * Generated files:
 *   resources/win32/code.ico        (Windows app icon)
 *   resources/darwin/code.icns       (macOS app icon)
 *   resources/linux/code.png         (Linux app icon, 512x512)
 *   resources/server/code-192.png    (Server icon, 192x192)
 *   resources/server/code-512.png    (Server icon, 512x512)
 *   resources/server/favicon.ico     (Favicon, 32x32)
 */

import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const svgPath = join(root, 'resources', 'ai-code-logo.svg');

if (!existsSync(svgPath)) {
	console.error(`SVG source not found: ${svgPath}`);
	process.exit(1);
}

const svgBuffer = readFileSync(svgPath);

// Try to load sharp
let sharp;
try {
	sharp = (await import('sharp')).default;
} catch {
	console.error('sharp is not installed. Install it with: npm install sharp --no-save');
	console.error('Then re-run: node scripts/generate-icons.mjs');
	process.exit(1);
}

const targets = [
	// Windows ICO (256x256 PNG embedded - Windows supports PNG-in-ICO)
	{ path: 'resources/win32/code.ico', size: 256, format: 'ico' },
	// macOS ICNS (512x512 PNG embedded)
	{ path: 'resources/darwin/code.icns', size: 512, format: 'png' },
	// Linux PNG
	{ path: 'resources/linux/code.png', size: 512, format: 'png' },
	// Server icons
	{ path: 'resources/server/code-192.png', size: 192, format: 'png' },
	{ path: 'resources/server/code-512.png', size: 512, format: 'png' },
	// Favicon (32x32 ICO)
	{ path: 'resources/server/favicon.ico', size: 32, format: 'ico' },
	// Windows thumbnail images
	{ path: 'resources/win32/code_150x150.png', size: 150, format: 'png' },
	{ path: 'resources/win32/code_70x70.png', size: 70, format: 'png' },
];

async function generatePng(size) {
	return sharp(svgBuffer)
		.resize(size, size)
		.png()
		.toBuffer();
}

async function generateIco(size) {
	// ICO format: header + directory entry + PNG data
	const png = await generatePng(size);
	const headerSize = 6;
	const dirEntrySize = 16;
	const header = Buffer.alloc(headerSize);
	header.writeUInt16LE(0, 0);     // reserved
	header.writeUInt16LE(1, 2);     // type: ICO
	header.writeUInt16LE(1, 4);     // count: 1 image

	const dirEntry = Buffer.alloc(dirEntrySize);
	dirEntry.writeUInt8(size >= 256 ? 0 : size, 0);   // width
	dirEntry.writeUInt8(size >= 256 ? 0 : size, 1);   // height
	dirEntry.writeUInt8(0, 2);       // color palette
	dirEntry.writeUInt8(0, 3);       // reserved
	dirEntry.writeUInt16LE(1, 4);    // color planes
	dirEntry.writeUInt16LE(32, 6);   // bits per pixel
	dirEntry.writeUInt32LE(png.length, 8);  // image size
	dirEntry.writeUInt32LE(headerSize + dirEntrySize, 12);  // image offset

	return Buffer.concat([header, dirEntry, png]);
}

console.log('Generating AI Code Editor icons from SVG...');

for (const target of targets) {
	try {
		const fullPath = join(root, target.path);
		let buffer;

		if (target.format === 'png') {
			buffer = await generatePng(target.size);
		} else if (target.format === 'ico') {
			buffer = await generateIco(target.size);
		}

		writeFileSync(fullPath, buffer);
		console.log(`  ✓ ${target.path} (${target.size}x${target.size})`);
	} catch (err) {
		console.error(`  ✗ ${target.path}: ${err.message}`);
	}
}

console.log('\nDone! All icons generated.');
console.log('Note: For macOS .icns, you may want to use iconutil for proper ICNS format:');
console.log('  mkdir iconset && sips -z 512 512 resources/darwin/code.png --out iconset/icon_512x512.png');
console.log('  iconutil -c icns iconset -o resources/darwin/code.icns');
