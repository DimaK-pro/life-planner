const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname, '../../public');
// Favicons use the unmodified light mark with a square, transparent viewport.
const lightSource = fs.readFileSync(path.join(dir, 'pace.svg'), 'utf8');
const favicon = lightSource.replace(
    'viewBox="31.25 25 137.5 110"',
    'viewBox="44 24 112 112"'
);
if (favicon === lightSource)
    throw new Error('Review favicon viewport after changing the mark');

// Derive both themes from one Illustrator export. Keep the gradient axes
// and peach check exactly as drawn, including its overhang on the right.
const dark = lightSource
    .replaceAll('#4184bd', '#b4e0ff')
    .replaceAll('#164c7a', '#4184bd')
    .replace('#dde7ed', '#334963');
const tiles = dark.match(/<rect\b[^>]*\/>/g);
const check = dark.match(/<path\b[^>]*\/>/g);
if (tiles?.length !== 9 || check?.length !== 1 || dark === lightSource)
    throw new Error('Review the 3 × 3 tile mark and palette');

function iconSvg(width) {
    if (width <= 48)
        return favicon.replace('<svg ', '<svg width="2048" height="2048" ');
    // Center the flat grid at the midpoint between the 100% and 75% marks.
    const scale = 6.9 * 0.875;
    return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="2048" height="2048" viewBox="0 0 1024 1024">
    ${dark.slice(dark.indexOf('<defs>'), dark.indexOf('</defs>'))}
    <linearGradient id="background" x1=".2" y1="0" x2=".8" y2="1">
    <stop stop-color="#293646"/><stop offset="1" stop-color="#0d111a"/></linearGradient>
    </defs>
    <rect width="1024" height="1024" fill="url(#background)"/>
    <g transform="translate(512 512) scale(${scale}) translate(-94.65 -80)">
        ${tiles.join('')}
        ${check[0]}
    </g>
    </svg>`;
}
function iconDirectory(frames) {
    const header = Buffer.alloc(6 + frames.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(frames.length, 4);
    let offset = header.length;
    frames.forEach(({ width, png }, i) => {
        const pos = 6 + i * 16;
        header[pos] = header[pos + 1] = width;
        header.writeUInt16LE(1, pos + 4);
        header.writeUInt16LE(32, pos + 6);
        header.writeUInt32LE(png.length, pos + 8);
        header.writeUInt32LE(offset, pos + 12);
        offset += png.length;
    });
    return Buffer.concat([header, ...frames.map((frame) => frame.png)]);
}
async function run() {
    const browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
        args: ['--disable-background-networking'],
    });
    try {
        const p = await browser.newPage({
            offline: true,
            viewport: { width: 1024, height: 1024 },
        });
        await p.setContent(
            '<style>body{margin:0}canvas{display:block}</style><canvas></canvas>'
        );
        const frames = [];
        for (const [width, file] of [
            [16, 'favicon-16.png'],
            [32, 'favicon-32.png'],
            [48, 'favicon-48.png'],
            [180, 'apple-touch-icon.png'],
            [192, 'life-planner-192.png'],
            [512, 'icon-logo.png'],
            [1024, 'life-planner-1024.png'],
        ]) {
            // Render at 2x the largest size first. Use the same sampled
            // flat artwork for every installation size.
            await p.evaluate(
                async ({ svg, width, variant }) => {
                    const alpha = variant === 'lpSmall';
                    if (!window[variant]) {
                        const picture = new Image();
                        picture.src =
                            'data:image/svg+xml;charset=utf-8,' +
                            encodeURIComponent(svg);
                        await picture.decode();
                        const master = document.createElement('canvas');
                        master.width = master.height = picture.naturalWidth;
                        master
                            .getContext('2d', { alpha })
                            .drawImage(picture, 0, 0);
                        window[variant] = master;
                    }
                    // Halve in stages so a small target cannot skip a narrow gap.
                    let image = window[variant];
                    while (image.width > width * 2) {
                        const half = document.createElement('canvas');
                        half.width = half.height = image.width / 2;
                        half.getContext('2d', { alpha }).drawImage(
                            image,
                            0,
                            0,
                            half.width,
                            half.height
                        );
                        image = half;
                    }
                    const canvas = document.querySelector('canvas');
                    canvas.width = canvas.height = width;
                    const ctx = canvas.getContext('2d', { alpha });
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(image, 0, 0, width, width);
                },
                {
                    svg: iconSvg(width),
                    width,
                    variant: width <= 48 ? 'lpSmall' : 'lpArtwork',
                }
            );
            const png = await p.locator('canvas').screenshot({
                path: path.join(dir, file),
                omitBackground: width <= 48,
            });
            if (width <= 48) frames.push({ width, png });
            if (width === 32)
                fs.writeFileSync(path.join(dir, 'favicon.png'), png);
        }
        const ico = iconDirectory(frames);
        for (const name of [
            'favicon.ico',
            'favicon-light.ico',
            'favicon-dark.ico',
        ]) {
            fs.writeFileSync(path.join(dir, name), ico);
        }
        fs.writeFileSync(path.join(dir, 'favicon.svg'), favicon);
        fs.writeFileSync(path.join(dir, 'pace-dark.svg'), dark);
    } finally {
        await browser.close();
    }
}
run().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
