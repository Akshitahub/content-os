/**
 * Website design signals (lib/web/brand-design-signals.ts): the colours,
 * fonts and logo read from saved HTML / CSS fixtures in
 * scripts/fixtures/brand-design/. No network: stylesheets are served from
 * the fixtures through the injectable fetcher.
 *
 *   npx tsx scripts/test-brand-design-signals.ts
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { chooseBrandFonts, mapSiteFont } from "@/lib/design/fonts"
import { collectBrandDesignSignals, parseColor, stylesheetLinks, type BrandDesignSignals } from "@/lib/web/brand-design-signals"

const dir = join(process.cwd(), "scripts", "fixtures", "brand-design")
const read = (f: string) => readFileSync(join(dir, f), "utf8")

let failures = 0
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`  ok   ${label}`)
  else {
    failures++
    console.log(`  FAIL ${label}${detail !== undefined ? ` -- got ${JSON.stringify(detail)}` : ""}`)
  }
}

async function run(name: string, html: string, url: string, sheets: Record<string, string>): Promise<{ s: BrandDesignSignals; fetched: string[] }> {
  const fetched: string[] = []
  const s = await collectBrandDesignSignals(html, url, {
    fetchText: async (u) => {
      fetched.push(u)
      const key = Object.keys(sheets).find((k) => u.includes(k))
      return key ? read(sheets[key]!) : null
    },
  })
  console.log(`\n${name}: primary=${s.primary_color} palette=${s.color_palette.join(",")} heading=${s.heading_font} body=${s.body_font}`)
  console.log(`  logos: ${s.logo_candidates.map((l) => (l.startsWith("data:") ? "data:image/svg+xml;…" : l)).join(" | ")}`)
  return { s, fetched }
}

async function main() {
  // ── parseColor ──────────────────────────────────────────────────────────
  console.log("parseColor")
  check("hex", parseColor("#D3AED2") === "#d3aed2")
  check("short hex", parseColor("#fa0") === "#ffaa00")
  check("Shopify r,g,b", parseColor("211, 174, 210") === "#d3aed2")
  check("rgb()", parseColor("rgb(244 208 222)") === "#f4d0de")
  check("rgba(var()) through vars", parseColor("rgba(var(--c), 1)", new Map([["--c", "244,208,222"]])) === "#f4d0de")
  check("hsl()", parseColor("hsl(0, 100%, 50%)") === "#ff0000")
  check("mostly transparent ignored", parseColor("rgba(211,174,210,.2)") === null)
  check("not a colour", parseColor("1.2") === null && parseColor("bold") === null)

  // ── Shopify store: lilac #d3aed2 + pink #f4d0de ─────────────────────────
  {
    const { s, fetched } = await run("Shopify (lilac + pink)", read("shopify-lilac.html"), "https://lilacloom.in/", {
      "base.css": "shopify-lilac-base.css",
      "component-card.css": "shopify-lilac-card.css",
    })
    check("primary is the button lilac #d3aed2", s.primary_color === "#d3aed2", s.primary_color)
    check("palette has the pink #f4d0de", s.color_palette.includes("#f4d0de"), s.color_palette)
    check("lilac and pink are the top two", s.color_palette.slice(0, 2).join() === "#d3aed2,#f4d0de", s.color_palette)
    check("no black / white / grey", !s.colors.some((c) => ["#121212", "#ffffff"].includes(c.hex)), s.colors.map((c) => c.hex))
    check("no sale / error red", !s.colors.some((c) => ["#d72c0d", "#c62828"].includes(c.hex)), s.colors.map((c) => c.hex))
    check("no widget colours (WhatsApp, Shop Pay, reviews, cookie, Klaviyo)", !s.colors.some((c) => ["#25d366", "#5a31f4", "#fbcd0a", "#339999", "#0b5fff", "#ff6f61"].includes(c.hex)), s.colors.map((c) => c.hex))
    check("heading font Cormorant", s.heading_font === "Cormorant", s.heading_font)
    check("body font Assistant", s.body_font === "Assistant", s.body_font)
    check("lazy-loaded header logo (largest srcset entry) first", s.logo_candidates[0] === "https://lilacloom.in/cdn/shop/files/LilacLoom_wordmark.png?width=300", s.logo_candidates[0])
    check("touch icon as a later candidate", s.logo_candidates.includes("https://lilacloom.in/cdn/shop/files/touch-icon.png?v=1"), s.logo_candidates)
    check("only the store's own stylesheets fetched (no judge.me / payment CSS)", fetched.length === 2 && fetched.every((u) => !/judge|payment/.test(u)), fetched)
  }

  // ── Plain site: navy + coral, Google Fonts, JSON-LD + SVG logo ──────────
  {
    const { s, fetched } = await run("Plain site (navy + coral)", read("plain-navy-coral.html"), "https://harbour.example/", { "site.css": "plain-navy-coral-site.css" })
    check("coral button colour first", s.primary_color === "#e76f51", s.primary_color)
    check("navy brand colour kept", s.color_palette.includes("#1d3557"), s.color_palette)
    check("hover shade merged, not a separate colour", !s.color_palette.includes("#e5694b"), s.color_palette)
    check("error red dropped", !s.color_palette.includes("#e63946"), s.color_palette)
    check("Google Fonts heading Playfair Display", s.heading_font === "Playfair Display", s.heading_font)
    check("Google Fonts body Inter", s.body_font === "Inter", s.body_font)
    check("JSON-LD Organization logo first", s.logo_candidates[0] === "https://harbour.example/img/harbour-logo.svg", s.logo_candidates[0])
    check("inline SVG header logo as a candidate", s.logo_candidates.some((l) => l.startsWith("data:image/svg+xml;base64,")), s.logo_candidates.length)
    check("small favicon not a candidate", !s.logo_candidates.some((l) => l.includes("favicon-32")), s.logo_candidates)
    check("third-party CDN sheet not fetched", fetched.length === 1 && fetched[0]!.endsWith("/static/site.css"), fetched)
  }

  // ── Monochrome site: nothing to use -> nothing invented ─────────────────
  {
    const { s } = await run("Monochrome + widgets", read("monochrome.html"), "https://mono.example/", {})
    check("no primary colour (never invented)", s.primary_color === null, s.primary_color)
    check("empty palette", s.color_palette.length === 0, s.color_palette)
    check("header home-link image as the logo", s.logo_candidates[0] === "https://mono.example/images/mono.png", s.logo_candidates)
  }

  // ── theme-color only ────────────────────────────────────────────────────
  {
    const { s } = await run("theme-color only", read("theme-color-only.html"), "https://saffron.example/", {})
    check("theme-color used", s.primary_color === "#e3a018", s.primary_color)
    check("logo-named image, then the touch icon", s.logo_candidates[0] === "https://saffron.example/img/saffron-logo-white.png" && s.logo_candidates[1] === "https://saffron.example/apple-touch-icon.png", s.logo_candidates)
    check("no fonts found -> null", s.heading_font === null && s.body_font === null)
  }

  // ── Limits and failure ──────────────────────────────────────────────────
  {
    const many = `<html><head>${Array.from({ length: 7 }, (_, i) => `<link rel="stylesheet" href="/s${i}.css">`).join("")}</head><body></body></html>`
    check("at most 4 stylesheets", stylesheetLinks(many, "https://x.example/").slice(0, 4).length === 4)
    const fetched: string[] = []
    await collectBrandDesignSignals(many, "https://x.example/", { fetchText: async (u) => { fetched.push(u); return null } })
    check("only 4 fetched", fetched.length === 4, fetched.length)
    const failed = await collectBrandDesignSignals(read("shopify-lilac.html"), "https://lilacloom.in/", { fetchText: async () => { throw new Error("boom") } })
    check("a failing stylesheet fetch is soft (inline CSS still read)", failed.primary_color === "#d3aed2", failed.primary_color)
    const broken = await collectBrandDesignSignals("<html><style>:root{--color-button: #zzz;}} { a {</style>", "https://y.example/", { fetchText: async () => null })
    check("broken CSS: no colour, no throw", broken.primary_color === null)
  }

  // ── Site fonts -> our five, and the heading / body order ───────────────
  console.log("\nfonts")
  const map: [string, string | null][] = [
    ["Cormorant", "playfair"], ["Playfair Display", "playfair"], ["DM Serif Display", "playfair"], ["Libre Baskerville", "playfair"],
    ["Assistant", "inter"], ["Inter", "inter"], ["Helvetica Neue", "inter"], ["Montserrat", "inter"], ["Poppins", "inter"],
    ["Bebas Neue", "anton"], ["Oswald", "anton"], ["Roboto Condensed", "anton"], ["Anton", "anton"],
    ["Quicksand", "quicksand"], ["Nunito", "quicksand"], ["Varela Round", "quicksand"], ["Fredoka", "quicksand"],
    ["Dancing Script", "caveat"], ["Pacifico", "caveat"], ["Great Vibes", "caveat"], ["Caveat", "caveat"],
    ["Zqxy Custom", null], ["", null],
  ]
  for (const [name, want] of map) check(`${name || "(empty)"} -> ${want}`, mapSiteFont(name) === want, mapSiteFont(name))
  const logoFirst = chooseBrandFonts({ logoLettering: "script", siteHeadingFont: "Cormorant", siteBodyFont: "Assistant", vibe: "bold" })
  check("logo lettering beats the site heading font", logoFirst.heading === "caveat" && logoFirst.heading_source === "logo", logoFirst)
  const siteNext = chooseBrandFonts({ logoLettering: "none", siteHeadingFont: "Cormorant", siteBodyFont: "Nunito", vibe: "bold" })
  check("then the site heading font; readable site body kept", siteNext.heading === "playfair" && siteNext.heading_source === "site" && siteNext.body === "quicksand", siteNext)
  const vibeLast = chooseBrandFonts({ siteHeadingFont: "Zqxy Custom", siteBodyFont: "Bebas Neue", vibe: "luxury" })
  check("vibe rule last; unreadable site body -> inter", vibeLast.heading === "playfair" && vibeLast.heading_source === "vibe" && vibeLast.body === "inter" && vibeLast.body_source === "default", vibeLast)

  console.log(failures ? `\n${failures} failed` : "\nall passed")
  process.exit(failures ? 1 : 0)
}

void main()
