// Quality check: every post template in every style (lib/design/post-design-fields.ts POST_STYLES), on a lifestyle photo and a studio shot.
// Writes /tmp/kitcheck/qa-lifestyle.png and qa-studio.png. Run: npx tsx scripts/qa/render-style-grid.ts (needs the dummy env vars).
import sharp from "sharp"
import { readFileSync } from "fs"
import { renderPostDesign } from "@/lib/image/post-design"
import { POST_STYLES, type PostDesign } from "@/lib/design/post-design-fields"
async function studio(): Promise<Buffer> {
  const svg = `<svg width="1200" height="1500" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#6b3b2a"/><stop offset="0.5" stop-color="#b9714f"/><stop offset="1" stop-color="#5a2e20"/></linearGradient></defs><rect width="1200" height="1500" fill="#f4f4f2"/><rect x="520" y="430" width="160" height="120" rx="20" fill="#2b2b2b"/><rect x="420" y="540" width="360" height="620" rx="80" fill="url(#g)"/><rect x="470" y="760" width="260" height="170" rx="10" fill="#efe6d8"/><text x="600" y="860" font-size="54" text-anchor="middle" fill="#3a2418" font-family="serif">SERUM</text></svg>`
  return sharp(Buffer.from(svg)).jpeg().toBuffer()
}
async function main() {
  const logo = await sharp(Buffer.from(`<svg width="300" height="300" xmlns="http://www.w3.org/2000/svg"><circle cx="150" cy="150" r="140" fill="#b4233c"/><text x="150" y="190" font-size="130" text-anchor="middle" fill="#fff" font-family="sans-serif" font-weight="700">S</text></svg>`)).png().toBuffer()
  const L = `data:image/png;base64,${logo.toString("base64")}`
  const photos: Record<string, Buffer> = {
    lifestyle: await sharp(readFileSync("/usr/local/lib/python3.13/dist-packages/sklearn/datasets/images/flower.jpg")).resize(1080, 1350, { fit: "cover" }).jpeg().toBuffer(),
    studio: await studio(),
  }
  const T: Omit<PostDesign, "seed">[] = [
    { template: "bold_statement", big_words: "Bloom season is here", script_line: "new spring edit" },
    { template: "product_focus", big_words: "Meet the bestseller", script_line: "made in small batches" },
    { template: "quote_card", big_words: "Slow mornings, done right", script_line: "from our studio" },
    { template: "minimal", big_words: "Less, but better", script_line: "" },
    { template: "festive_poster", big_words: "Happy New Year", script_line: "cheers to 2027", badge: "New Year" },
    { template: "stat_callout", big_words: "happy customers", script_line: "and counting", stat: "12,000+" },
  ]
  for (const [name, buf] of Object.entries(photos)) {
    const P = `data:image/jpeg;base64,${buf.toString("base64")}`
    const tiles: Buffer[] = []
    for (const style of POST_STYLES) for (const t of T) {
      const brand = { name: "Sample", logo_url: L, primary_color: "#b4233c", color_palette: null, brand_brain: null, vibe: "bold", logo_position: "auto", logo_size: "medium", logo_on_posts: true } as never
      const jpg = await renderPostDesign(brand, P, { ...t, seed: 7, style } as PostDesign, "4:5")
      tiles.push(await sharp(jpg).resize(270).toBuffer())
    }
    const comp = tiles.map((t, i) => ({ input: t, left: (i % 6) * 278, top: Math.floor(i / 6) * 346 }))
    await sharp({ create: { width: 1660, height: 1380, channels: 3, background: "#fff" } }).composite(comp).png().toFile(`/tmp/kitcheck/qa-${name}.png`)
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
