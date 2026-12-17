import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT = __dirname
const dir = path.join(ROOT, "colors")
fs.mkdirSync(dir, { recursive: true })

const combinations = [
    // color-theory rule
    { id: "purple_orange_to_brown", ingredients: ["purple_dye", "orange_dye"], result: "brown_dye", count: 2 },
    // muddy brown
    { id: "rgy_to_brown", ingredients: ["red_dye", "blue_dye", "yellow_dye"], result: "brown_dye", count: 3 },
    // dark-warm combos
    { id: "black_yellow_to_brown", ingredients: ["black_dye", "yellow_dye"], result: "brown_dye", count: 2 },
    { id: "black_orange_to_brown", ingredients: ["black_dye", "orange_dye"], result: "brown_dye", count: 2 },

    // lime
    { id: "yellow_green_to_lime", ingredients: ["yellow_dye", "green_dye"], result: "lime_dye", count: 2 },

    // light blue
    { id: "cyan_white_to_light-blue", ingredients: ["cyan_dye", "white_dye"], result: "light_blue_dye", count: 2 },

    // magenta
    { id: "red_purple_white_to_magenta", ingredients: ["red_dye", "purple_dye", "white_dye"], result: "magenta_dye", count: 3 },

    // pink
    { id: "magenta_white_to_pink", ingredients: ["magenta_dye", "white_dye"], result: "pink_dye", count: 2 },

    // cyan
    { id: "lime_blue_to_cyan", ingredients: ["lime_dye", "blue_dye"], result: "cyan_dye", count: 2 },
    { id: "light-blue_green_to_cyan", ingredients: ["light_blue_dye", "green_dye"], result: "cyan_dye", count: 2 },

    // purple
    { id: "magenta_blue_to_purple", ingredients: ["magenta_dye", "blue_dye"], result: "purple_dye", count: 2 },
    { id: "pink_blue_to_purple", ingredients: ["pink_dye", "blue_dye"], result: "purple_dye", count: 2 },

    // orange
    { id: "pink_yellow_to_orange", ingredients: ["pink_dye", "yellow_dye"], result: "orange_dye", count: 2 },

    // gray
    { id: "bww_to_light-gray", ingredients: ["black_dye", "white_dye", "white_dye"], result: "light_gray_dye", count: 3 },
    { id: "light-blue_gray_to_light_gray", ingredients: ["light_blue_dye", "gray_dye"], result: "light_gray_dye", count: 2 },

    // green
    { id: "blue_yellow_to_green", ingredients: ["blue_dye", "yellow_dye"], result: "green_dye", count: 2 },
    { id: "cyan_yellow_to_green", ingredients: ["cyan_dye", "yellow_dye"], result: "green_dye", count: 2 },
    { id: "lime_black_to_green", ingredients: ["lime_dye", "black_dye"], result: "green_dye", count: 2 },
]

for (const combo of combinations) {
    const data = {
        "format_version": "1.20.10",
        "minecraft:recipe_shapeless": {
            "description": { "identifier": `qof:${combo.id}` },
            "tags": ["crafting_table"],
            "ingredients": combo.ingredients.map(item => ({ "item": `minecraft:${item}` })),
            "result": {
                "item": `minecraft:${combo.result}`,
                "count": combo.count
            },
            "unlock": combo.ingredients.map(item => ({ "item": `minecraft:${item}` }))
        }
    }
    fs.writeFileSync(path.join(dir, `${combo.id}.json`), JSON.stringify(data, null, 4))
}

console.log(`\nwritten to ./${path.relative(ROOT, dir)}/`)