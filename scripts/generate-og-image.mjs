// Generates public/images/og-image-v1.jpg (1200x630, monochrome) from the existing
// mountain photo + logo. Run: node scripts/generate-og-image.mjs
import sharp from "sharp";

const W = 1200, H = 630;
const bg = await sharp("public/images/mountain.jpg")
  .resize(W, H, { fit: "cover", position: "south" })
  .grayscale()
  .modulate({ brightness: 0.55 })
  .toBuffer();

const overlay = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><radialGradient id="g" cx="50%" cy="50%" r="60%">
      <stop offset="0%" stop-color="#12110f" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#12110f" stop-opacity="0.15"/>
    </radialGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
  </svg>`
);

const LOGO = 256;
// The PNG has opaque square corners; clip to the circle the logo actually is.
const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${LOGO}" height="${LOGO}"><circle cx="${LOGO / 2}" cy="${LOGO / 2}" r="${LOGO / 2}" fill="#fff"/></svg>`);
const logo = await sharp("public/images/logo2.png")
  .grayscale()
  .ensureAlpha()
  .composite([{ input: circle, blend: "dest-in" }])
  .png()
  .toBuffer();

await sharp(bg)
  .composite([
    { input: overlay },
    { input: logo, left: (W - LOGO) / 2, top: (H - LOGO) / 2 },
  ])
  .jpeg({ quality: 88, mozjpeg: true })
  .toFile("public/images/og-image-v1.jpg");
console.log("wrote public/images/og-image-v1.jpg");
