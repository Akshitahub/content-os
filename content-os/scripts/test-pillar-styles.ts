// npx tsx scripts/test-pillar-styles.ts -- content pillar -> post style (lib/design/pillar-styles.ts).
import assert from "node:assert/strict"
import { parsePillarStyles, styleForPillar, withPillarStyle } from "@/lib/design/pillar-styles"
import type { PostDesign } from "@/lib/design/post-design-fields"

let passed = 0
const test = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`) }
const d = (template: PostDesign["template"], style?: PostDesign["style"]): PostDesign => ({ template, big_words: "Hi", script_line: "", seed: 1, ...(style ? { style } : {}) })

test("defaults: product clean, tips bold, testimonial editorial", () => {
  assert.equal(styleForPillar("product", null), "clean")
  assert.equal(styleForPillar("educational", {}), "bold")
  assert.equal(styleForPillar("testimonial", undefined), "editorial")
})
test("the brand's choice wins over the default", () => {
  assert.equal(styleForPillar("product", { product: "bold" }), "bold")
})
test("editor angles map to their pillar", () => {
  assert.equal(styleForPillar("quick_tip", null), "bold")
  assert.equal(styleForPillar("launch_offer", { announcement: "editorial" }), "editorial")
})
test("no pillar / auto / unknown -> no style change", () => {
  assert.equal(styleForPillar(null, null), null)
  assert.equal(styleForPillar("auto", null), null)
  assert.deepEqual(withPillarStyle(d("bold_statement", "bold"), "auto", null), d("bold_statement", "bold"))
})
test("junk in the column is ignored", () => {
  assert.deepEqual(parsePillarStyles({ product: "neon", nope: "bold", educational: "clean" }), { educational: "clean" })
  assert.deepEqual(parsePillarStyles("x"), {})
})
test("pillar restyles ordinary templates, never festive / review / note", () => {
  assert.equal(withPillarStyle(d("product_focus", "clean"), "educational", null).style, "bold")
  assert.equal(withPillarStyle(d("festive_poster", "editorial"), "product", null).style, "editorial")
  assert.equal(withPillarStyle(d("review_card", "editorial"), "humor_meme", null).style, "editorial")
  assert.equal(withPillarStyle(d("notes_app", "playful"), "product", null).style, "playful")
})
console.log(`\n${passed} passed`)
